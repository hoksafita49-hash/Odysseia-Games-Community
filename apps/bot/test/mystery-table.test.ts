import { mkdtemp, readdir, rmdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { accessArea, allowsGuild } from "../src/access.js";
import { areaStore } from "../src/area-store.js";
import { createFriendCards, type FriendResult, friendGames } from "../src/cards.js";
import { MessageNotFound, type Rest } from "../src/discord-rest.js";
import { payload } from "../src/live-interactions.js";
import type { BotPorts, Message } from "../src/live-types.js";
import { gameOpen } from "../src/mystery/access.js";
import { tablePolicy } from "../src/mystery/access-file.js";
import { settings } from "../src/mystery/settings.js";
import { openStore } from "../src/mystery/store.js";
import { tableControls } from "../src/mystery/table.js";
import { panelBinding } from "../src/panel-binding.js";

vi.mock("../src/config/authorization.js", () => ({
  authorization: {
    guildId: "20",
    developerId: "50",
    playerRoleIds: ["60"],
    managerRoleIds: ["61"],
  },
}));
const forum = { id: "31", guild_id: "20", name: "论坛", type: 15 };
const post = { id: "30", guild_id: "20", type: 11, parent_id: "31", owner_id: "51", name: "话题" };
function member(actorId: string, role: string) {
  const location = { guildId: "20", channelId: "30", actorId };
  return {
    ...location,
    op: "areas",
    channelType: 11,
    parentId: "31",
    roleIds: [role],
    proof: { ...location, canView: true, ancestorIds: ["31"] },
  };
}
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "tables-"));
});
afterEach(async () => {
  for (const name of await readdir(dir)) await unlink(join(dir, name));
  await rmdir(dir);
});

it.each([0, 15])("帖主自主开桌，管理组关闭上级%d后阻止再开，解除后恢复原有设置", async (type) => {
  const areas = areaStore(dir, "10", "20"),
    store = openStore(dir, "10", "20");
  const allowed = tablePolicy(dir, areas.allowed, "20");
  const here = async () => accessArea(await areas.read(), "30", "31");
  const parent = { ...forum, type };
  const stop = new AbortController().signal;
  const rest: Rest = async (method, path) => {
    if (method === "GET" && path === "/channels/30") return post;
    if (method === "GET" && path === "/channels/31") return parent;
    throw Error("非预期请求");
  };
  const run = settings(store, areas, rest, stop, async () => "未触发", ["x1", "d1"]);
  const owner = (selected: string, actor = "51") =>
    run(member(actor, "60"), "70", false, false, false, "普通设置", {
      区域: "30",
      类别: "桌游",
      选中: selected,
    });
  const manage = (channel: string, ban: boolean) =>
    run(member("52", "61"), "71", true, true, false, ban ? "禁止" : "解除禁止", {
      区域: channel === "20" ? "全服" : channel,
      选中: "x1,d1",
    });
  expect(await owner("x1,d1")).toContain("已开放");
  expect(allowed("30", "31", "x1")).toBe(true);
  expect(allowed("30", "31", "d1")).toBe(true);
  expect(allowed("32", "31", "x1")).toBe(false);
  expect(await owner("", "53")).toContain("创建者");
  expect(
    await run(member("53", "60"), "72", true, false, false, "禁止", { 区域: "31", 选中: "x1" }),
  ).toContain("仅管理组");
  expect(allowed("30", "31", "x1")).toBe(true);
  expect(await owner("x1")).toContain("已开放中国象棋");
  expect(allowed("30", "31", "d1")).toBe(false);
  const old = await areas.read();
  for (const scope of ["31", "20"]) {
    expect(await manage(scope, true)).toContain("已禁止");
    expect(allowed("30", "31", "x1")).toBe(false);
    expect(await owner("x1,d1")).toContain("已禁止");
    expect(await areas.read()).toEqual(old);
    expect(await manage(scope, false)).toContain("已解除");
    expect(allowed("30", "31", "x1")).toBe(true);
    expect(allowed("30", "31", "d1")).toBe(false);
  }
  expect(gameOpen(openStore(dir, "10", "20").access, await here(), "mystery")).toBe(false);
  expect(await owner("")).toContain("已关闭");
  expect(await areas.read()).toEqual(old);
  expect(allowed("30", "31")).toBe(false);
});
it("只删除本帖绑定的常驻面板，普通消息、其他应用、原消息不明均原样保留", async () => {
  const base = {
    author: { id: "10" },
    id: "88",
    channel_id: "30",
    guild_id: "20",
    components: [{ type: 1, components: [{ type: 3, custom_id: "og:1:game" }] }],
  };
  let response: unknown = base;
  const rest = vi.fn<Rest>(async (method) => {
    if (method === "POST") return base;
    if (method === "GET") {
      if (response instanceof Error) throw response;
      return response;
    }
    if (method !== "DELETE") throw Error("其他请求");
    return;
  });
  const panel = panelBinding(dir, "10", "20", rest);
  await panel.publish("30", "70", {});
  for (response of [
    { ...base, components: [] },
    { ...base, guild_id: "21" },
    { ...base, channel_id: "32" },
    { ...base, author: { id: "51" } },
    { ...base, webhook_id: "71" },
    new Error("网络失败"),
  ]) {
    await expect(panel.remove("30")).rejects.toThrow();
    expect(await panel.read("30")).toBe("88");
  }
  expect(rest.mock.calls.some(([m]) => m === "DELETE")).toBe(false);
  response = base;
  expect(await panel.remove("30")).toContain("移除");
  expect(await panel.read("30")).toBeUndefined();
  expect(rest).toHaveBeenLastCalledWith("DELETE", "/channels/30/messages/88");
  await panel.publish("30", "72", {});
  response = new MessageNotFound();
  expect(await panel.remove("30")).toContain("移除");
  expect(rest.mock.calls.filter(([m]) => m === "DELETE")).toHaveLength(1);
});
it("新旧面板按本区目录选择桌游，烽火三国合并展示且两个规格同步开放", async () => {
  const origin = "https://play.example.org";
  const seven = [...friendGames, "fh5" as const, "fh8" as const];
  let enabled = true;
  const rows: Message[] = [];
  const panels = {
    publish: async (_channel: string, _nonce: string, body: Message) => {
      rows.push(body);
      return "已发布";
    },
    remove: vi.fn(async () => "已删除"),
  };
  const ports: BotPorts<FriendResult> = {
    applicationId: "10",
    guildId: "20",
    origin,
    allowsGuild,
    panelDirectory: dir,
    ...createFriendCards(seven, origin),
    game: {
      request: async () => ({
        status: "ok",
        games: enabled ? seven : friendGames,
        online: 0,
        waiting: 0,
        playing: 0,
        ...(enabled ? {} : { restricted: ["fh5", "fh8"] }),
      }),
    },
    authorize: () => false,
    recruitAllowed: () => true,
  };
  const table = tableControls(ports, panels, payload, new AbortController().signal);
  const here = {
    guildId: "20",
    channelId: "30",
    parentId: "31",
    excluded: false,
    tableAllowed: true,
  };
  for (const id of ["80", "81", "82"]) {
    enabled = id !== "81";
    expect(await table("52", id, here, "发布面板", member("52", "61"))).toBe("已发布");
    const body = JSON.stringify(rows.at(-1));
    expect(body).toContain('"custom_id":"og:1:game"');
    expect(body).toContain('"value":"x1"');
    expect(body.match(/"value":"fh"/g)?.length ?? 0).toBe(enabled ? 1 : 0);
  }
});
it("按本区可用游戏发布，撤权后禁止发布，关闭或过期解散操作不得触及招募", async () => {
  const origin = "https://play.example.org";
  const panels = { publish: vi.fn(async () => "已发布"), remove: vi.fn(async () => "已删除") };
  let available = true;
  const request = vi.fn<BotPorts<FriendResult>["game"]["request"]>(async () => ({
    status: "ok",
    games: ["x1"],
    online: 1,
    waiting: 1,
    playing: 0,
  }));
  const ports: BotPorts<FriendResult> = {
    applicationId: "10",
    guildId: "20",
    origin,
    allowsGuild,
    panelDirectory: dir,
    ...createFriendCards(["x1"], origin),
    game: { request },
    authorize: () => false,
    recruitAllowed: () => available,
  };
  const table = tableControls(ports, panels, (v) => v, new AbortController().signal);
  const here = {
    guildId: "20",
    channelId: "30",
    parentId: "31",
    excluded: false,
    tableAllowed: true,
  };
  for (const op of ["发布面板", "删除面板"] as const) {
    expect(await table("51", "71", here, op, member("51", "60"))).toContain("仅管理组");
    expect(await table("51", "72", here, op)).toContain("仅管理组");
    expect(await table("51", "73", here, op, member("52", "61"))).toContain("仅管理组");
  }
  expect(panels.remove).not.toHaveBeenCalled();
  expect(await table("52", "80", here, "发布面板", member("52", "61"))).toBe("已发布");
  expect(panels.publish).toHaveBeenCalledTimes(1);
  available = false;
  expect(await table("52", "82", here, "发布面板", member("52", "61"))).toContain("请先");
  expect(panels.publish).toHaveBeenCalledTimes(1);
  expect(await table("52", "83", here, "删除面板", member("52", "61"))).toBe("已删除");
  for (const action of ["关闭", "解散招募"]) {
    await Reflect.apply(table, undefined, ["52", "84", here, action, member("52", "61")]);
  }
  expect(request.mock.calls.map(([q]) => q.op)).toEqual(["publish"]);
  expect(panels.publish).toHaveBeenCalledTimes(1);
  expect(panels.remove).toHaveBeenCalledTimes(1);
});

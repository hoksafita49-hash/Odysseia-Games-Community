import { mkdtemp, readdir, readFile, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { allowsGuild } from "../src/access.js";
import { areaStore } from "../src/area-store.js";
import { createFriendCards, type FriendResult } from "../src/cards.js";
import { type Rest, record } from "../src/discord-rest.js";
import { guildCommands } from "../src/guild-commands.js";
import { liveInteractions } from "../src/live-interactions.js";
import type { BotPorts } from "../src/live-types.js";
import { tablePolicy } from "../src/mystery/access-file.js";
import { openStore } from "../src/mystery/store.js";

vi.mock("../src/config/authorization.js", () => ({
  authorization: {
    guildId: "20",
    developerId: "50",
    managerRoleIds: ["61"],
    playerRoleIds: ["60"],
  },
}));

const topic = { guild_id: "20", owner_id: "51", id: "30", type: 11, parent_id: "31", name: "牌局" };
const forum = { guild_id: "20", id: "31", type: 15, name: "休闲区" };
const route = "/applications/10/guilds/20/commands";
const path = "/channels/30/messages";
const panel = {
  id: "90",
  channel_id: "30",
  author: { id: "10" },
  components: [
    {
      type: 1,
      components: [
        { type: 3, custom_id: "og:1:game", options: [{ label: "中国象棋", value: "x1" }] },
      ],
    },
  ],
};
const origin = "https://play.example.org";
let dir: string;
let stop: AbortController;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "mini-gateway-"));
  stop = new AbortController();
  await writeFile(join(dir, "10-20-30.panel"), "90\n");
  await writeFile(
    join(dir, "10-20.areas.json"),
    JSON.stringify({ guildId: "20", applicationId: "10", allowedIds: ["30"], excludedIds: [] }),
  );
  vi.stubGlobal("fetch", () => {
    throw Error("仅限模拟上游");
  });
});
afterEach(async () => {
  stop.abort();
  vi.unstubAllGlobals();
  for (const file of await readdir(dir)) await unlink(join(dir, file));
  await rmdir(dir);
});

async function fixture() {
  const commands: Record<string, unknown>[] = [];
  const messages = new Map<string, Record<string, unknown>>([["90", panel]]);
  const edits: unknown[] = [];
  let seq = 700;
  const rest = vi.fn<Rest>(async (method, url, body) => {
    if (url === route) {
      if (method === "GET") return structuredClone(commands);
      if (method === "POST" && record(body)) {
        const entry = { ...body, application_id: "10", guild_id: "20", id: String(++seq) };
        commands.push(entry);
        return structuredClone(entry);
      }
    }
    if (url.startsWith(`${route}/`) && method === "PATCH" && record(body)) {
      const entry = commands.find((row) => url === `${route}/${row.id}`);
      if (!entry) throw Error("错误的注册目标");
      Object.assign(entry, body);
      return structuredClone(entry);
    }
    if (method === "GET") {
      if (url === "/channels/30") return topic;
      if (url === "/channels/31") return forum;
      if (url.startsWith("/channels/30/permissions/member/")) return { permissions: "1024" };
      if (url.startsWith("/guilds/20/members/"))
        return { user: { id: url.split("/").at(-1) }, roles: ["60"] };
    }
    if (method === "POST" && url.startsWith("/interactions/")) return;
    if (method === "PATCH" && url.startsWith("/webhooks/10/")) {
      edits.push(body);
      return {};
    }
    if (url === path && method === "POST" && record(body)) {
      const m = { ...body, id: String(++seq), channel_id: "30", author: { id: "10" } };
      messages.set(m.id, m);
      return m;
    }
    if (url.startsWith(`${path}/`)) {
      const key = url.slice(path.length + 1);
      const m = messages.get(key);
      if (m && method === "GET") return m;
      if (m && method === "PATCH" && record(body)) return Object.assign(m, body);
      if (m && method === "DELETE") {
        messages.delete(key);
        return;
      }
    }
    throw Error("未预期的 Discord 路由");
  });
  // 将首次安装的两条指令还原为旧版格式。旧面板文件和有效授权在升级前已存在。
  const first = await guildCommands(rest, "10", "20", true);
  const user = commands.find((row) => row.name === "桌游");
  const admin = commands.find((row) => row.name === "游戏管理");
  if (!user || !admin || !Array.isArray(admin.options) || !Array.isArray(user.options))
    throw Error("缺少桌游指令");
  commands.splice(0, commands.length, user, admin);
  user.name = "游戏";
  user.options.push(
    ...[
      ["自助开启", "帖主在当前论坛帖子开启游戏"],
      ["自助关闭", "帖主关闭当前论坛帖子的自助开放"],
      ["开放状态", "查看当前论坛帖子的游戏开放状态"],
    ].map(([name, description]) => ({ type: 1, name, description })),
  );
  admin.options = admin.options.slice(0, 3);
  rest.mockClear();
  const installed = await guildCommands(rest, "10", "20", true);
  expect(installed.get("桌游")).toBe(first.get("桌游"));
  expect(installed.get("游戏管理")).toBe(first.get("游戏管理"));
  expect([...installed.keys()].sort()).toEqual(
    ["桌游", "神秘小游戏", "游戏设置", "游戏管理"].sort(),
  );
  expect(rest.mock.calls.map((x) => x[0])).toEqual([
    "GET",
    "PATCH",
    "PATCH",
    "POST",
    "POST",
    "GET",
  ]);
  rest.mockClear();
  const ids = await guildCommands(rest, "10", "20", false);
  expect(ids).toEqual(installed);
  expect(rest.mock.calls).toEqual([["GET", route]]);
  const areas = areaStore(dir, "10", "20");
  const request = vi.fn<BotPorts<FriendResult>["game"]["request"]>(async () => ({
    status: "ok",
    games: ["x1"],
    online: 2,
    waiting: 0,
    playing: 0,
  }));
  const ports: BotPorts<FriendResult> = {
    guildId: "20",
    applicationId: "10",
    origin,
    allowsGuild,
    panelDirectory: dir,
    tableAreas: areas,
    authorize: areas.authorize,
    recruitAllowed: tablePolicy(dir, areas.allowed, "20"),
    game: { request },
    ...createFriendCards(["x1"], origin),
  };
  const dispatch = liveInteractions(ports, rest, ids, stop.signal);
  async function send(actor: string, extra: object) {
    const id = String(++seq);
    const event = {
      id,
      token: `fixture-${id}`,
      application_id: "10",
      guild_id: "20",
      channel_id: "30",
      channel: topic,
      member: { user: { id: actor }, roles: actor === "53" ? ["61"] : ["60"], permissions: "1024" },
      ...extra,
    };
    const at = edits.length;
    await dispatch(event);
    return edits[at];
  }
  function slash(
    actor: string,
    parent: string,
    name: string,
    values: Record<string, string> = {},
    override: object = {},
  ) {
    const options = Object.entries(values).map(([k, value]) => ({ type: 3, name: k, value }));
    return send(actor, {
      type: 2,
      data: {
        guild_id: "20",
        name: parent,
        id: ids.get(parent),
        type: 1,
        options: [{ type: 1, name, options }],
        ...override,
      },
    });
  }
  function click(actor: string, action: string) {
    const r = openStore(dir, "10", "20").state.rooms["30"];
    const id = r?.messages.at(-1);
    const msg = id && messages.get(id);
    if (!r || !msg) throw Error("缺少招募或对局");
    const custom_id = ["ms", r.id, r.revision, action].join(":");
    expect(JSON.stringify(msg)).toContain(custom_id);
    return send(actor, { type: 3, message: msg, data: { custom_id, component_type: 2 } });
  }
  return { request, rest, send, slash, click, messages, ids };
}

it("四父指令原位升级后保留旧桌游面板与授权，小游戏仍关闭，旧名及错配指令不转发", async () => {
  const f = await fixture();
  const oldCalls = f.rest.mock.calls.length;
  expect(await f.slash("51", "游戏", "面板", {}, { id: f.ids.get("桌游") })).toBeUndefined();
  expect(
    await f.slash("51", "神秘小游戏", "死斗", {}, { id: f.ids.get("游戏管理") }),
  ).toBeUndefined();
  expect(f.rest.mock.calls).toHaveLength(oldCalls);
  expect(await f.slash("51", "神秘小游戏", "死斗")).toMatchObject({
    content: expect.stringContaining("未开放"),
  });
  await f.slash("51", "桌游", "面板");
  await f.send("52", {
    type: 3,
    message: panel,
    data: { custom_id: "og:1:game", component_type: 3, values: ["x1"] },
  });
  expect(f.request.mock.calls.map(([r]) => r.op)).toEqual(["panel", "game"]);
  expect(f.request.mock.calls.at(-1)?.[0]).toMatchObject({
    game: "x1",
    actorId: "52",
    channelId: "30",
  });
  expect(await readFile(join(dir, "10-20-30.panel"), "utf8")).toBe("90\n");
  expect([...f.messages.keys()]).toEqual(["90"]);
});

it("管理组父级关闭清理本帖招募但保留桌游，解除后经真实交互入口应战，关闭不打断已开局", async () => {
  const f = await fixture();
  const category = { 类别: "神秘小游戏" };
  const parent = { ...category, 区域: "31" };
  await f.slash("52", "游戏设置", "开启", category);
  await f.slash("52", "游戏管理", "开启", category);
  await f.slash("52", "神秘小游戏", "死斗");
  expect([...f.messages.keys()]).toEqual(["90"]);
  await f.slash("51", "游戏设置", "开启", category);
  await f.slash("52", "神秘小游戏", "死斗");
  expect(f.messages.size).toBe(2);
  await f.slash("53", "游戏管理", "关闭", parent);
  expect([...f.messages.keys()]).toEqual(["90"]);
  await f.slash("51", "游戏设置", "开启", category);
  await f.slash("52", "神秘小游戏", "死斗");
  expect(f.messages.size).toBe(1);
  await f.slash("53", "游戏管理", "继承", parent);
  await f.slash("52", "神秘小游戏", "死斗");
  await f.click("51", "join");
  await f.slash("51", "游戏设置", "关闭", category);
  expect(openStore(dir, "10", "20").state.rooms["30"]?.match?.done).toBe(false);
  await f.click("51", "rock");
  await f.click("52", "scissors");
  expect(openStore(dir, "10", "20").state.rooms["30"]?.match?.stats["51"]?.rounds).toBe(1);
  expect(f.messages.get("90")).toBe(panel);
  expect(f.request).not.toHaveBeenCalled();
});

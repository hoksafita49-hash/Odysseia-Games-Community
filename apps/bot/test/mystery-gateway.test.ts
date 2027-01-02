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
import { gameOpen } from "../src/mystery/access.js";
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

async function fixture(text = false) {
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
      if (url === "/channels/31") return text ? { ...forum, type: 0 } : forum;
      if (["/channels/32", "/channels/33", "/channels/34"].includes(url))
        return { ...topic, id: url.slice(-2), name: "测试帖子" + url.slice(-2) };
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
  admin.options = [
    { type: 1, name: "面板", description: "查看本服管理面板" },
    { type: 1, name: "发布面板", description: "在当前位置发布或刷新游戏面板" },
  ];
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

it("管理组父级关闭只阻止新招募，原卡可正常应战，关闭不打断对局或桌游", async () => {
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
  const recruitment = [...f.messages.keys()];
  await f.slash("53", "游戏管理", "关闭", parent);
  expect([...f.messages.keys()]).toEqual(recruitment);
  await f.slash("51", "游戏设置", "开启", category);
  expect(await f.slash("52", "神秘小游戏", "死斗")).toMatchObject({
    content: expect.stringContaining("未开放"),
  });
  expect(await f.click("51", "cancel")).toMatchObject({
    content: expect.stringContaining("发起人"),
  });
  expect([...f.messages.keys()]).toEqual(recruitment);
  await f.click("51", "join");
  expect(openStore(dir, "10", "20").state.rooms["30"]?.match?.players).toEqual(["52", "51"]);
  await f.slash("53", "游戏管理", "继承", parent);
  await f.slash("51", "游戏设置", "关闭", category);
  expect(openStore(dir, "10", "20").state.rooms["30"]?.match?.done).toBe(false);
  await f.click("51", "rock");
  await f.click("52", "scissors");
  expect(openStore(dir, "10", "20").state.rooms["30"]?.match?.stats["51"]?.rounds).toBe(1);
  expect(f.messages.get("90")).toBe(panel);
  expect(f.request).not.toHaveBeenCalled();
});

// 走与 Discord 相同的入口，控件从实际回执中选择，防止测试绕过未展示的动作。
async function settingsFixture(actor = "51", admin = false, text = false) {
  const f = await fixture(text);
  const root = admin ? "游戏管理" : "游戏设置";
  const display = await f.slash(actor, root, "", {}, { options: undefined });
  const message = { id: "97", author: { id: "10" }, flags: 64, channel_id: "30" };
  let current = display;
  function action(key: string) {
    if (!record(current) || !Array.isArray(current.components))
      throw Error(JSON.stringify(current));
    const item = current.components
      .flatMap((row) => row.components)
      .find((c) => c.custom_id.endsWith(":" + key));
    if (!item) throw Error(key + JSON.stringify(current));
    return item;
  }
  async function use(key: string, values?: string[], text?: string) {
    const item = action(key);
    const data = { custom_id: item.custom_id, component_type: item.type, values };
    if (text !== undefined) {
      await f.send(actor, { type: 3, message, data });
      expect(f.rest.mock.calls.at(-1)?.[2]).toMatchObject({
        type: 9,
        data: { custom_id: item.custom_id },
      });
    }
    current = await f.send(actor, {
      type: text === undefined ? 3 : 5,
      message,
      data:
        text === undefined
          ? data
          : {
              custom_id: item.custom_id,
              components: [{ type: 1, components: [{ type: 4, custom_id: "text", value: text }] }],
            },
    });
    return JSON.stringify(current);
  }
  return {
    ...f,
    action,
    use,
    message,
    show: () => JSON.stringify(current),
    read: () => openStore(dir, "10", "20").access,
  };
}
it("帖主与普通成员没有官方面板控件，旧版残留指令也不能触发发布或删除", async () => {
  const f = await settingsFixture();
  expect(f.show()).toContain("游戏设置");
  expect(f.show()).not.toMatch(/面板管理|发布面板|删除面板/);
  for (const op of ["发布面板", "删除面板"])
    expect(await f.slash("51", "游戏设置", op)).toMatchObject({
      content: expect.stringContaining("仅管理组"),
    });
  const key = f.action("toggle_mystery").custom_id;
  for (const [actor, custom_id] of [
    ["52", key],
    ["51", key.replace("toggle_mystery", "delete")],
  ] as const) {
    await f.send(actor, { type: 3, message: f.message, data: { custom_id, component_type: 2 } });
    expect(f.rest.mock.calls.at(-1)?.[2]).toMatchObject({ type: 4, data: { flags: 64 } });
  }
  expect(await f.use("toggle_mystery")).toContain("关闭小游戏");
  expect(f.read().areas["30"]?.owner?.mystery).toBe(true);
  await f.send("51", { type: 3, message: f.message, data: { custom_id: key, component_type: 2 } });
  expect(f.rest.mock.calls.at(-1)?.[2]).toMatchObject({ type: 4 });
  expect(await readFile(join(dir, "10-20-30.panel"), "utf8")).toBe("90\n");
  expect([...f.messages.keys()]).toEqual(["90"]);
});
it("只读成员能看状态与冷却，不能编辑", async () => {
  const u = await settingsFixture("52");
  expect(u.show()).toContain("仅查看");
  expect(u.show()).not.toMatch(/toggle_|panels/);
  expect(await u.use("cool")).not.toContain("统一修改");
});
it("帖主设置没有代解散入口", async () => {
  const owner = await settingsFixture();
  expect(owner.show()).not.toMatch(/解散招募|dismiss/);
});
it("管理组区域操作没有代解散入口", async () => {
  const admin = await settingsFixture("53", true);
  expect(await admin.use("current")).not.toMatch(/解散招募|dismiss/);
  const advanced = await admin.use("advanced");
  expect(advanced).toContain("已有招募和对局照常继续");
  expect(advanced).not.toMatch(/解散招募|dismiss|disWeb|disAll|disMini/);
});
it("管理员可查看绑定、刷新原消息", async () => {
  const f = await settingsFixture("53", true);
  expect(f.show()).toContain("管理中心");
  await f.use("current");
  expect(await f.use("panels")).toContain("/20/30/90");
  expect(f.action("publish").disabled).toBe(true);
  expect(await f.use("update")).toContain("已刷新");
  expect([...f.messages.keys()]).toEqual(["90"]);
});
it("单款配置保留，统一与单独冷却、数字弹窗和恢复默认均从私密消息原位操作", async () => {
  const f = await settingsFixture();
  await f.use("toggle_mystery");
  await f.use("games");
  expect(f.action("picked").options.every((o: { default: boolean }) => o.default)).toBe(true);
  expect(await f.use("picked", ["duel", "pressure"])).toContain("2/5");
  await f.use("back");
  await f.use("toggle_mystery");
  expect(await f.use("toggle_mystery")).toContain("2/5");
  await f.use("cool");
  await f.use("uniform");
  await f.use("minutes", ["0"]);
  await f.use("chooseCool", ["duel"]);
  await f.use("custom", undefined, "1440");
  expect(f.read().areas["30"]?.minutes).toEqual({ mystery: 0, duel: 1440 });
  await f.use("chooseCool", ["duel"]);
  expect(await f.use("custom", undefined, "1441")).toContain("1440");
  await f.use("restore");
  expect(f.read().areas["30"]?.minutes).toEqual({ mystery: 0 });
  await f.use("restore");
  expect(f.read().areas["30"]?.minutes).toEqual({});
});
it("上级禁止压过帖主设置，默认只撤销本级；选择器与帖子链接均限定本服", async () => {
  const f = await settingsFixture("53", true);
  await f.slash("51", "游戏设置", "开启", { 类别: "神秘小游戏" });
  await f.use("directory");
  expect(await f.use("locate", undefined, "https://discord.com/channels/99/30")).toContain("本服");
  await f.use("channels", ["31"]);
  await f.use("here");
  await f.use("mystery2");
  await f.use("save");
  const inspect = () => f.slash("51", "游戏设置", "开放状态");
  expect(JSON.stringify(await inspect())).toContain("已开");
  await f.use("children");
  await f.use("mystery2");
  await f.use("save");
  expect(JSON.stringify(await inspect())).toContain("已关");
  expect(JSON.stringify(await f.slash("51", "游戏设置", "开启", { 类别: "神秘小游戏" }))).toContain(
    "受管理",
  );
  await f.use("mystery0");
  await f.use("save");
  expect(JSON.stringify(await inspect())).toContain("已开");
  await f.use("back");
  await f.use("directory");
  await f.use("locate", undefined, "https://discord.com/channels/20/30/32");
  expect(f.show()).toContain("牌局");
});

it("普通频道仅当前区域的允许与禁止均不让旧授权分类意外开放下属子区", async () => {
  const f = await settingsFixture("53", true, true);
  await f.use("directory");
  await f.use("channels", ["31"]);
  const area = areaStore(dir, "10", "20");
  const parent = { ...forum, type: 0 };
  for (const op of ["table1", "table2"]) {
    await f.use("here");
    await f.use(op);
    await f.use("save");
    await area.classifyText(parent, "31");
    expect(area.tableAllowed("31", undefined, "x1")).toBe(op === "table1");
    expect(area.allowed("32", "31")).toBe(false);
    expect(area.tableAllowed("32", "31", "x1")).toBe(false);
  }
  await f.use("children");
  await f.use("table1");
  await f.use("save");
  expect(area.tableAllowed("32", "31", "x1")).toBe(true);
});
it("导航帖全禁、两个专帖各开一类，普通成员帖可自行开启，后台批量操作不发布面板", async () => {
  const f = await settingsFixture("53", true);

  const table = areaStore(dir, "10", "20");
  await f.use("directory");
  await f.use("channels", ["32", "33", "34"]);
  await f.use("table2");
  await f.use("mystery2");
  await f.use("save");
  const mini = (channelId: string) =>
    gameOpen(
      f.read(),
      { guildId: "20", parentId: "31", channelId, tableAllowed: false, excluded: false },
      "duel",
    );
  for (const n of ["32", "33", "34"]) expect(mini(n)).toBe(false);
  for (const [n, key] of [
    ["32", "table1"],
    ["33", "mystery1"],
  ] as const) {
    await f.use("back");
    await f.use("directory");
    await f.use("channels", [n]);
    await f.use(key);
    await f.use("save");
  }
  for (const n of ["32", "33", "34"]) {
    expect(mini(n)).toBe(n === "33");
    expect(table.tableAllowed(n, "31", "x1")).toBe(n === "32");
  }
  expect(f.read().areas["31"]?.manager).toBeUndefined();
  await f.slash("51", "游戏设置", "开启", { 类别: "神秘小游戏" });
  expect(mini("30")).toBe(true);
  expect([...f.messages.keys()]).toEqual(["90"]);
});

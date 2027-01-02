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
      if (url === "/guilds/20") return { id: "20", name: "测试服" };
      if (url === "/channels/30") return topic;
      if (url === "/channels/31") return text ? { ...forum, type: 0 } : forum;
      if (["/channels/32", "/channels/33", "/channels/34"].includes(url))
        return { ...topic, id: url.slice(-2), name: `测试帖子${url.slice(-2)}` };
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
  admin.description = "管理本服游戏面板";
  admin.options = [
    { type: 1, name: "面板", description: "查看本服管理面板" },
    { type: 1, name: "发布面板", description: "在当前位置发布或刷新游戏面板" },
  ];
  rest.mockClear();
  const installed = await guildCommands(rest, "10", "20", true);
  expect(installed.get("桌游")).toBe(first.get("桌游"));
  expect(installed.get("游戏管理")).toBe(first.get("游戏管理"));
  expect([...installed.keys()].sort()).toEqual(
    ["桌游", "神秘小游戏", "游戏设置", "游戏管理", "全服游戏管理"].sort(),
  );
  expect(rest.mock.calls.map((x) => x[0])).toEqual([
    "GET",
    "PATCH",
    "PATCH",
    "POST",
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

it("五父指令原位升级后保留旧桌游面板与授权，小游戏仍关闭，旧名及错配指令不转发", async () => {
  const f = await fixture();
  const oldCalls = f.rest.mock.calls.length;
  expect(await f.slash("51", "游戏", "面板", {}, { id: f.ids.get("桌游") })).toBeUndefined();
  expect(
    await f.slash("51", "神秘小游戏", "死斗", {}, { id: f.ids.get("游戏管理") }),
  ).toBeUndefined();
  expect(f.rest.mock.calls).toHaveLength(oldCalls);
  expect(await f.slash("51", "神秘小游戏", "死斗")).toMatchObject({
    content: "本帖尚未开放该游戏，请联系楼主。",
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
  const owner = await settingsFixture("51", "", false, f);
  await f.slash("52", "游戏设置", "开启", category);
  await f.slash("52", "游戏管理", "开启", category);
  await f.slash("52", "神秘小游戏", "死斗");
  expect([...f.messages.keys()]).toEqual(["90"]);
  await owner.use("mini", ["duel"]);
  await f.slash("52", "神秘小游戏", "死斗");
  expect(f.messages.size).toBe(2);
  const recruitment = [...f.messages.keys()];
  const close = await settingsFixture("53", "关闭", false, f);
  await close.use("lockMini", ["duel"]);
  expect([...f.messages.keys()]).toEqual(recruitment);
  await owner.use("mini", ["duel"]);
  expect(await f.slash("52", "神秘小游戏", "死斗")).toMatchObject({
    content: expect.stringContaining("所属频道或论坛已禁止使用死斗"),
  });
  expect(await f.click("51", "cancel")).toMatchObject({
    content: expect.stringContaining("发起人"),
  });
  expect([...f.messages.keys()]).toEqual(recruitment);
  await f.click("51", "join");
  expect(openStore(dir, "10", "20").state.rooms["30"]?.match?.players).toEqual(["52", "51"]);
  const release = await settingsFixture("53", "开启", false, f);
  await release.use("allGames");
  await owner.use("none");
  expect(openStore(dir, "10", "20").state.rooms["30"]?.match?.done).toBe(false);
  await f.click("51", "rock");
  await f.click("52", "scissors");
  expect(openStore(dir, "10", "20").state.rooms["30"]?.match?.stats["51"]?.rounds).toBe(1);
  expect(f.messages.get("90")).toBe(panel);
  expect(f.request).not.toHaveBeenCalled();
});

// 走与 Discord 相同的入口，控件从实际回执中选择，防止测试绕过未展示的动作。
async function settingsFixture(
  actor = "51",
  op = "",
  text = false,
  instance?: Awaited<ReturnType<typeof fixture>>,
  target = "31",
) {
  const f = instance ?? (await fixture(text));
  const display =
    op && op !== "全服"
      ? await f.slash(actor, "游戏管理", op, { 区域id: target })
      : await f.slash(
          actor,
          op === "全服" ? "全服游戏管理" : "游戏设置",
          "",
          {},
          { options: undefined },
        );
  const message = { id: "97", author: { id: "10" }, flags: 64, channel_id: "30" };
  let current = display;
  function action(key: string) {
    if (!record(current) || !Array.isArray(current.components))
      throw Error(JSON.stringify(current));
    const item = current.components
      .flatMap((row) => row.components)
      .find((c) => c.custom_id.endsWith(`:${key}`));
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
  expect(f.show()).toContain("本帖游戏设置");
  expect(f.show()).not.toMatch(
    /面板管理|发布面板|删除面板|解散招募|dismiss|单款管理|切换区域|保存设置/,
  );
  for (const op of ["发布面板", "删除面板"]) await f.slash("51", "游戏设置", op);
  const key = f.action("all").custom_id;
  for (const [actor, custom_id] of [
    ["52", key],
    ["51", key.replace(":all", ":delete")],
  ] as const) {
    await f.send(actor, { type: 3, message: f.message, data: { custom_id, component_type: 2 } });
    expect(f.rest.mock.calls.at(-1)?.[2]).toMatchObject({ type: 4, data: { flags: 64 } });
  }
  expect(await f.use("all")).toContain("5/5");
  await f.send("51", { type: 3, message: f.message, data: { custom_id: key, component_type: 2 } });
  expect(f.rest.mock.calls.at(-1)?.[2]).toMatchObject({ type: 4 });
  expect(await readFile(join(dir, "10-20-30.panel"), "utf8")).toBe("90\n");
  expect([...f.messages.keys()]).toEqual(["90"]);
});
it("只读成员能看状态与冷却，不能编辑", async () => {
  const f = await settingsFixture("52");
  expect(f.show()).toContain("仅查看");
  expect(f.show()).toContain("15 分钟");
  expect(f.show()).toContain("🟢 中国象棋");
  expect(f.show()).toContain('"components":[]');
});
it("全服与区域设置分离，全部页面不提供代解散招募。区域指令必须带有效目标", async () => {
  const f = await settingsFixture("53", "全服");
  expect(f.show()).toContain("全服游戏管理");
  expect(f.show()).not.toMatch(/解散招募|dismiss|disWeb|disAll|disMini|区域目录|开发者设置/);
  expect((await settingsFixture("53", "设置", false, f, "30")).show()).toContain("仅接受文字频道");
  expect((await settingsFixture("53", "设置", false, f, "95")).show()).toContain("找不到");
  expect((await settingsFixture("53", "设置", false, f)).show()).not.toMatch(
    /解散招募|dismiss|directory|保存设置/,
  );
  for (const op of ["设置", "开启", "关闭", "查看"]) {
    const res = await f.slash("53", "游戏管理", op);
    expect(JSON.stringify(res) ?? "").not.toContain("custom_id");
  }
  const denied = await settingsFixture("51", "设置", false, f);
  expect(denied.show()).not.toContain("custom_id");
});
it("单处发布回执不明仍可管理其他面板和指定区域发布，原占位保留", async () => {
  const f = await settingsFixture("53", "全服");
  const pending = join(dir, "10-20-32.panel");
  await writeFile(pending, "");
  const page = await f.use("panels");
  expect(page).toContain("指定区域发布");
  expect(page).toContain("<#30>");
  expect(page).not.toContain("<#32>");
  expect(await f.use("bound", ["30"])).toContain("/20/30/90");
  expect(await f.use("update")).toContain("已刷新");
  expect(await readFile(pending, "utf8")).toBe("");
  expect([...f.messages.keys()]).toEqual(["90"]);
});
it("管理员可查看绑定、刷新原消息，目标仅限本服", async () => {
  const f = await settingsFixture("53", "全服");
  expect(await f.use("panels")).toContain("<#30>");
  expect(await f.use("bound", ["30"])).toContain("/20/30/90");
  expect(f.show()).not.toContain("发布面板");
  expect(await f.use("update")).toContain("已刷新");
  expect([...f.messages.keys()]).toEqual(["90"]);
  await f.use("back");
  expect(await f.use("locate", undefined, "30")).toContain("/20/30/90");
});
it("多选和清空自动保存，统一与单独冷却、数字弹窗均从私密消息原位操作", async () => {
  const f = await settingsFixture();
  expect(f.action("mini")).toMatchObject({ min_values: 0, max_values: 5 });
  expect(await f.use("mini", ["duel", "pressure"])).toContain("2/5");
  expect(
    f
      .action("mini")
      .options.filter((o: { default: boolean }) => o.default)
      .map((o: { value: string }) => o.value),
  ).toEqual(["duel", "pressure"]);
  expect(await f.use("mini", [])).toContain("0/5");
  expect(f.action("minutes").options.map((o: { value: string }) => o.value)).toEqual([
    "0",
    "5",
    "10",
    "15",
    "30",
    "60",
    "custom",
    "split",
  ]);
  await f.use("minutes", ["0"]);
  await f.use("minutes", ["split"]);
  await f.use("chooseCool", ["duel"]);
  await f.use("minutes", ["custom"], "1440");
  expect(f.read().areas["30"]?.minutes).toEqual({ mystery: 0, duel: 1440 });
  await f.use("chooseCool", ["duel"]);
  expect(await f.use("minutes", ["custom"], "1441")).toContain("1440");
  expect(f.read().areas["30"]?.minutes?.duel).toBe(1440);
  await f.use("minutes", ["default"]);
  expect(f.read().areas["30"]?.minutes).toEqual({ mystery: 0 });
  await f.use("back");
  await f.use("minutes", ["15"]);
  expect(f.read().areas["30"]?.minutes).toEqual({ mystery: 15 });
  expect([...f.messages.keys()]).toEqual(["90"]);
});
it("论坛普通开关与冷却不传给帖子，管理禁止单款后隐藏选项，解除后只恢复原选项", async () => {
  const f = await settingsFixture("53", "设置");
  expect(f.show()).toContain("测试服");
  expect(f.show()).toContain("休闲区");
  await f.use("all");
  await f.use("minutes", ["60"]);
  const owner = await settingsFixture("51", "", false, f);
  expect(owner.show()).toContain("0/5");
  expect(owner.show()).toContain("15 分钟");
  await owner.use("mini", ["duel", "pressure"]);
  await f.use("none");
  expect((await settingsFixture("52", "", false, f)).show()).toContain("2/5");
  const closed = await settingsFixture("53", "关闭", false, f);
  await closed.use("lockMini", ["duel"]);
  expect(closed.action("lockMini").options).not.toContainEqual(
    expect.objectContaining({ value: "duel" }),
  );
  const after = await settingsFixture("51", "", false, f);
  expect(after.show()).toContain("休闲区已禁止使用死斗");
  expect(after.action("mini").options).not.toContainEqual(
    expect.objectContaining({ value: "duel" }),
  );
  expect(after.show()).toContain("1/5");
  await after.use("minutes", ["split"]);
  expect(after.action("chooseCool").options).not.toContainEqual(
    expect.objectContaining({ value: "duel" }),
  );
  await after.use("back");
  await after.use("mini", ["pressure"]);
  const reopen = await settingsFixture("53", "开启", false, f);
  expect(reopen.action("lockMini").options).toEqual([{ label: "死斗", value: "duel" }]);
  expect(await reopen.use("lockMini", ["duel"])).toContain("该区域暂无游戏限制");
  expect((await settingsFixture("53", "查看", false, f, "30")).show()).toContain("2/5");
  // 旧菜单没有显示刚恢复的死斗，不能因提交旧页面而覆盖这项选择。
  expect(await after.use("mini", ["mute"])).toContain("2/5");
  expect(after.action("mini").options).toContainEqual(
    expect.objectContaining({ value: "duel", default: true }),
  );
  expect((await settingsFixture("53", "查看", false, f, "32")).show()).toContain("0/5");
});
it("指定文字频道仅开放两款小游戏，子区默认关闭，不继承桌游与冷却", async () => {
  const f = await settingsFixture("53", "设置", true);
  await f.use("mini", ["name", "mute"]);
  const mini = (channelId: string) =>
    gameOpen(
      f.read(),
      {
        channelId,
        guildId: "20",
        ...(channelId !== "31" ? { parentId: "31" } : {}),
        tableAllowed: false,
        excluded: false,
      },
      "mute",
    );
  expect(mini("31")).toBe(true);
  expect(mini("32")).toBe(false);
  expect(f.show()).toContain("2/5");
  const area = areaStore(dir, "10", "20");
  for (const selected of [["x1"], []]) {
    await f.use("table", selected);
    expect(area.tableAllowed("31", undefined, "x1")).toBe(!!selected.length);
    expect(area.allowed("32", "31")).toBe(false);
    expect(area.tableAllowed("32", "31", "x1")).toBe(false);
  }
  const owner = await settingsFixture("51", "", true, f);
  expect(owner.show()).toContain("本子区游戏设置");
  await owner.use("mini", ["duel"]);
  expect((await settingsFixture("53", "查看", true, f, "30")).show()).toContain("1/5");
  for (const id of ["32", "33", "34"])
    expect((await settingsFixture("53", "查看", true, f, id)).show()).toContain("0/5");
  expect([...f.messages.keys()]).toEqual(["90"]);
});
it("全服大范围禁止必须确认，区域解除不能覆盖全服禁令，全部禁止时收起控件", async () => {
  const f = await settingsFixture("53", "全服");
  const owner = await settingsFixture("51", "", false, f);
  await owner.use("all");
  await f.use("limits");
  await f.use("ban");
  expect(await f.use("allGames")).toContain("确认全服禁止");
  expect(f.read().areas["20"]).toBeUndefined();
  await f.use("confirmBan");
  const closed = await settingsFixture("51", "", false, f);
  expect(closed.show()).toContain("管理组已禁止本区域使用游戏功能");
  expect(closed.show()).toContain('"components":[]');
  const lift = await settingsFixture("53", "开启", false, f);
  expect(lift.show()).toContain("该区域暂无游戏限制");
  expect((await settingsFixture("52", "", false, f)).show()).toContain("全服已禁止");
  await f.use("back");
  await f.use("unban");
  await f.use("allGames");
  expect((await settingsFixture("51", "", false, f)).show()).toContain("5/5");
});

it("全服冷却仅用于未设置的区域，管理组批量维护昵称，开发者单独调参", async () => {
  const f = await settingsFixture("53", "全服");
  await f.use("cool");
  await f.use("minutes", ["30"]);
  expect(f.read().areas["20"]?.minutes).toEqual({ mystery: 30 });
  const owner = await settingsFixture("51", "", false, f);
  expect(owner.show()).toContain("30 分钟");
  await owner.use("minutes", ["5"]);
  await f.use("minutes", ["60"]);
  expect((await settingsFixture("51", "", false, f)).show()).toContain("5 分钟");
  expect((await settingsFixture("53", "查看", false, f, "31")).show()).toContain("60 分钟");
  await f.use("back");
  expect(f.show()).not.toContain("开发者设置");
  await f.use("nick");
  const oldNames = openStore(dir, "10", "20").state.names;
  await f.use("addNick", undefined, "甲，乙\n甲");
  await f.use("delNick", undefined, "乙");
  expect(openStore(dir, "10", "20").state.names).toEqual([...oldNames, "甲"]);
  const d = await settingsFixture("50", "全服", false, f);
  await d.use("developer");
  await d.use("params");
  await d.use("parameter", ["duelTurn"]);
  await d.use("value", undefined, "17");
  expect(openStore(dir, "10", "20").state.parameters?.duelTurn).toBe(17);
  await d.use("back");
  expect(await d.use("reset", undefined, "不重置")).toContain("仅开发者可确认重置");
});
it("移除管理组后，旧按钮不能继续设置频道", async () => {
  const f = await settingsFixture("53", "设置");
  const before = f.read();
  await f.send("53", {
    type: 3,
    message: f.message,
    member: { user: { id: "53" }, roles: ["60"], permissions: "1024" },
    data: { custom_id: f.action("all").custom_id, component_type: 2 },
  });
  expect(f.read()).toEqual(before);
});

it("指定非本服频道时拒绝读取或改动目标", async () => {
  const f = await settingsFixture("53", "设置", false, undefined, "999");
  expect(f.show()).toContain("找不到区域");
  expect(f.read().areas["999"]).toBeUndefined();
});

it("帖主失去玩家资格后不能从新旧面板开启桌游，已有位置授权也须复核", async () => {
  const f = await settingsFixture();
  const member = { user: { id: "51" }, roles: [], permissions: "1024" };
  const choose = async (menu: typeof f) =>
    menu.send("51", {
      type: 3,
      message: menu.message,
      member,
      data: { component_type: 3, custom_id: menu.action("table").custom_id, values: ["x1"] },
    });
  const before = f.read();
  expect(JSON.stringify(await choose(f))).toContain("玩家资格");
  expect(f.read()).toEqual(before);
  const owner = await settingsFixture("51", "", false, f);
  await owner.use("table", ["x1"]);
  await owner.use("table", []);
  const prior = owner.read();
  const again = await settingsFixture("51", "", false, owner);
  expect(JSON.stringify(await choose(again))).toContain("玩家资格");
  expect(owner.read()).toEqual(prior);
  const read = await f.send("52", {
    type: 2,
    member: { ...member, user: { id: "52" } },
    data: { type: 1, name: "游戏设置", guild_id: "20", id: f.ids.get("游戏设置") },
  });
  expect(JSON.stringify(read)).toContain("仅查看");
});

it("普通频道提示联系管理组，普通子区提示联系楼主", async () => {
  const f = await fixture(true);
  const data = {
    guild_id: "20",
    id: f.ids.get("神秘小游戏"),
    name: "神秘小游戏",
    type: 1,
    options: [{ name: "死斗", type: 1 }],
  };
  expect(
    await f.send("52", { type: 2, channel_id: "31", channel: { ...forum, type: 0 }, data }),
  ).toMatchObject({ content: "本频道尚未开放该游戏，请联系管理组。" });
  expect(await f.send("52", { type: 2, data })).toMatchObject({
    content: "本子区尚未开放该游戏，请联系楼主。",
  });
});

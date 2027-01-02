import { resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createFriendCards, type FriendResult } from "../src/cards.js";
import { discordRest, record } from "../src/discord-rest.js";
import { connectGateway } from "../src/gateway.js";
import { type BotPorts, createGuildBot, type GameRequest } from "../src/live.js";
import { targeted } from "../src/target-card.js";

const memory = vi.hoisted(() => ({ files: new Map<string, string>() }));
vi.mock("node:fs/promises", () => ({
  readdir: async (dir: string) =>
    [...memory.files.keys()]
      .filter((key) => key.startsWith(`${dir.replaceAll("\\", "/")}/`))
      .map((key) => ({ name: key.slice(dir.length + 1), isFile: () => true })),
  readFile: async (path: string) => {
    const value = memory.files.get(path.replaceAll("\\", "/"));
    if (!value) throw Error("找不到合成绑定");
    return value;
  },
}));
vi.mock("../src/gateway.js", () => ({ connectGateway: vi.fn() }));
const app = "10";
const teamId = "11111111-2222-4333-8444-000000000000";
const ref = "a".repeat(22);
const now = () => Math.floor(Date.now() / 1000);
const stats = {
  status: "ok",
  online: 1,
  waiting: 1,
  playing: 0,
  features: ["dm", "switch"],
} as const;
afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  memory.files.clear();
});

function command(guild: string, id: string) {
  return {
    application_id: app,
    guild_id: guild,
    channel_id: "30",
    channel: { id: "30", type: 0 },
    member: { user: { id: "51" }, roles: [], permissions: "1024" },
    type: 2,
    id,
    token: `mock${id}`,
    data: {
      type: 1,
      guild_id: guild,
      name: "桌游",
      id: `${guild}1`,
      options: [{ type: 1, name: "我的房间" }],
    },
  };
}
function invite() {
  const body = targeted("51", ref, "中国象棋", "90", now() + 250, "52");
  const message = {
    ...body,
    id: "70",
    author: { id: app },
    channel_id: "40",
    components: [
      {
        type: 1,
        components: ["j", "d"].map((op) => ({ type: 2, custom_id: `og:dm:${op}:31:51:${ref}` })),
      },
    ],
  };
  return {
    type: 3,
    context: 1,
    application_id: app,
    id: "91",
    token: "mock91",
    channel_id: "40",
    channel: { id: "40", type: 1 },
    user: { id: "51" },
    message,
    data: { component_type: 2, custom_id: `og:dm:j:31:51:${ref}` },
  };
}
function setup() {
  const guildId = "21";
  const rows: unknown[] = [];
  const calls: string[] = [];
  const requests: GameRequest[] = [];
  const decisions: string[] = [];
  const cards = invite();
  let source = "21";

  const send = vi.fn(async (url: string, options: RequestInit) => {
    const path = url.slice("https://discord.com/api/v10".length);
    calls.push(`${options.method} ${path}`);
    if (path === "/applications/10/guilds/21/commands") {
      if (options.method === "GET") return Response.json(rows);
      if (options.method !== "POST" || typeof options.body !== "string") throw Error();
      const data: unknown = JSON.parse(options.body);
      if (!record(data)) throw Error();
      const created = {
        ...data,
        id: guildId + String(rows.length + 1),
        application_id: app,
        guild_id: guildId,
      };
      rows.push(created);
      return Response.json(created);
    }
    if (path === "/channels/40/messages/70" && options.method === "GET")
      return Response.json(cards.message);
    if (path === "/channels/31") return Response.json({ id: "31", type: 0, guild_id: source });
    if (path === "/channels/31/permissions/member/51")
      return Response.json({ permissions: "1024" });
    if (path === `/guilds/${source}/members/51`)
      return Response.json({ user: { id: "51" }, roles: ["61"] });
    if (path.startsWith("/interactions/") || path.startsWith("/webhooks/"))
      return Response.json({});
    throw Error("出现非预期请求");
  });
  vi.stubGlobal("fetch", send);
  const origin = "https://game.example.invalid";
  const ports: BotPorts<FriendResult> = {
    ...createFriendCards(["x1"], origin),
    guildId,
    applicationId: app,
    origin,
    panelDirectory: resolve("memory", "production"),
    allowsGuild: (g) => g === guildId,
    authorize: (entry) => entry.guildId === guildId,
    recruitAllowed: () => true,
    game: {
      async request(input) {
        requests.push(input);
        if (input.guildId !== guildId) throw Error("跨服请求");
        if (input.op === "inviteState")
          return {
            ...stats,
            teamId,
            game: "x1",
            expiresAt: now() + 250,
            members: 1,
            capacity: 2,
          };
        return { ...stats, status: input.op === "panel" ? "ok" : "no_room" };
      },
    },
    cards: {
      reference: () => undefined,
      async request(input) {
        if (input.guildId !== guildId) throw Error("跨服邀请");
        decisions.push(input.guildId);
        return { kind: "join", result: { ...stats, status: "no_room" } };
      },
    },
  };
  const make = (config = ports) => createGuildBot(config, "synthetic");
  async function installed() {
    const bot = make();
    await bot.register();
    calls.length = 0;
    return bot;
  }
  function dispatch(event: unknown) {
    const gateway = vi.mocked(connectGateway).mock.calls[0];
    if (!gateway) throw Error("没有 Gateway");
    gateway[2](event);
  }
  function bind(p: BotPorts<FriendResult>) {
    memory.files.set(
      `${p.panelDirectory.replaceAll("\\", "/")}/10-${p.guildId}-40-31-0-${teamId}-91-0.invite`,
      "70\n",
    );
  }
  return {
    ports,
    make,
    installed,
    calls,
    requests,
    decisions,
    dispatch,
    bind,
    move: (id: string) => {
      source = id;
    },
  };
}
it("单条 Gateway 只接收本服同应用指令，错误来源不占用本人去重记录", async () => {
  const f = setup();
  const bot = await f.installed();
  try {
    await bot.start();
    expect(connectGateway).toHaveBeenCalledTimes(1);
    f.dispatch(command("20", "91"));
    f.dispatch(command("21", "91"));
    f.dispatch(command("21", "91"));
    f.dispatch({ ...command("21", "92"), data: command("20", "92").data });
    f.dispatch({ ...command("21", "93"), channel: { id: "30", type: 0, guild_id: "20" } });
    f.dispatch({ ...command("21", "96"), message: { guild_id: "20" } });
    f.dispatch({ ...command("21", "97"), context: 1 });
    f.dispatch({ ...command("21", "94"), application_id: "11" });
    f.dispatch(command("99", "95"));
    await vi.waitFor(() => expect(f.requests).toHaveLength(1));
    expect(f.requests.map((r) => r.guildId)).toEqual(["21"]);
    expect(f.calls.filter((p) => p.includes("/callback"))).toHaveLength(1);
  } finally {
    await bot.stop();
  }
});
it("指令只注册到授权服务器，常驻进程只读核对", async () => {
  const f = setup();
  const bot = f.make();
  try {
    await bot.register();
    expect(f.calls).toEqual(
      ["GET", "POST", "POST", "POST", "POST", "POST"].map(
        (method) => `${method} /applications/10/guilds/21/commands`,
      ),
    );
    expect(connectGateway).not.toHaveBeenCalled();
    f.calls.length = 0;
    await bot.start();
    expect(f.calls).toEqual(["GET /applications/10/guilds/21/commands"]);
    expect(connectGateway).toHaveBeenCalledOnce();
  } finally {
    await bot.stop();
  }
});
it("服号不符、站点无效、目录非绝对路径、应用缺失和撤权都拒绝装配", () => {
  const f = setup();
  for (const patch of [
    { guildId: "20" },
    { applicationId: "" },
    { origin: "https://game.example.invalid/other" },
    { panelDirectory: "relative" },
    { allowsGuild: () => false },
  ]) {
    expect(() => f.make({ ...f.ports, ...patch })).toThrow();
  }
  expect(f.calls).toEqual([]);
});
it("无原记录、伪造来源和转交的私信均被拒绝，已核原卡仅允许指定本人使用", async () => {
  const f = setup();
  f.bind(f.ports);
  const bot = await f.installed();
  try {
    await bot.start();
    await vi.waitFor(() =>
      expect(f.requests.filter((r) => r.op === "inviteState")).toHaveLength(1),
    );
    f.requests.length = 0;
    f.calls.length = 0;
    const dm = invite();
    f.dispatch({ ...dm, id: "81", message: { ...dm.message, id: "71" } });
    f.dispatch({ ...dm, id: "82", user: { id: "52" } });
    f.dispatch({ ...dm, id: "83", message: { ...dm.message, author: { id: "11" } } });
    f.dispatch({ ...dm, id: "84", message: { ...dm.message, message_reference: {} } });
    f.dispatch({ ...dm, id: "85", channel: { id: "40", type: 1, guild_id: "20" } });
    f.dispatch({ ...dm, id: "86", message: { ...dm.message, application_id: "11" } });
    f.dispatch({ ...dm, id: "87", data: { ...dm.data, guild_id: "20" } });
    expect(f.calls).toEqual([]);
    f.dispatch(dm);
    await vi.waitFor(() => expect(f.decisions).toEqual(["21"]));
    expect(f.requests.every((r) => r.guildId === "21")).toBe(true);
    f.move("20");
    f.dispatch({ ...dm, id: "93", token: "mock93" });
    await vi.waitFor(() => expect(f.calls.some((p) => p.includes("mock93/messages"))).toBe(true));
    expect(f.decisions).toEqual(["21"]);
  } finally {
    await bot.stop();
  }
});
it("私密换桌确认只认原邀请的队伍、引用与本人，确认消息使用新 ID", async () => {
  const f = setup();
  f.bind(f.ports);
  const bot = await f.installed();
  try {
    await bot.start();
    await vi.waitFor(() =>
      expect(f.requests.filter((r) => r.op === "inviteState")).toHaveLength(1),
    );
    f.requests.length = 0;
    f.calls.length = 0;
    const dm = invite();
    const from = "33333333-2222-4333-8444-000000000000";
    function confirm(id: string, team: string, recipient: string, inviteRef: string) {
      const custom_id = `og:dm:s:${team.replaceAll("-", "")}:${from.replaceAll("-", "")}:${inviteRef}`;
      const keep = `og:dm:k:31:51:${inviteRef}`;
      const message = {
        ...dm.message,
        id: "71",
        flags: 64,
        webhook_id: app,
        interaction_metadata: { user: { id: recipient } },
        components: [
          {
            type: 1,
            components: [
              { type: 2, custom_id },
              { type: 2, custom_id: keep },
            ],
          },
        ],
      };
      return { ...dm, id, message, data: { component_type: 2, custom_id } };
    }
    f.dispatch(confirm("92", teamId, "52", ref));
    f.dispatch(confirm("93", teamId, "51", "c".repeat(22)));
    f.dispatch(confirm("94", teamId.replace("11111111", "22222222"), "51", ref));
    expect(f.calls).toEqual([]);
    f.dispatch(confirm("95", teamId, "51", ref));
    await vi.waitFor(() =>
      expect(f.requests.filter((r) => r.op === "join")).toMatchObject([
        { guildId: "21", teamId, switchFrom: from, inviteId: ref },
      ]),
    );
    expect(f.requests.every((r) => r.guildId === "21")).toBe(true);
  } finally {
    await bot.stop();
  }
});
it("正式服未通过只读核对时不建立连接，不自行注册", async () => {
  const f = setup(),
    bot = f.make();
  await expect(bot.start()).rejects.toMatchObject({ code: "BOT_CONFIG" });
  expect(connectGateway).not.toHaveBeenCalled();
  expect(f.calls).toEqual(["GET /applications/10/guilds/21/commands"]);
  await bot.stop();
});
it("HTTP 边界拒绝全局指令、空服号和批量替换", async () => {
  const send = vi.fn(async () => Response.json([]));
  const rest = discordRest("synthetic", send, new AbortController().signal);
  for (const path of [
    "/applications/10/commands",
    "/applications/10/guilds/0/commands",
    "/applications/10/guilds/20/commands/88",
  ])
    await expect(rest("POST", path, {})).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
});

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { areaAllowed } from "../src/access.js";
import { areaStatus, describeArea } from "../src/area-directory.js";
import { areaInteractions } from "../src/area-interactions.js";
import { createFriendCards } from "../src/cards.js";
import { discordRest, record } from "../src/discord-rest.js";
import { type BotPorts, createGuildBot, type GameRequest } from "../src/index.js";
import type { Message } from "../src/live.js";
import { liveInteractions } from "../src/live-interactions.js";
import { refreshPublished } from "../src/refresh.js";

let directory: string;
beforeEach(async () => {
  vi.stubGlobal(
    "WebSocket",
    class {
      constructor() {
        throw Error("离线测试禁止接入 Gateway");
      }
    },
  );
  vi.stubGlobal("fetch", () => {
    throw Error("离线测试禁止外联");
  });
  directory = await mkdtemp(join(tmpdir(), "odysseia-bot-"));
});
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  await rm(directory, { recursive: true, force: true });
});

const row = (control: object) => [{ type: 1, components: [control] }];
const games = [
  ...row({ type: 3, custom_id: "games", options: [{ label: "中国象棋", value: "x1" }] }),
  ...row({ type: 2, style: 1, custom_id: "join", label: "加入房间" }),
];
const create = row({ type: 2, style: 1, custom_id: "create", label: "创建免费私人房" });
const invite = row({ type: 5, custom_id: "invite" });
const destination = "https://game.example.com/play";
const controls = {
  games: { component_type: 3, custom_id: "games", values: ["x1"] },
  create: { component_type: 2, custom_id: "create" },
  invite: {
    component_type: 5,
    custom_id: "invite",
    values: ["52"],
    resolved: { users: { "52": { id: "52" } }, members: { "52": { roles: ["60"] } } },
  },
};
const app = "10",
  guild = "20",
  room = "30",
  player = "51";
const base = {
  guild_id: guild,
  channel_id: room,
  channel: { type: 11, id: room, parent_id: "31" },
  member: { user: { id: player }, roles: ["60"], permissions: "1024" },
  application_id: app,
};
function command(id: string, name = "发布面板", admin = true) {
  return {
    ...base,
    id,
    token: `case-${id}`,
    type: 2,
    data: {
      id: admin ? "81" : "80",
      guild_id: guild,
      type: 1,
      name: admin ? "游戏管理" : "桌游",
      options: [{ type: 1, name }],
    },
  };
}
function click(id: string, data: object, components: object[], privateMessage = true) {
  return {
    ...base,
    id,
    token: `case-${id}`,
    type: 3,
    data,
    message: {
      id: privateMessage ? "91" : "90",
      channel_id: room,
      author: { id: app },
      components,
      flags: privateMessage ? 64 : 0,
      interaction_metadata: { user: { id: player } },
    },
  };
}
type Result = { link?: string };
function fixture() {
  const requests: GameRequest[] = [];
  const ports: BotPorts<Result> = {
    guildId: guild,
    applicationId: app,
    origin: "https://game.example.com",
    panelDirectory: directory,
    enabledGames: ["x1"],
    allowsGuild: (id) => id === guild,
    authorize: (input) =>
      input.roleIds.includes("60") && input.channelType === 11 && input.parentId === "31",
    game: {
      async request(input) {
        requests.push(input);
        return input.op === "create" || input.op === "mine" ? { link: destination } : {};
      },
    },
    decode: (input) => {
      if (input.custom_id === "games") return { op: "game", game: "x1" };
      if (input.custom_id === "create") return { op: "create", game: "x1" };
      if (input.custom_id === "invite") return { op: "invite", game: "x1" };
      if (input.custom_id === "join") return { op: "join" };
      return null;
    },
    render: (intent, result) => {
      if (intent.op === "publish") return { content: "游戏大厅", components: games };
      if (intent.op === "game") return { content: "中国象棋", components: create };
      if (result.link)
        return {
          components: [
            ...invite,
            ...row({ type: 2, style: 5, label: "进入游戏", url: result.link }),
          ],
        };
      return { content: "仅本人可见" };
    },
    privateLink: (result) => result.link,
  };
  const calls: { path: string; method: string; body: unknown; auth: boolean }[] = [];
  const commands: Record<string, unknown>[] = [{ id: "89", type: 1, name: "公告" }];
  const reads = new Map<string, unknown>([
    ["/channels/30/permissions/member/52", { permissions: "1024" }],
    ["/channels/30/permissions/member/53", { permissions: "1024" }],
    ["/channels/30/permissions/member/54", { permissions: "1024" }],
    ["/guilds/20/members/52", { user: { id: "52" }, roles: ["60"] }],
  ]);
  let channelResult = 200,
    callbackResult = 204;
  const send: typeof fetch = async (url, init) => {
    if (
      typeof url !== "string" ||
      !url.startsWith("https://discord.com/api/v10/") ||
      init?.redirect !== "error" ||
      !init.method
    )
      throw Error();
    const path = url.slice("https://discord.com/api/v10".length);
    const method = init.method;
    const body: unknown = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    const auth = new Headers(init.headers).has("authorization");
    calls.push({ path, method, body, auth });
    if (path.startsWith("/applications/10/guilds/20/commands")) {
      if (method === "GET") return Response.json(commands);
      if (!record(body)) throw Error();
      if (method === "POST") {
        const item = {
          application_id: app,
          guild_id: guild,
          id: String(79 + commands.length),
          ...body,
        };
        commands.push(item);
        return Response.json(item);
      }
      const current = commands.find((c) => path.endsWith(`/${c.id}`));
      if (method !== "PATCH" || !current) throw Error();
      Object.assign(current, body);
      return Response.json(current);
    }
    if (path.startsWith("/interactions/")) return new Response(null, { status: callbackResult });
    if (path.startsWith("/webhooks/")) return Response.json({});
    if (path.startsWith("/channels/") || path.startsWith("/guilds/")) {
      if (method === "GET")
        return reads.has(path)
          ? Response.json(reads.get(path))
          : new Response(null, { status: 404 });
      if (!channelResult) throw Error("不得传出原异常");
      return Response.json(
        { channel_id: room, id: "90", author: { id: app } },
        { status: channelResult },
      );
    }
    throw Error("未预期的路径");
  };
  const router = (transport: typeof fetch = send) => {
    const stop = new AbortController();
    return liveInteractions(
      ports,
      discordRest("synthetic", transport, stop.signal),
      new Map([
        ["桌游", "80"],
        ["游戏管理", "81"],
      ]),
      stop.signal,
    );
  };
  return {
    calls,
    commands,
    ports,
    requests,
    send,
    router,
    reads,
    lookups: () =>
      calls.filter((c) => c.method === "GET" && c.path.startsWith("/channels/")).map((c) => c.path),
    channel: (status: number) => {
      channelResult = status;
    },
    callback: (status: number) => {
      callbackResult = status;
    },
    publicCalls: () => calls.filter((c) => c.path.startsWith("/channels/") && c.method !== "GET"),
    replies: () => calls.filter((c) => c.path.startsWith("/webhooks/")),
  };
}

it("注册仅逐名补本服两条，复跑不写，冲突整批停止，公告及其他作用域不动", async () => {
  const f = fixture();
  vi.stubGlobal("fetch", f.send);
  const bot = createGuildBot(f.ports, "synthetic");
  await expect(bot.start()).rejects.toMatchObject({
    code: "BOT_CONFIG",
    message: expect.stringContaining("核对"),
  });
  expect(f.calls.map((c) => c.method)).toEqual(["GET"]);
  await bot.register();
  const original = f.commands[0];
  expect(f.commands.map((c) => c.name)).toEqual([
    "公告",
    "桌游",
    "游戏管理",
    "神秘小游戏",
    "游戏设置",
  ]);
  expect(JSON.stringify(f.commands.slice(0, 3))).not.toMatch(/签到|排行榜|金币|个人中心/);
  await bot.register();
  const [playerCmd, admin] = f.commands.slice(1);
  if (!playerCmd || !admin) throw Error();
  playerCmd.description = "旧版";
  await bot.register();
  expect(f.calls.map((c) => c.method)).toEqual([
    "GET",
    "GET",
    "POST",
    "POST",
    "POST",
    "POST",
    "GET",
    "GET",
    "PATCH",
  ]);
  expect(f.calls.at(-1)?.path).toBe("/applications/10/guilds/20/commands/80");
  playerCmd.description = "旧版";
  admin.options = [{ name: "公告", type: 1 }];
  await expect(bot.register()).rejects.toThrow("冲突");
  expect(f.calls.slice(9).map((c) => c.method)).toEqual(["GET"]);
  expect(original).toEqual({ id: "89", type: 1, name: "公告" });
  expect(
    f.calls.every((c) => c.auth && c.path.startsWith("/applications/10/guilds/20/commands")),
  ).toBe(true);
  expect(() => createGuildBot({ ...f.ports, allowsGuild: () => false }, "synthetic")).toThrow(
    "正式服",
  );
  await bot.stop();
});

it("重启后刷新同帖，选象棋、免费私房、定向邀请、我的房间全程只编辑本人回复", async () => {
  const f = fixture();
  await f.router()(command("100"));
  const route = f.router();
  await route(command("101"));
  const selected = click("102", controls.games, games, false);
  await Promise.all([route(selected), route(selected)]);
  await route(click("103", controls.create, create));
  await route(click("104", controls.create, create));
  await route({
    ...click("105", controls.invite, invite),
    actorId: "777",
    targetId: "999",
    roles: ["777"],
  });
  await route(command("106", "我的房间", false));
  expect(f.requests.map((r) => r.op)).toEqual([
    "publish",
    "publish",
    "game",
    "create",
    "invite",
    "mine",
  ]);
  expect(f.requests[4]).toEqual({
    guildId: guild,
    channelId: room,
    parentId: "31",
    actorId: player,
    op: "invite",
    targetId: "52",
    game: "x1",
    interactionId: "105",
  });
  expect(f.publicCalls().map((c) => [c.method, c.path])).toEqual([
    ["POST", "/channels/30/messages"],
    ["PATCH", "/channels/30/messages/90"],
  ]);
  expect(f.publicCalls()[0]?.body).toMatchObject({
    nonce: "100",
    enforce_nonce: true,
    allowed_mentions: { parse: [] },
  });
  expect(JSON.stringify(f.publicCalls())).not.toContain(destination);
  const ack = f.calls.filter((c) => c.path.startsWith("/interactions/"));
  expect(ack).toHaveLength(7);
  for (const c of ack)
    expect(c).toMatchObject({
      method: "POST",
      auth: false,
      body: { type: 5, data: { flags: 64 } },
    });
  expect(f.replies()).toHaveLength(7);
  for (const c of f.replies()) {
    expect(c).toMatchObject({
      method: "PATCH",
      auth: false,
      body: { allowed_mentions: { parse: [] } },
    });
    expect(c.path).toMatch(/^\/webhooks\/10\/case-\d+\/messages\/@original$/);
  }
  expect(JSON.stringify(f.replies()[3]?.body)).toContain(destination);
  expect(f.replies()[4]?.body).toMatchObject({
    embeds: [{ description: expect.stringContaining("已受理") }],
  });
});

it("错服、公告、伪造管理、未绑定、转交私密菜单、选项注入和身份不合均无业务副作用", async () => {
  const f = fixture();
  const route = f.router();
  const admin = command("200");
  await route({ ...admin, guild_id: "99" });
  await route({ ...admin, data: { ...admin.data, name: "公告" } });
  await route({ ...admin, data: { ...admin.data, guild_id: undefined } });
  expect(f.calls).toHaveLength(0);
  await route({
    ...admin,
    member: { user: { id: player }, roles: [], permissions: "8" },
    roles: ["60"],
  });
  await route(click("201", controls.games, games, false));
  await route({
    ...click("202", controls.create, create),
    member: { user: { id: "99" }, roles: ["60"] },
  });
  await route(click("203", { ...controls.games, values: ["d1"] }, games));
  await route(click("204", { ...controls.invite, values: [player] }, invite));
  await route({ ...command("205"), channel: { ...base.channel, parent_id: "32" } });
  f.ports.decode = () => ({ op: "publish" });
  await route(click("206", controls.create, create));
  f.ports.decode = () => ({ op: "create", game: "d1" });
  await route(click("207", controls.create, create));
  expect(f.requests).toEqual([]);
  expect(f.publicCalls()).toEqual([]);
  expect(f.replies()).toHaveLength(8);
});

it("回调不可确认不执行业务，重投不补办，回复失败不降级", async () => {
  const f = fixture();
  const route = f.router();
  f.callback(403);
  await expect(route(command("301"))).rejects.toThrow("拒绝");
  f.callback(204);
  await route(command("301"));
  expect(f.requests).toEqual([]);
  expect(f.calls).toHaveLength(1);
  f.ports.game.request = async () => {
    throw Error("敏感上游详情");
  };
  await route(command("302", "加入", false));
  expect(f.publicCalls()).toHaveLength(0);
  expect(JSON.stringify(f.replies())).not.toMatch(/敏感上游详情/);
  expect(f.replies()[0]?.body).toMatchObject({
    embeds: [{ description: expect.stringContaining("暂时") }],
  });
});

it("创建明确拒绝允许重试，回执丢失跨重启暂停，普通 404 不当成原消息已删除", async () => {
  const f = fixture();
  f.channel(403);
  await f.router()(command("310"));
  f.channel(0);
  await f.router()(command("311"));
  f.channel(200);
  await f.router()(command("312"));
  expect(f.publicCalls()).toHaveLength(2);
  expect(JSON.stringify(f.replies())).not.toContain("原异常");
  const other = (id: string) => ({
    ...command(id),
    channel_id: "32",
    channel: { ...base.channel, id: "32" },
  });
  // 独立频道中回执的频道不匹配，同样不绑定。
  await f.router()(other("313"));
  await f.router()(other("314"));
  expect(f.publicCalls()).toHaveLength(3);
  f.ports.panelDirectory = join(directory, "second");
  await f.router()(command("315"));
  f.channel(404);
  await f.router()(command("316"));
  await f.router()(command("317"));
  expect(
    f
      .publicCalls()
      .slice(3)
      .map((c) => c.method),
  ).toEqual(["POST", "PATCH", "PATCH"]);
});

it("手动删除常驻消息后，重新发布只补一张并持久绑定；普通刷新仍改原消息", async () => {
  const f = fixture();
  f.ports.banner = pixel;
  const file = join(directory, "10-20-30.panel");
  await writeFile(file, "89\n");
  const restore: typeof fetch = async (url, init) => {
    if (String(url).endsWith("/channels/30/messages/89") && init?.method === "PATCH")
      return Response.json({ code: 10008 }, { status: 404 });
    return f.send(url, init);
  };
  await f.router(restore)(command("318"));
  expect(await readFile(file, "utf8")).toBe("90\n");
  expect(JSON.stringify(f.replies()[0]?.body)).toContain("重新发布");
  await f.router(restore)(command("319"));
  expect(f.publicCalls().map((c) => [c.method, c.path])).toEqual([
    ["POST", "/channels/30/messages"],
    ["PATCH", "/channels/30/messages/90"],
  ]);
});

it("两次发布同时碰到原消息已删除，先到的补发完成后迟到的回执不能覆盖新绑定", async () => {
  const f = fixture();
  const file = join(directory, "10-20-30.panel");
  await writeFile(file, "89\n");
  let start!: () => void;
  let finish!: () => void;
  const entered = new Promise<void>((resolve) => {
    start = resolve;
  });
  const held = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let edits = 0;
  const send: typeof fetch = async (url, init) => {
    if (init?.method === "PATCH" && String(url).endsWith("/channels/30/messages/89")) {
      if (++edits === 1) {
        start();
        await held;
      }
      return Response.json({ code: 10008 }, { status: 404 });
    }
    return f.send(url, init);
  };
  // 两个独立处理器共享持久目录，避免被单进程的连点保护提前拦下。
  const late = f.router(send)(command("320"));
  await entered;
  try {
    await f.router(send)(command("321"));
    expect(edits).toBe(2);
    expect(await readFile(file, "utf8")).toBe("90\n");
  } finally {
    finish();
    await late;
  }
  expect(f.publicCalls().map((c) => c.method)).toEqual(["POST"]);
  expect(await readFile(file, "utf8")).toBe("90\n");
});

it("补发前撤权不发，明确拒绝后可由本人再试，回执不明时重启也不重复发布", async () => {
  const f = fixture();
  const file = join(directory, "10-20-30.panel");
  await writeFile(file, "89\n");
  let revoke = true;
  const send: typeof fetch = async (url, init) => {
    if (init?.method === "PATCH" && String(url).endsWith("/channels/30/messages/89")) {
      if (revoke) f.ports.authorize = () => false;
      return Response.json({ code: 10008 }, { status: 404 });
    }
    return f.send(url, init);
  };
  const original = f.ports.authorize;
  await f.router(send)(command("322"));
  expect(f.publicCalls()).toHaveLength(0);
  revoke = false;
  f.ports.authorize = original;
  f.channel(403);
  await f.router(send)(command("323"));
  f.channel(0);
  await f.router(send)(command("324"));
  f.channel(200);
  await f.router(send)(command("325"));
  expect(f.publicCalls().map((c) => c.method)).toEqual(["POST", "POST"]);
  expect(await readFile(file, "utf8")).toBe("89\n");
});

it("禁止向公共面板带出私人链接，私密响应禁止跨站、未签发链接或覆盖提及", async () => {
  const f = fixture();
  const rendered: Message & { allowed_mentions: object } = {
    components: row({ type: 2, style: 5, url: destination }),
    allowed_mentions: { parse: ["everyone"] },
  };
  f.ports.render = () => rendered;
  await f.router()(command("320"));
  await f.router()(command("321", "加入", false));
  f.ports.game.request = async () => ({ link: "https://game.example.com.evil.invalid/play" });
  await f.router()(command("322", "我的房间", false));
  expect(f.publicCalls()).toHaveLength(0);
  expect(f.replies()).toHaveLength(3);
  expect(JSON.stringify(f.replies())).not.toMatch(/https|everyone/);
});

class Socket {
  static all: Socket[] = [];
  sent: unknown[] = [];
  readyState = 1;
  onmessage?: (event: { data: string }) => void;
  onclose?: (event: { code: number }) => void;
  constructor(readonly url: string) {
    Socket.all.push(this);
  }
  send(value: string) {
    this.sent.push(JSON.parse(value));
  }
  frame(op: number, d: unknown = null, t?: string, s?: number) {
    this.onmessage?.({ data: JSON.stringify({ op, t, d, s }) });
  }
  close(code: number) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
  static latest() {
    const ws = Socket.all.at(-1);
    if (!ws) throw Error();
    return ws;
  }
}
const ready = {
  application: { id: app },
  user: { id: app, bot: true },
  session_id: "sample",
  resume_gateway_url: "wss://gateway-us-east1-b.discord.gg",
};
const hello = { heartbeat_interval: 40000 };
async function connected(configure?: (ports: BotPorts<Result>) => void) {
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  Socket.all = [];
  vi.stubGlobal("WebSocket", Socket);
  const f = fixture();
  configure?.(f.ports);
  vi.stubGlobal("fetch", f.send);
  const bot = createGuildBot(f.ports, "synthetic");
  await bot.register();
  const reports: string[] = [];
  await bot.start((state) => reports.push(state));
  const ws = Socket.latest();
  ws.frame(10, hello);
  return { ...f, bot, ws, reports };
}

it("Gateway 零特权、心跳、按最后序号恢复并接收回放，旧连接和重复交互不二次发令", async () => {
  const { bot, ws, requests, calls } = await connected();
  expect(ws.url).toBe("wss://gateway.discord.gg/?v=10&encoding=json");
  expect(ws.sent).toEqual([
    { op: 2, d: { token: "synthetic", intents: 0, properties: expect.any(Object) } },
  ]);
  ws.frame(0, ready, "READY", 1);
  expect(bot.status().state).toBe("ready");
  await expect(bot.start()).rejects.toThrow("重复");
  await expect(bot.register()).rejects.toThrow("在线");
  ws.frame(0, command("500", "我的房间", false), "INTERACTION_CREATE", 2);
  await vi.advanceTimersByTimeAsync(20000);
  expect(ws.sent[1]).toEqual({ op: 1, d: 2 });
  ws.frame(11);
  ws.frame(7);
  expect(bot.status().state).toBe("retrying");
  await vi.advanceTimersByTimeAsync(2000);
  const next = Socket.latest();
  expect(next.url).toBe("wss://gateway-us-east1-b.discord.gg/?v=10&encoding=json");
  next.frame(10, hello);
  expect(next.sent[0]).toEqual({ op: 6, d: { token: "synthetic", session_id: "sample", seq: 2 } });
  ws.frame(0, command("501", "帮助", false), "INTERACTION_CREATE", 3);
  next.frame(0, command("500", "我的房间", false), "INTERACTION_CREATE", 3);
  next.frame(0, command("502", "加入", false), "INTERACTION_CREATE", 4);
  next.frame(0, {}, "RESUMED", 5);
  await vi.advanceTimersByTimeAsync(10);
  expect(requests.map((r) => r.interactionId)).toEqual(["500", "502"]);
  expect(
    calls.filter((c) => c.method === "POST" && c.path.startsWith("/applications/")),
  ).toHaveLength(4);
  await bot.stop();
  expect(bot.status()).toEqual({ state: "stopped", failures: 0 });
  expect(vi.getTimerCount()).toBe(0);
});

it("未确认心跳重连，失效会话重识别，错误凭据终止，不重试注册", async () => {
  const { bot, ws } = await connected();
  ws.frame(0, ready, "READY", 12);
  await vi.advanceTimersByTimeAsync(62000);
  const next = Socket.latest();
  expect(next).not.toBe(ws);
  next.frame(10, hello);
  expect(next.sent[0]).toMatchObject({ op: 6, d: { seq: 12 } });
  next.frame(9, false);
  await vi.advanceTimersByTimeAsync(4000);
  const fresh = Socket.latest();
  fresh.frame(10, hello);
  expect(fresh.sent[0]).toMatchObject({ op: 2, d: { intents: 0 } });
  fresh.close(4004);
  await vi.advanceTimersByTimeAsync(120000);
  expect(bot.status().state).toBe("blocked");
  expect(Socket.all).toHaveLength(3);
  await bot.stop();
});

it("未授权的恢复域名不得接收令牌，停止后不再调度", async () => {
  const { bot, ws } = await connected();
  ws.frame(
    0,
    { ...ready, resume_gateway_url: "wss://gateway.discord.gg.example.invalid" },
    "READY",
    1,
  );
  expect(bot.status().state).toBe("blocked");
  await bot.stop();
  await vi.advanceTimersByTimeAsync(120000);
  expect(Socket.all).toHaveLength(1);
});

it("仅本服指令的永久拒绝要求重新配置，临时故障仍由服务重试", async () => {
  for (const status of [403, 429, 503]) {
    const rest = discordRest(
      "synthetic",
      async () => new Response(null, { status }),
      new AbortController().signal,
    );
    const match = expect.objectContaining({ code: "BOT_CONFIG" });
    const result = rest("GET", "/applications/10/guilds/20/commands");
    await expect(result).rejects.toEqual(
      status === 403 ? match : expect.not.objectContaining({ code: "BOT_CONFIG" }),
    );
  }
});

it("Discord 全局限流期间禁止补写，等待 Retry-After 后仅显式调用才继续", async () => {
  vi.useFakeTimers();
  const send = vi.fn(async () =>
    Response.json(
      { global: true, retry_after: 3 },
      { status: 429, headers: { "Retry-After": "5" } },
    ),
  );
  const rest = discordRest("synthetic", send, new AbortController().signal);
  await expect(rest("GET", "/applications/10/guilds/20/commands")).rejects.toThrow("拒绝");
  await vi.advanceTimersByTimeAsync(4999);
  await expect(rest("POST", "/channels/30/messages", {})).rejects.toThrow("限流");
  expect(send).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(send).toHaveBeenCalledTimes(1);
  await expect(rest("GET", "/applications/10/guilds/20/commands")).rejects.toThrow("拒绝");
  expect(send).toHaveBeenCalledTimes(2);
});

it("同一应用的公告组件不抢答，邀请入口与紧接的选人是不同步骤", async () => {
  const f = fixture();
  const route = f.router();
  const other = click(
    "530",
    { component_type: 2, custom_id: "announcement" },
    row({ type: 2, custom_id: "announcement" }),
    false,
  );
  await route(other);
  expect(f.calls).toHaveLength(0);
  await route(command("531", "邀请", false));
  await route(click("532", controls.invite, invite));
  await route(click("533", controls.invite, invite));
  // 四人桌连续点选三位不同玩家，不能因为上一位刚受理而吞掉下一位。
  for (const target of ["53", "54"]) {
    const other = {
      ...controls.invite,
      values: [target],
      resolved: { users: { [target]: { id: target } }, members: { [target]: { roles: ["60"] } } },
    };
    await route(click(`5${target}`, other, invite));
  }
  expect(f.requests.map((r) => [r.op, r.targetId])).toEqual([
    ["invite", undefined],
    ["invite", "52"],
    ["invite", "53"],
    ["invite", "54"],
  ]);
});

it("仅使用选择器解析出的同服好友身份，受邀者资格被拒绝时不创建邀请", async () => {
  const f = fixture();
  const excluded = {
    ...controls.invite,
    resolved: { ...controls.invite.resolved, members: { "52": { roles: [] } } },
  };
  await f.router()(click("540", excluded, invite));
  expect(f.requests).toHaveLength(0);
  expect(f.replies()[0]?.body).toMatchObject({
    embeds: [{ description: expect.stringContaining("资格") }],
  });
});

it("发起邀请即使上游误回原始链接也不交给邀请人，被邀者另点加入只取本人短链", async () => {
  const f = fixture();
  const route = f.router();
  await f.router()(command("552"));
  f.ports.game.request = async (input) => {
    f.requests.push(input);
    return {
      link: input.op === "invite" ? "https://game.example.com/invite#locator=private" : destination,
    };
  };
  await route(click("550", controls.invite, invite));
  expect(JSON.stringify(f.replies()[1])).not.toContain("locator");
  await route({
    ...click("551", { component_type: 2, custom_id: "join" }, games, false),
    member: { user: { id: "52" }, roles: ["60"], permissions: "1024" },
  });
  expect(f.requests[2]).toEqual({
    op: "join",
    interactionId: "551",
    guildId: guild,
    channelId: room,
    parentId: "31",
    actorId: "52",
  });
  expect(JSON.stringify(f.replies().at(-1))).toContain(destination);
  expect(f.publicCalls()).toHaveLength(1);
  expect(JSON.stringify(f.publicCalls())).not.toMatch(/locator|https/);
});

function region(id: string, name: string, value: unknown = "30") {
  const root = command(id, "区域");
  return {
    ...root,
    data: {
      ...root.data,
      options: [
        {
          type: 2,
          name: "区域",
          options: [
            {
              type: 1,
              name,
              ...(name === "列表" ? {} : { options: [{ name: "id", type: 3, value }] }),
            },
          ],
        },
      ],
    },
  };
}

function manageFixture() {
  const f = fixture();
  const history: string[] = [];
  let developer = player;
  const rules = {
    guildId: guild,
    forumIds: [] as string[],
    allowedIds: [] as string[],
    excludedIds: [] as string[],
  };
  f.reads.set("/guilds/20", { id: guild, name: "试桌会馆" });
  f.reads.set("/channels/30", { ...base.channel, guild_id: guild, name: "象棋帖" });
  f.reads.set("/channels/31", { type: 15, id: "31", guild_id: guild, name: "游戏论坛" });
  f.ports.authorize = (input) => {
    if (input.op === "admin") return input.actorId === developer;
    return (
      areaAllowed(rules, [input.channelId, ...input.proof.ancestorIds]) &&
      (input.op !== "publish" || input.actorId === developer)
    );
  };
  const summary = vi.fn(async () => ({ status: "ok", waiting: 2, playing: 1 }));
  f.ports.manageArea = areaInteractions(
    {
      read: async () => rules,
      async manage(input, action, id, target, parent) {
        const area = describeArea(guild, id, target, parent);
        history.push(
          [input.actorId, input.guildId, input.channelId, input.parentId, action, id].join("/"),
        );
        if (action !== "read") {
          rules.allowedIds = rules.allowedIds.filter((v) => v !== id);
          rules.excludedIds = rules.excludedIds.filter((v) => v !== id);
          rules.forumIds = rules.forumIds.filter((v) => v !== id);
          if (action === "forum") rules.forumIds.push(id);
          if (action === "allow") rules.allowedIds.push(id);
          if (action === "exclude") rules.excludedIds.push(id);
        }
        return areaStatus(rules, area, action, action !== "read");
      },
    },
    summary,
  );
  function control(id: string, label: string) {
    const message = f.replies().at(-1)?.body;
    if (!record(message) || !Array.isArray(message.components)) throw Error("没有管理面板");
    const button = message.components[0].components.find(
      (item: { label: string }) => item.label === label,
    );
    if (!button || button.disabled) throw Error("缺少可用按钮");
    return click(id, { component_type: 2, custom_id: button.custom_id }, message.components);
  }
  return {
    ...f,
    history,
    control,
    summary,
    rules,
    disable: () => {
      developer = "99";
    },
    exclude: () => {
      rules.allowedIds = [];
    },
  };
}

it("未授权的管理位置可按 ID 管理本服，私密分页复核身份，排除和移除遵循上级", async () => {
  const f = manageFixture();
  const route = f.router();
  const last = () => JSON.stringify(f.replies().at(-1)?.body);
  await route(command("601"));
  expect(f.requests).toHaveLength(0);
  await route(command("602", "面板"));
  expect(last()).toContain("试桌会馆");
  expect(last()).toContain("**3** 间");
  expect(last()).not.toMatch(/允许当前|排除当前|移除本级记录/);
  await route(f.control("603", "区域列表"));
  expect(last()).toContain("尚未设置");
  const elsewhere = { channel_id: "88", channel: { id: "88", type: 0 } };
  const allow = { ...region("604", "全论坛开启", "31"), ...elsewhere };
  await Promise.all([route(allow), route(allow)]);
  expect(last()).toContain("下属帖子继承授权");
  expect(last()).toContain("未排除的帖子");
  await route(command("605"));
  expect(f.publicCalls()).toHaveLength(1);
  await route({ ...region("606", "排除"), ...elsewhere });
  await route(command("607", "我的房间", false));
  await f.router()(command("608"));
  expect(f.requests.map((r) => r.op)).toEqual(["publish"]);
  expect(f.publicCalls()).toHaveLength(1);
  await route({ ...region("609", "移除"), ...elsewhere });
  expect(last()).toContain("单独排除");
  expect(last()).toContain("<#31>");
  await route({ ...region("610", "查询"), ...elsewhere });
  expect(last()).toContain("论坛帖子");
  expect(f.history).toEqual([
    "51/20/88//forum/31",
    "51/20/88//exclude/30",
    "51/20/88//remove/30",
    "51/20/88//read/30",
  ]);
  expect(f.calls.filter((c) => record(c.body) && c.body.type === 6).map((c) => c.path)).toEqual([
    "/interactions/603/case-603/callback",
  ]);
  expect(f.replies().at(-1)?.body).toMatchObject({ allowed_mentions: { parse: [] } });
  expect(f.summary).toHaveBeenCalledTimes(1);
});

it("区域命令只接受字符串 ID，异服、不完整父级或无权时不写入，列表不解析其他页", async () => {
  const f = manageFixture();
  const route = f.router();
  const large = "1234567890123456789";
  f.reads.set(`/channels/${large}`, { type: 0, id: large, guild_id: guild, name: "中华棋馆" });
  await route({ ...region("650", "授权", large), channel: { id: room, type: 2 } });
  expect(f.history).toEqual([`51/20/30//allow/${large}`]);
  f.reads.set("/channels/71", {
    id: "71",
    guild_id: "99",
    type: 11,
    parent_id: "98",
    name: "异服",
  });
  f.reads.set("/channels/72", {
    id: "72",
    guild_id: guild,
    type: 11,
    parent_id: "97",
    name: "无上级",
  });
  await route(region("651", "授权", "71"));
  await route(region("652", "授权", "72"));
  expect(f.lookups()).not.toContain("/channels/98");
  const count = f.lookups().length;
  await route(region("653", "授权", Number(large)));
  await route(region("654", "授权", "abc"));
  expect(f.lookups()).toHaveLength(count);
  f.rules.allowedIds.push("30", "31", "33", "34", "35", "36");
  await route(region("655", "列表"));
  expect(f.lookups()).not.toContain("/channels/36");
  expect(f.lookups().filter((x) => x === "/channels/31")).toHaveLength(1);
  await route(f.control("656", "下一页"));
  expect(f.lookups()).toContain("/channels/36");
  f.disable();
  const lookups = f.lookups().length;
  await route(region("657", "移除", large));
  expect(f.lookups()).toHaveLength(lookups);
  expect(f.history).toHaveLength(1);
});

it("管理按钮拒绝他人、公开转贴、跨区域及开发者资格失效，默认管理员位无效", async () => {
  const f = manageFixture();
  const route = f.router();
  await route(command("610", "面板"));
  const allow = f.control("611", "区域列表");
  await route({ ...allow, member: { user: { id: "77" }, roles: ["60"], permissions: "8" } });
  await route({ ...allow, id: "612", message: { ...allow.message, flags: 0 } });
  await route({ ...allow, id: "613", channel_id: "33", channel: { ...base.channel, id: "33" } });
  expect(f.calls.some((c) => record(c.body) && c.body.type === 6)).toBe(false);
  f.disable();
  await route({ ...allow, id: "614" });
  await route({ ...command("615", "面板"), member: { ...base.member, permissions: "8" } });
  expect(f.history).toEqual([]);
  expect(f.summary).toHaveBeenCalledTimes(1);
  expect(f.requests).toHaveLength(0);
  expect(f.publicCalls()).toHaveLength(0);
});

it("管理存储未接和写入异常均关闭入口，不向游戏服务透传，聚合中被排除则不发面板", async () => {
  const f = manageFixture();
  const route = f.router();
  await route(command("620", "面板"));
  await route(region("621", "授权"));
  f.ports.game.request = async () => {
    f.exclude();
    return {};
  };
  await route(command("622"));
  expect(f.publicCalls()).toHaveLength(0);
  const h = fixture();
  await h.router()(command("623", "面板"));
  expect(h.requests).toHaveLength(0);
  h.ports.manageArea = () => {
    throw Error("内部路径");
  };
  await h.router()(command("624", "面板"));
  expect(JSON.stringify(h.replies())).not.toContain("内部路径");
  expect(h.requests).toHaveLength(0);
  expect(h.publicCalls()).toHaveLength(0);
});

function targetFixture() {
  const f = fixture();
  const seen: string[] = [];
  let target = "52";
  let active = true;
  f.ports.cards = {
    reference: () => "sample_ref",
    async request(input) {
      seen.push(`${input.actorId}/${input.channelId}/${input.inviteRef}/${input.op}`);
      if (!active) return { kind: "unavailable" };
      if (input.op === "sendInvite")
        return {
          kind: "send",
          targetId: target,
          summary: "中国象棋 · 免费私人房",
          expiresAt: 2_000_000_000,
        };
      if (input.op === "decline") return { kind: "declined" };
      return { kind: "join", result: { link: destination } };
    },
  };
  const route = f.router();
  async function select() {
    await route(click("701", controls.invite, invite));
    expect(f.publicCalls()).toHaveLength(0);
    const result = f.replies().at(-1)?.body;
    if (!record(result) || !Array.isArray(result.components)) throw Error("缺少选择");
    const button = result.components.at(-1).components[0];
    expect(button.label).toContain("公开邀请");
    return click("702", { component_type: 2, custom_id: button.custom_id }, result.components);
  }
  function answer(id: string, accept: boolean, actor = "52") {
    const posted = f.publicCalls().at(-1)?.body;
    if (!record(posted) || !Array.isArray(posted.components)) throw Error("缺少卡片");
    const custom_id = posted.components[0].components[accept ? 0 : 1].custom_id;
    const e = click(id, { component_type: 2, custom_id }, posted.components, false);
    return {
      ...e,
      member: { ...e.member, user: { id: actor } },
      message: { ...e.message, id: "90", content: posted.content },
    };
  }
  return {
    ...f,
    route,
    select,
    answer,
    seen,
    expire: () => {
      active = false;
    },
    mistarget: () => {
      target = "71";
    },
  };
}

it("定向卡只在房主显式点击后发至原帖，提及仅限原目标，目标点接受后仅私密取链", async () => {
  const f = targetFixture();
  const confirm = await f.select();
  await Promise.all([f.route(confirm), f.route(confirm)]);
  expect(f.publicCalls()).toHaveLength(1);
  expect(f.publicCalls()[0]).toMatchObject({
    path: "/channels/30/messages",
    method: "POST",
    body: {
      content: "<@52>",
      embeds: [
        { description: "邀请时房主  <@51>\n中国象棋 · 免费私人房\n⏳  <t:2000000000:R> 到期" },
      ],
      allowed_mentions: { parse: [], users: ["52"] },
      nonce: "702",
      enforce_nonce: true,
    },
  });
  expect(JSON.stringify(f.publicCalls())).not.toMatch(/https|locator/);
  await f.route(f.answer("703", true, "77"));
  await f.route(f.answer("704", false, "77"));
  expect(f.seen).toEqual(["51/30/sample_ref/sendInvite"]);
  await f.route(f.answer("705", true));
  expect(f.seen.at(-1)).toBe("52/30/sample_ref/join");
  expect(JSON.stringify(f.replies().at(-1)?.body)).toContain(destination);
  expect(f.publicCalls()).toHaveLength(1);
});

it("原席链接在交付前已进入维护，个人回复不再提供旧入口", async () => {
  const f = fixture();
  let revision: string | null = "normal";
  f.ports.entryRevision = () => revision;
  f.ports.game.request = async () => {
    revision = "resumed";
    return { link: destination };
  };
  await f.router()(command("810", "我的房间", false));
  const reply = JSON.stringify(f.replies().at(-1));
  expect(reply).not.toContain(destination);
  expect(reply).toContain("失效");
});

it.each(["维护", "到期"] as const)("定向公开确认在复核期间%s，不提及目标成员", async (reason) => {
  const f = targetFixture();
  let revision: string | null = "normal";
  f.ports.entryRevision = () => revision;
  const confirm = await f.select();
  const cards = f.ports.cards;
  if (!cards) throw Error("本例需要定向卡片");
  const request = cards.request;
  cards.request = async (...args) => {
    const result = await request(...args);
    if (result.kind !== "send") throw Error("本例应先取得发送许可");
    if (reason === "维护") revision = null;
    return reason === "到期" ? { ...result, expiresAt: 1 } : result;
  };
  await f.route(confirm);
  expect(f.seen).toHaveLength(1);
  expect(f.publicCalls()).toHaveLength(0);
  expect(JSON.stringify(f.replies().at(-1))).toContain("失效");
});

it("定向卡拒绝只回本人，服务端已失效时不得退回普通加入，未装配也不退回", async () => {
  const f = targetFixture();
  await f.route(await f.select());
  await f.route(f.answer("710", false));
  expect(f.seen.at(-1)).toBe("52/30/sample_ref/decline");
  expect(f.replies().at(-1)?.body).toMatchObject({ embeds: [{ description: "已拒绝本次邀请。" }] });
  f.expire();
  await f.route(f.answer("711", true));
  expect(f.replies().at(-1)?.body).toMatchObject({
    embeds: [{ description: expect.stringContaining("失效") }],
  });
  delete f.ports.cards;
  await f.router()(f.answer("712", true));
  expect(f.requests.map((r) => r.op)).toEqual(["invite"]);
  expect(JSON.stringify(f.replies())).not.toContain(destination);
  expect(f.publicCalls()).toHaveLength(1);
});

it("定向卡目标不符、冒用确认、区域已变或发送状态未知均不补发", async () => {
  const f = targetFixture();
  const confirm = await f.select();
  await f.route({ ...confirm, member: { ...base.member, user: { id: "59" } } });
  await f.route({ ...confirm, id: "721", message: { ...confirm.message, flags: 0 } });
  await f.route({ ...confirm, id: "722", channel: { ...base.channel, parent_id: "32" } });
  expect(f.seen).toHaveLength(0);
  f.mistarget();
  await f.route({ ...confirm, id: "723" });
  expect(f.seen).toHaveLength(1);
  expect(f.publicCalls()).toHaveLength(0);
  const g = targetFixture();
  g.channel(0);
  const send = await g.select();
  await g.route(send);
  await g.route(send);
  expect(g.publicCalls()).toHaveLength(1);
  expect(g.replies().at(-1)?.body).toMatchObject({
    embeds: [{ description: expect.stringContaining("不会自动重发") }],
  });
});

it("频道证明只认当前本人可见位，不借用应用权限、角色、客户端路径或管理员位", async () => {
  const f = fixture();
  f.ports.authorize = () => true;
  for (const [i, permissions] of [
    undefined,
    1024,
    "-1",
    "8",
    "0",
    "1024.0",
    "0x400",
    "1024 ",
  ].entries()) {
    await f.router()({
      ...command(String(800 + i), "加入", false),
      member: { ...base.member, permissions },
      app_permissions: "1024",
      proof: { canView: true },
      channel: { ...base.channel, permissions: "1024" },
    });
  }
  expect(f.requests).toEqual([]);
  expect(f.lookups()).toEqual([]);
});

it("频道证明缺少父级时补查实际帖子，管理、邀请和加入传递相同位置，忽略自报父级", async () => {
  const f = fixture();
  const authorize = vi.fn(() => true);
  f.ports.authorize = authorize;
  const manage = vi.fn(() => ({ embeds: [{ title: "管理总览" }] }));
  f.ports.manageArea = manage;
  f.reads.set("/channels/30", { ...base.channel, guild_id: guild });
  const missing = { id: room, type: 11 };
  const route = f.router();
  await route({ ...command("820", "面板"), channel: missing, parentId: "88" });
  const proof = {
    actorId: player,
    guildId: guild,
    channelId: room,
    canView: true,
    ancestorIds: ["31"],
  };
  expect(manage).toHaveBeenCalledWith(
    expect.objectContaining({ proof, parentId: "31", query: { view: "overview" } }),
    expect.any(AbortSignal),
    expect.any(Function),
  );
  await route({ ...click("821", controls.invite, invite), parentId: "99" });
  expect(authorize).toHaveBeenCalledWith(
    expect.objectContaining({ op: "join", actorId: "52", proof: { ...proof, actorId: "52" } }),
  );
  await route({ ...command("822", "加入", false), member: { ...base.member, user: { id: "52" } } });
  expect(f.requests.map((r) => [r.actorId, r.channelId, r.parentId])).toEqual([
    ["51", "30", "31"],
    ["52", "30", "31"],
  ]);
  expect(f.requests.every((r) => !("proof" in r) && !("roleIds" in r))).toBe(true);
  expect(f.lookups()).toEqual(["/channels/30", "/channels/30/permissions/member/52"]);
});

it("频道证明类别频道不进入祖先，其他非游戏类型不进入业务", async () => {
  const f = fixture();
  const authorize = vi.fn(() => true);
  f.ports.authorize = authorize;
  f.ports.manageArea = () => ({ embeds: [{ title: "总览" }] });
  for (const type of [0, 15, 4, 5, 10, 16, 2]) {
    const management = type === 15;
    await f.router()({
      ...command(String(830 + type), management ? "面板" : "我的房间", management),
      channel: { id: room, type, parent_id: "88" },
    });
  }
  expect(authorize).toHaveBeenCalledTimes(2);
  expect(authorize).toHaveBeenCalledWith(
    expect.objectContaining({
      channelType: 15,
      proof: expect.objectContaining({ ancestorIds: [] }),
    }),
  );
  expect(f.requests).toHaveLength(1);
  expect(f.requests[0]).not.toHaveProperty("parentId");
  expect(f.lookups()).toEqual([]);
});

it("频道证明父级回执错服、错位、类型错、缺失或自指均拒绝，不按空父级绕行", async () => {
  const f = fixture();
  f.ports.authorize = () => true;
  const good = { ...base.channel, guild_id: guild };
  for (const [i, patch] of [
    { guild_id: "99" },
    { id: "89" },
    { type: 0 },
    { parent_id: null },
    { parent_id: room },
  ].entries()) {
    f.reads.set("/channels/30", { ...good, ...patch });
    await f.router()({
      ...command(String(860 + i), "加入", false),
      channel: { id: room, type: 11 },
    });
  }
  expect(f.requests).toEqual([]);
  expect(f.lookups()).toHaveLength(5);
});

it("频道证明目标角色和 resolved 权限不替代频道核验，缺失或否决不得登记邀请", async () => {
  const f = fixture();
  const action = {
    ...controls.invite,
    resolved: {
      ...controls.invite.resolved,
      members: { "52": { roles: ["60"], permissions: "1024" } },
    },
  };
  for (const [i, data] of [
    { permissions: "0" },
    { permissions: 1024 },
    null,
    undefined,
  ].entries()) {
    const path = "/channels/30/permissions/member/52";
    if (data) f.reads.set(path, data);
    else f.reads.delete(path);
    await f.router()(click(String(870 + i), action, invite));
  }
  expect(f.requests).toHaveLength(0);
  expect(f.publicCalls()).toHaveLength(0);
  expect(f.lookups()).toHaveLength(4);
});

it("频道证明私有线程同时核对可见位和所选成员，成员缺失或错人错线程不登记", async () => {
  const f = fixture();
  f.ports.authorize = () => true;
  const path = "/channels/30/thread-members/52";
  for (const [i, entry] of [
    null,
    { id: room, user_id: "99" },
    { id: "99", user_id: "52" },
    { id: room, user_id: "52" },
  ].entries()) {
    if (entry) f.reads.set(path, entry);
    await f.router()({
      ...click(String(880 + i), controls.invite, invite),
      channel: { ...base.channel, type: 12 },
    });
  }
  expect(f.requests.map((r) => r.interactionId)).toEqual(["883"]);
  expect(f.lookups()).toEqual(Array(4).fill(["/channels/30/permissions/member/52", path]).flat());
  expect(f.publicCalls()).toHaveLength(0);
});

it("频道证明确认公开前目标已失去查看权限则不发送，不泄露邀请", async () => {
  const f = targetFixture();
  const send = await f.select();
  f.reads.set("/channels/30/permissions/member/52", { permissions: "0" });
  await f.route(send);
  expect(f.publicCalls()).toHaveLength(0);
  expect(f.seen).toEqual([]);
  expect(JSON.stringify(f.replies().at(-1))).not.toMatch(/sample_ref|locator|https/);
});

it("私有线程的管理可见位只证明可见，仍需同服玩家资格，不能单凭管理位放行", async () => {
  const f = fixture();
  f.ports.authorize = (entry) => entry.roleIds.includes("60") && entry.proof.canView;
  const send = (id: string, roles: string[]) =>
    f.router()({
      ...click(
        id,
        {
          ...controls.invite,
          resolved: { ...controls.invite.resolved, members: { "52": { roles } } },
        },
        invite,
      ),
      channel: { ...base.channel, type: 12 },
    });
  const permissions = "/channels/30/permissions/member/52";
  f.reads.set(permissions, { permissions: String(1n << 34n) });
  await send("910", ["60"]);
  f.reads.set(permissions, { permissions: String((1n << 34n) | (1n << 10n)) });
  await send("911", []);
  await send("912", ["60"]);
  expect(f.requests.map((r) => r.interactionId)).toEqual(["912"]);
  expect(f.lookups()).toEqual([permissions, permissions, permissions]);
});

it("卡片发起和目标点击都携带真实父级，不把访问依据或成员组透传给游戏服务", async () => {
  const f = targetFixture();
  if (!f.ports.cards) throw Error();
  const request = vi.spyOn(f.ports.cards, "request");
  const confirm = await f.select();
  await f.route({ ...confirm, parentId: "987" });
  const accept = f.answer("922", true);
  await f.route({
    ...accept,
    member: { ...accept.member, permissions: "0" },
    app_permissions: "1024",
  });
  expect(request).toHaveBeenCalledTimes(1);
  await f.route({ ...f.answer("923", true), parentId: "987" });
  expect(request.mock.calls.map(([entry]) => entry)).toEqual([
    {
      op: "sendInvite",
      guildId: guild,
      channelId: room,
      parentId: "31",
      actorId: player,
      interactionId: "702",
      inviteRef: "sample_ref",
      messageId: "91",
    },
    {
      op: "join",
      guildId: guild,
      channelId: room,
      parentId: "31",
      actorId: "52",
      interactionId: "923",
      inviteRef: "sample_ref",
      messageId: "90",
    },
  ]);
  expect(f.lookups()).toEqual([
    "/channels/30/permissions/member/52",
    "/channels/30/permissions/member/52",
  ]);
});

function gate() {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { release, pending };
}

it("停机等超时回复后的区域写入真正收尽，只回报一次停止", async () => {
  const write = gate();
  const entered = gate();
  const { ws, bot, reports, replies } = await connected((ports) => {
    ports.manageArea = async (req) => {
      if (req.query.view === "target") {
        entered.release();
        await write.pending;
      }
      return { embeds: [{ title: "总览" }] };
    };
  });
  ws.frame(0, ready, "READY", 1);
  ws.frame(0, command("950", "面板"), "INTERACTION_CREATE", 2);
  await vi.advanceTimersByTimeAsync(0);
  const timeout = new AbortController();
  const timer = AbortSignal.timeout;
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) =>
    ms === 10000 ? timeout.signal : timer(ms),
  );
  ws.frame(0, region("951", "授权"), "INTERACTION_CREATE", 3);
  await entered.pending;
  timeout.abort();
  await vi.advanceTimersByTimeAsync(0);
  expect(replies()).toHaveLength(2);
  const stopped = Promise.all([bot.stop(), bot.stop()]);
  await vi.advanceTimersByTimeAsync(5);
  expect(reports).not.toContain("stopped");
  expect(bot.status().state).not.toBe("stopped");
  write.release();
  await stopped;
  expect(reports).toEqual(["connecting", "ready", "stopped"]);
  expect(vi.getTimerCount()).toBe(0);
});

it("停机收到面板发送回执后等绑定文件同步及关闭，不能在写入前退出", async () => {
  const delivery = gate();
  const entered = gate();
  const { ws, bot, reports } = await connected(() => {
    const respond = Response.json;
    vi.spyOn(Response, "json").mockImplementation((data, init) => {
      const r = respond(data, init);
      if (record(data) && data.channel_id === room) {
        const json = r.json.bind(r);
        r.json = async () => {
          entered.release();
          await delivery.pending;
          return json();
        };
      }
      return r;
    });
  });
  ws.frame(0, ready, "READY", 1);
  ws.frame(0, command("952"), "INTERACTION_CREATE", 2);
  await entered.pending;
  const stopped = bot.stop();
  await vi.advanceTimersByTimeAsync(1);
  expect(reports).not.toContain("stopped");
  delivery.release();
  await stopped;
  expect(await readFile(join(directory, "10-20-30.panel"), "utf8")).toBe("90\n");
  expect(reports.at(-1)).toBe("stopped");
});

it("停机等重连前后全部连接实际关闭，旧连接关闭回执不触发再次重连", async () => {
  const { ws, bot, reports } = await connected();
  ws.frame(0, ready, "READY", 1);
  vi.spyOn(ws, "close").mockImplementation(() => {
    ws.readyState = 2;
  });
  ws.frame(7);
  await vi.advanceTimersByTimeAsync(2000);
  const next = Socket.latest();
  expect(next).not.toBe(ws);
  const stopped = bot.stop();
  await vi.advanceTimersByTimeAsync(1);
  expect(next.readyState).toBe(3);
  expect(reports).not.toContain("stopped");
  ws.readyState = 3;
  ws.onclose?.({ code: 4000 });
  await stopped;
  expect(reports.at(-1)).toBe("stopped");
  expect(vi.getTimerCount()).toBe(0);
});

it("停机若关闭未确认必须失败，晚到回执与重复停机不改报正常", async () => {
  const { ws, bot, reports } = await connected();
  ws.frame(0, ready, "READY", 1);
  vi.spyOn(ws, "close").mockImplementation(() => {
    ws.readyState = 2;
  });
  const failure = bot.stop().then(
    () => false,
    () => true,
  );
  await vi.advanceTimersByTimeAsync(15000);
  expect(await failure).toBe(true);
  ws.readyState = 3;
  ws.onclose?.({ code: 1000 });
  await expect(bot.stop()).rejects.toThrow();
  expect(reports).not.toContain("stopped");
  expect(bot.status().state).toBe("blocked");
});

it("公开确认期间撤组仍能看频道也不提及，选人和普通交互不查成员", async () => {
  const f = targetFixture();
  const path = "/guilds/20/members/52";
  const send = await f.select();
  await f.route(command("955", "我的房间", false));
  expect(f.calls.filter((c) => c.path.startsWith("/guilds/"))).toEqual([]);
  f.reads.set(path, { user: { id: "52" }, roles: ["62"] });
  await Promise.all([f.route(send), f.route(send)]);
  expect(f.publicCalls()).toHaveLength(0);
  expect(f.seen).toEqual([]);
  expect(f.calls.filter((c) => c.path.startsWith("/guilds/"))).toEqual([
    { path, method: "GET", auth: true, body: undefined },
  ]);
  expect(JSON.stringify(f.replies().at(-1)?.body)).not.toMatch(/sample_ref|<@|角色|权限组/);
});

it("公开确认的目标查询不可用、错人、机器人或角色数据异常一律不发送", async () => {
  const path = "/guilds/20/members/52";
  for (const member of [
    undefined,
    { user: { id: "88" }, roles: ["60"] },
    { user: { id: "52", bot: true }, roles: ["60"] },
    { user: { id: "52" }, roles: [60] },
  ]) {
    const f = targetFixture();
    const send = await f.select();
    if (member) f.reads.set(path, member);
    else f.reads.delete(path);
    await f.route(send);
    expect(f.publicCalls()).toEqual([]);
    expect(f.seen).toEqual([]);
  }
});

it("停机时连接已关闭但实际操作未结束，超时后仍拒绝正常停止", async () => {
  const write = gate();
  const entered = gate();
  const { ws, bot, reports } = await connected((ports) => {
    ports.manageArea = async () => {
      entered.release();
      await write.pending;
      return { embeds: [{ title: "总览" }] };
    };
  });
  ws.frame(0, ready, "READY", 1);
  ws.frame(0, command("956", "面板"), "INTERACTION_CREATE", 2);
  await entered.pending;
  const failed = expect(bot.stop()).rejects.toThrow("无法确认");
  await vi.advanceTimersByTimeAsync(15000);
  await failed;
  expect(ws.readyState).toBe(3);
  write.release();
  await vi.advanceTimersByTimeAsync(0);
  expect(reports).toEqual(["connecting", "ready", "blocked"]);
});

it("新增的成员读取仅允许单人 GET，不开放列表和写入", async () => {
  const send = vi.fn<typeof fetch>();
  const rest = discordRest("synthetic", send, new AbortController().signal);
  await expect(rest("GET", "/guilds/20/members")).rejects.toThrow();
  await expect(rest("GET", "/guilds/20/members/52?extra")).rejects.toThrow();
  await expect(rest("PATCH", "/guilds/20/members/52", {})).rejects.toThrow();
  await expect(rest("POST", "/guilds/20/members/52")).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
});

// 仅供传输测试的一像素 PNG，不引用正式素材。
const pixel = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

it("常驻横幅首次发布和原位刷新只保留一个固定 PNG，个人菜单和邀请仍用 JSON", async () => {
  const f = fixture();
  f.ports.banner = pixel;
  const text = { title: "游戏大厅", description: "中国象棋", color: 0x123456 };
  const render = f.ports.render;
  f.ports.render = (intent, result) =>
    intent.op === "publish"
      ? {
          embeds: [text],
          components: games,
          allowed_mentions: { parse: ["everyone"] },
        }
      : render(intent, result);
  const requests: Request[] = [];
  const capture: typeof fetch = async (url, init) => {
    requests.push(new Request(url, init));
    return f.send(url, init);
  };
  await f.router(capture)(command("960"));
  const again = f.router(capture);
  await again(command("961"));
  await again(command("962", "面板", false));
  await again(command("963", "邀请", false));
  const messages = requests.filter((req) => req.url.includes("/channels/"));
  expect(messages.map((req) => [req.method, new URL(req.url).pathname])).toEqual([
    ["POST", "/api/v10/channels/30/messages"],
    ["PATCH", "/api/v10/channels/30/messages/90"],
  ]);
  for (const req of messages) {
    expect(req.headers.get("content-type")).toMatch(/^multipart\/form-data; boundary=/);
    const form = await req.formData();
    expect([...form.keys()].sort()).toEqual(["files[0]", "payload_json"]);
    const part = form.get("files[0]");
    if (!part || typeof part === "string") throw Error("缺少横幅附件。");
    expect(part.name).toBe("panel-banner.png");
    expect(part.type).toBe("image/png");
    expect(Buffer.from(await part.arrayBuffer())).toEqual(pixel);
    expect(JSON.parse(String(form.get("payload_json")))).toEqual({
      ...(req.method === "POST" ? { nonce: "960", enforce_nonce: true } : {}),
      embeds: [{ color: text.color, image: { url: "attachment://panel-banner.png" } }, text],
      components: games,
      allowed_mentions: { parse: [] },
      attachments: [{ id: 0, filename: "panel-banner.png" }],
    });
  }
  const privateCalls = requests.filter((req) => !messages.includes(req));
  expect(privateCalls).toHaveLength(8);
  for (const req of privateCalls) {
    expect(req.headers.get("content-type")).toBe("application/json");
    expect(await req.text()).not.toMatch(/attachment|panel-banner|everyone/);
  }
});

it("常驻横幅无注入保持原文，渲染器自行指定的附件和外链都拒绝", async () => {
  const f = fixture();
  await f.router()(command("970"));
  expect(f.publicCalls()[0]?.body).toEqual({
    content: "游戏大厅",
    components: games,
    allowed_mentions: { parse: [] },
    nonce: "970",
    enforce_nonce: true,
  });
  f.ports.banner = pixel;
  for (const url of ["attachment://panel-banner.png", "https://example.invalid/untrusted.png"]) {
    f.ports.render = () => ({ embeds: [{ image: { url } }] });
    await f.router()(command("971"));
  }
  expect(f.publicCalls()).toHaveLength(1);
});

it("常驻横幅内容或大小不合格时不占用位置，修正后仍可正常首发", async () => {
  const f = fixture();
  for (const banner of [Buffer.from("not-png"), Buffer.concat([pixel], 5_000_000)]) {
    f.ports.banner = banner;
    await f.router()(command("980"));
  }
  expect(f.publicCalls()).toHaveLength(0);
  f.ports.banner = pixel;
  await f.router()(command("981"));
  expect(f.publicCalls().map((c) => c.method)).toEqual(["POST"]);
});

it("常驻横幅不进入公开定向邀请，交互回调与私密回复拒绝附件", async () => {
  const f = targetFixture();
  f.ports.banner = pixel;
  const confirm = await f.select();
  await f.router()(confirm);
  expect(f.publicCalls()).toHaveLength(1);
  expect(f.publicCalls()[0]?.body).toMatchObject({
    content: "<@52>",
    allowed_mentions: { parse: [], users: ["52"] },
  });
  expect(JSON.stringify(f.publicCalls())).not.toMatch(/panel-banner|attachment/);
  const send = vi.fn<typeof fetch>();
  const rest = discordRest("synthetic", send, new AbortController().signal);
  await expect(rest("POST", "/interactions/42/sample/callback", new FormData())).rejects.toThrow();
  await expect(
    rest("PATCH", "/webhooks/10/sample/messages/@original", new FormData()),
  ).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
});

it("两张常驻面板中旧帖已删除时只刷新仍在的原帖，保留两份绑定", async () => {
  const signal = new AbortController().signal;
  const request = vi.fn(async () => ({ status: "ok", online: 0, waiting: 0, playing: 0 }) as const);
  const ports = {
    ...fixture().ports,
    ...createFriendCards(["x1"], "https://game.example.com"),
    banner: pixel,
    game: { request },
  };
  const changed: string[] = [];
  const first = join(directory, "10-20-30.panel");
  const second = join(directory, "10-20-32.panel");
  await writeFile(first, "90\n");
  await writeFile(second, "92\n");
  let failure = 404;
  let code = 10008;
  let missing = "/channels/30/messages/90";
  let deleteOnEdit = false;
  const rest = discordRest(
    "fixture",
    async (input, init) => {
      const path = new URL(String(input)).pathname.replace("/api/v10", "");
      const id = path.split("/")[2];
      if (init?.method !== "GET") changed.push(`${init?.method} ${path}`);
      if (path === missing && (!deleteOnEdit || init?.method === "PATCH"))
        return Response.json({ code }, { status: failure });
      if (path === "/channels/32/messages/92" || path === "/channels/30/messages/90")
        return Response.json({
          id: id === "30" ? "90" : "92",
          channel_id: id,
          author: { id: app },
          components: row({ type: 3, custom_id: "og:1:game" }),
        });
      if (path === "/channels/30")
        return Response.json({ id, guild_id: guild, type: 11, parent_id: "31", name: "桌" });
      if (path === "/channels/31")
        return Response.json({ id, guild_id: guild, type: 15, name: "论坛" });
      if (path === "/channels/32")
        return Response.json({ id, guild_id: guild, type: 0, name: "棋室" });
      throw Error("不应请求其他路径");
    },
    signal,
  );
  const refresh = () => refreshPublished(ports, () => true, rest, signal);
  expect(await refresh()).toBe(1);
  expect(changed).toEqual(["PATCH /channels/32/messages/92"]);
  expect(request).toHaveBeenCalledTimes(1);
  expect(await readFile(first, "utf8")).toBe("90\n");
  expect(await readFile(second, "utf8")).toBe("92\n");
  failure = 403;
  await expect(refresh()).rejects.toThrow("已拒绝");
  failure = 404;
  code = 10003;
  await expect(refresh()).rejects.toThrow("已拒绝");
  code = 10008;
  for (missing of ["/channels/30", "/channels/31"]) {
    await expect(refresh()).rejects.toThrow("已拒绝");
  }
  expect(changed.every((c) => c === "PATCH /channels/32/messages/92")).toBe(true);
  changed.length = 0;
  missing = "/channels/30/messages/90";
  deleteOnEdit = true;
  expect(await refresh()).toBe(1);
  expect(changed.sort()).toEqual([
    "PATCH /channels/30/messages/90",
    "PATCH /channels/32/messages/92",
  ]);
  expect(await readFile(first, "utf8")).toBe("90\n");
  failure = 403;
  await expect(refresh()).rejects.toThrow("已拒绝");
});

it("旧文字子区面板刷新时使用已经查到的父级恢复继承，不给论坛隐式开放", async () => {
  const signal = new AbortController().signal;
  let inherited = false;
  const classifyText = vi.fn(async () => {
    inherited = true;
    return { guildId: guild, allowedIds: [], excludedIds: [], textIds: ["31"] };
  });
  const ports = {
    ...fixture().ports,
    ...createFriendCards(["x1"], "https://game.example.com"),
    banner: pixel,
    game: {
      request: async () => {
        throw Error("无效消息不读房间");
      },
    },
    classifyText,
  };
  await writeFile(join(directory, "10-20-30.panel"), "90\n");
  const parent = { id: "31", guild_id: guild, type: 15, name: "父级" };
  const rest = vi.fn(async (method: string, path: string) => {
    expect(method).toBe("GET");
    if (path === "/channels/30") return { ...base.channel, guild_id: guild, name: "子区" };
    if (path === "/channels/31") return parent;
    if (path === "/channels/30/messages/90") return { author: { id: "99" } };
    throw Error("未预期请求");
  });
  const run = () => refreshPublished(ports, () => inherited, rest, signal);
  expect(await run()).toBe(0);
  expect(classifyText).not.toHaveBeenCalled();
  parent.type = 0;
  expect(await run()).toBe(0);
  expect(classifyText).toHaveBeenCalledWith(parent, "31");
  expect(rest).toHaveBeenCalledTimes(5);
  expect(rest).toHaveBeenLastCalledWith("GET", "/channels/30/messages/90");
});
it("部署只给同服同应用的原常驻消息换横幅，未授权、他人和失效绑定不补发", async () => {
  const state = { status: "ok", online: 3, waiting: 1, playing: 1 } as const;
  const request = vi.fn(async () => state);
  const ports = {
    ...fixture().ports,
    ...createFriendCards(["x1"], "https://game.example.com"),
    banner: pixel,
    game: { request },
  };
  const signal = new AbortController().signal;
  const changed: string[] = [];
  const refresh = () =>
    refreshPublished(
      ports,
      (id, parent) => id !== "35" && parent === "31",
      async (method, path, body) => {
        const id = path.split("/")[2];
        if (method === "GET") {
          if (path === "/channels/31") return { id: "31", guild_id: guild, type: 15, name: "论坛" };
          if (!path.includes("messages"))
            return { ...base.channel, id, guild_id: id === "33" ? "50" : guild, name: "帖子" };
          return {
            id: "90",
            channel_id: id,
            author: { id: id === "34" ? "99" : app },
            components: row({ type: 3, custom_id: "og:1:game" }),
          };
        }
        expect(method).toBe("PATCH");
        expect(body).toBeInstanceOf(FormData);
        if (!(body instanceof FormData)) throw Error("缺少横幅");
        const message = String(body.get("payload_json"));
        expect(message).toContain("在线 3 人");
        expect(message).toContain("attachment://panel-banner.png");
        expect(message).not.toMatch(/https:|locator|nonce|<@/);
        changed.push(path);
        return { channel_id: id, id: "90", author: { id: app } };
      },
      signal,
    );
  for (const file of ["10-20-30", "10-20-33", "10-20-34", "10-20-35", "10-99-36", "11-20-37"]) {
    await writeFile(join(directory, `${file}.panel`), "90\n");
  }
  expect(await refresh()).toBe(1);
  expect(changed).toEqual(["/channels/30/messages/90"]);
  expect(request).toHaveBeenCalledWith(
    {
      op: "panel",
      guildId: guild,
      channelId: "30",
      parentId: "31",
      actorId: app,
      interactionId: "90",
    },
    signal,
  );
  request.mockImplementationOnce(async () => {
    await rm(join(directory, "10-20-30.panel"));
    return state;
  });
  await expect(refresh()).rejects.toThrow("核对");
  expect(changed).toHaveLength(1);
});

import type { WebLobbyState } from "@odysseia/core/web-lobby";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FreeRoom } from "../src/free-room.js";
import { useRoom } from "../src/live.js";

const io = vi.hoisted(() => vi.fn());
vi.mock(import.meta.resolve("socket.io-client"), () => ({ io }));
vi.mock("../src/gateway.js", async (original) => ({
  ...(await original<typeof import("../src/gateway.js")>()),
  csrf: async () => ({ headers: { "X-CSRF-Token": "sample" } }),
}));

const areas = [
  { id: "east", guild: "合成社区", name: "东区" },
  { id: "west", guild: "合成社区", name: "西区" },
];
const offers = ["d1", "x1", "m1", "m2", "fuse", "fog"].map((game) => ({
  game,
  mode: "free",
  preset: "standard",
  label: "标准",
}));
const sync = {
  ok: true,
  scope: "full",
  viaDiscord: true,
  offers,
  webLobby: true,
  roomSocial: true,
  room: null,
};
const counts = { online: 6, waiting: 3, playing: 2, available: 1, watching: 1 };
const state: WebLobbyState = {
  scope: "东区本人",
  receiptScope: "东区本次会话",
  now: 1000,
  games: [{ game: "x1", capacity: 2, ...counts }],
  counts,
  page: 1,
  pages: 1,
  rooms: [],
  spectating: [],
  seat: null,
  via: ["web"],
  canRecruit: false,
  inbox: [],
};
const waiting = {
  roomId: "桌一",
  gameId: null,
  phase: "waiting",
  mode: "free",
  game: "x1",
  timing: "标准",
  epoch: 1,
  version: 2,
  readyEpoch: 1,
  host: 0,
  self: 0,
  locator: null,
  members: [{ seat: 0, displayName: "玩家", online: true, ready: false, reconnectUntil: null }],
} as const satisfies FreeRoom;
const playing = {
  ...waiting,
  version: 3,
  phase: "playing",
  gameId: "首局",
  stateVersion: 4,
  frame: {
    epoch: 1,
    game: "x1",
    view: {
      gameId: "首局",
      busy: false,
      seconds: 20,
      seat: 0,
      viewerSeat: 0,
      red: 0,
      turn: "red",
      board: Array.from({ length: 90 }, () => null),
      line: [],
      check: false,
      result: null,
      clocks: { red: 20000, black: 20000 },
    },
  },
} as const satisfies FreeRoom;
const sample = {
  id: "一",
  senderKey: "临时键",
  seat: 0,
  nick: "测试玩家",
  owner: true,
  avatar: null,
  at: 1000,
  input: { type: "text", text: "你好" },
};
const history = {
  roomId: "桌一",
  gameId: null,
  phase: "waiting",
  messages: [sample],
  canText: true,
  canInteract: true,
  allowedPhrases: ["P01"],
  allowedEmojis: ["E01"],
  context: {
    game: "x1",
    phase: "waiting",
    mode: "friends",
    free: true,
    role: "player",
    quick: true,
  },
};
type Line = { name: string; payload: unknown; ack: (error: Error | null, reply?: unknown) => void };
function wire() {
  const lines: Line[] = [];
  const listeners = new Map<string, (data?: unknown) => void>();
  const client = {
    connected: true,
    on: (name: string, fn: (data?: unknown) => void) => listeners.set(name, fn),
    connect: () => listeners.get("connect")?.(),
    removeAllListeners() {
      listeners.clear();
      return client;
    },
    disconnect: vi.fn(),
    emit: (name: string, payload: unknown, ack: Line["ack"]) => lines.push({ name, payload, ack }),
    timeout: () => client,
  };
  io.mockReturnValueOnce(client);
  const sent = (name: string) => lines.filter((l) => l.name === name);
  async function reply(name: string, index: number, value?: unknown) {
    const line = sent(name)[index];
    if (!line) throw Error(`缺少 ${name} 第 ${index + 1} 次请求`);
    line.ack(value === undefined ? Error("回执未到") : null, value);
    await Promise.resolve();
    await Promise.resolve();
  }
  return {
    lines,
    sent,
    reply,
    push: (event: string, value?: unknown) => listeners.get(event)?.(value),
  };
}
const active: ReturnType<typeof useRoom>[] = [];
async function attach(catalog: "six" | "seven" = "six") {
  const live = useRoom(vi.fn(), false, catalog);
  active.push(live);
  const socket = wire();
  await live.start();
  expect(socket.lines[0]?.payload).toEqual({ type: "sync" });
  return { live, ...socket, command: socket.lines[0]?.name ?? "" };
}
beforeEach(() => {
  vi.stubGlobal("window", globalThis);
  vi.useFakeTimers();
});
afterEach(() => {
  for (const live of active.splice(0)) live.stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  io.mockReset();
});

it.each(["six", "seven"] as const)(
  "%s 目录对五人及八人身份桌的开放与连接类型一致",
  async (catalog) => {
    const w = await attach(catalog);
    const rest = ["fh5", "fh8"].map((game) => ({
      game,
      mode: "free",
      preset: "standard",
      label: "标准",
    }));
    await w.reply(w.command, 0, {
      ...sync,
      offers: catalog === "seven" ? [...offers, ...rest] : offers,
    });
    const client = w.live.lobby;
    expect(client.enabled.value).toBe(true);
    await w.reply("web:areas", 0, { areas, selected: "east" });
    const data = {
      ...state,
      games: [
        { game: "fh5", capacity: 5, ...counts },
        { game: "fh8", capacity: 8, ...counts },
      ],
    };
    await w.reply("web:lobby", 0, { ok: true, state: data });
    if (catalog === "six") expect(client.state.value).toBeNull();
    else expect(client.state.value?.games).toEqual(data.games);
  },
);

it("待更新的房间推送不打断搜索，同桌同步重新核实候选且不闪空，失权即撤下", async () => {
  const w = await attach();
  const client = w.live.lobby;
  await w.reply(w.command, 0, { ...sync, room: waiting });
  await w.reply("web:areas", 0, { areas, selected: "east" });
  const owner = { ...recruiting, slots: 1 };
  await w.reply("web:lobby", 0, { ok: true, state: owner });
  const query = "好友";
  const search = { type: "search", query } as const;
  const results = { query, players: [{ id: "同区", name: query }] };
  w.push("web:changed");
  const first = client.request(search);
  await vi.advanceTimersByTimeAsync(320);
  expect(w.sent("web:lobby")).toHaveLength(2);
  await w.reply("web:lobby", 1, { ok: true, state: { ...owner, results } });
  await first;
  expect(client.state.value?.results).toEqual(results);
  w.push("web:changed");
  await vi.advanceTimersByTimeAsync(310);
  expect(w.sent("web:lobby")[2]?.payload).toEqual({ areaId: "east", input: search });
  expect(client.searching.value).toBe(false);
  expect(client.state.value?.results).toEqual(results);
  await w.reply("web:lobby", 2, { ok: true, state: { ...owner, results: { query, players: [] } } });
  expect(client.state.value?.results?.players).toHaveLength(0);
  w.push("web:changed");
  await vi.advanceTimersByTimeAsync(310);
  await w.reply("web:lobby", 3, { ok: false, code: "FORBIDDEN" });
  expect(client.state.value).toBeNull();
});

it("旧同步回执和受限原席不启用独立通道，首帧前的历史也不得显示", async () => {
  for (const reply of [
    { ok: true, scope: "full", offers, room: null },
    { ...sync, scope: "original", room: playing },
  ]) {
    const w = await attach();
    w.push("room:history", history);
    await w.reply(w.command, 0, reply);
    expect(w.live.lobby.enabled.value).toBe(false);
    expect(w.live.social.feed.value).toBeNull();
    w.push("web:changed");
    await vi.advanceTimersByTimeAsync(500);
    expect(w.lines).toHaveLength(1);
  }
});

it("没有大厅时仍以原房推送为准，不给已换轮或未读取互动规则的准备补上新确认", async () => {
  const w = await attach();
  await w.reply(w.command, 0, { ...sync, webLobby: false, room: waiting });
  const intent = {
    type: "ready",
    actionId: crypto.randomUUID(),
    roomId: waiting.roomId,
    gameId: null,
    readyEpoch: 1,
    ready: true,
  } as const;
  const fresh = { ...waiting, version: 2, readyEpoch: 2, socialEnabled: true as const };
  w.push("room:state", fresh);
  w.push("room:state", waiting);
  expect(w.live.room.value).toEqual(fresh);
  w.live.sendFree(intent);
  w.live.sendFree({ ...intent, readyEpoch: 2 });
  w.live.sendFree({ ...intent, socialEnabled: true });
  expect(w.sent(w.command)).toHaveLength(1);
  w.live.sendFree({ ...intent, readyEpoch: 2, socialEnabled: true });
  expect(w.sent(w.command)[1]?.payload).toMatchObject({
    type: "ready",
    readyEpoch: 2,
    socialEnabled: true,
  });
  const off = { ...waiting, version: 3, readyEpoch: 3 };
  w.push("room:state", off);
  await w.reply(w.command, 1, { ok: true, room: fresh });
  expect(w.live.room.value).toEqual(off);
  expect(w.sent("web:lobby")).toHaveLength(0);
});

it("确认尚在路上时互动规则变更，过期回执只读一次最新状态并提示更新", async () => {
  const w = await attach();
  await w.reply(w.command, 0, { ...sync, room: waiting, webLobby: false });
  w.live.sendFree({
    type: "ready",
    actionId: crypto.randomUUID(),
    roomId: waiting.roomId,
    gameId: null,
    readyEpoch: 1,
    ready: true,
  });
  await w.reply(w.command, 1, { ok: false, code: "STALE" });
  expect(w.sent(w.command)[2]?.payload).toEqual({ type: "sync" });
  await w.reply(w.command, 2, {
    ...sync,
    webLobby: false,
    room: { ...waiting, version: 2, readyEpoch: 2, socialEnabled: true },
  });
  expect(w.live.error.value).toMatch(/互动规则已更新.*刷新页面/);
  expect(w.sent(w.command)).toHaveLength(3);
});

it("只用服务端记忆区域，手动切换后迟到的旧区名单无效，通知合并刷新", async () => {
  const w = await attach();
  await w.reply(w.command, 0, sync);
  expect(w.sent("web:areas")[0]?.payload).toEqual({});
  await w.reply("web:areas", 0, { areas, selected: "east" });
  expect(w.sent("web:lobby")[0]?.payload).toEqual({ areaId: "east", input: { type: "state" } });
  w.live.lobby.choose("第三方");
  w.live.lobby.choose("west");
  expect(w.sent("web:lobby")).toHaveLength(1);
  await w.reply("web:lobby", 0, { ok: true, state });
  expect(w.live.lobby.state.value).toBeNull();
  expect(w.sent("web:lobby")[1]?.payload).toEqual({ areaId: "west", input: { type: "state" } });
  await w.reply("web:lobby", 1, { ok: true, state: { ...state, scope: "西区本人" } });
  expect(w.live.lobby.state.value?.scope).toBe("西区本人");
  for (let i = 0; i < 80; i++) w.push("web:changed");
  await vi.advanceTimersByTimeAsync(299);
  expect(w.sent("web:lobby")).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(w.sent("web:lobby")).toHaveLength(3);
  expect(w.live.pending.value).toBe(false);
});

it("多区没有已选证明时不擅自选区，错误区域证明不产生请求", async () => {
  for (const result of [{ areas }, { areas, selected: "无效" }]) {
    const w = await attach();
    await w.reply(w.command, 0, sync);
    await w.reply("web:areas", 0, result);
    expect(w.live.lobby.selected.value).toBe("");
    expect(w.sent("web:lobby")).toHaveLength(0);
  }
});

it("写操作一次，丢回执只同步，不补发建房，未授权渠道不投递", async () => {
  const w = await attach();
  await w.reply(w.command, 0, sync);
  await w.reply("web:areas", 0, { areas: [areas[0]] });
  await w.reply("web:lobby", 0, { ok: true, state });
  await w.live.lobby.request({
    type: "invite",
    targetIds: ["同区玩家"],
    via: "dm",
    roomId: "桌一",
  });
  expect(w.sent("web:lobby")).toHaveLength(1);
  const create = { type: "create", game: "x1", mode: "friends" } as const;
  const write = w.live.lobby.request(create);
  await w.live.lobby.request(create);
  expect(w.sent("web:lobby")).toHaveLength(2);
  expect(w.sent("web:lobby")[1]?.payload).toEqual({
    areaId: "east",
    input: { ...create, actionId: expect.any(String) },
  });
  await w.reply("web:lobby", 1);
  await write;
  expect(w.live.lobby.uncertain.value).toBe(true);
  await w.live.lobby.request(create);
  expect(w.sent(w.command)[1]?.payload).toEqual({ type: "sync" });
  await w.reply(w.command, 1, sync);
  await vi.advanceTimersByTimeAsync(301);
  expect(w.sent("web:lobby")).toHaveLength(3);
  expect(w.sent("web:lobby")[2]?.payload).toEqual({ areaId: "east", input: { type: "state" } });
  await w.reply("web:lobby", 2, { ok: true, state });
  expect(w.live.lobby.uncertain.value).toBe(true);
  const actionId = sentAction(w);
  expect(w.sent("web:lobby")[3]?.payload).toEqual({
    areaId: "east",
    input: { type: "receipt", actionId },
  });
  await w.reply("web:lobby", 3, { ok: true, receipt: { actionId, status: "confirmed" } });
  expect(w.live.lobby.uncertain.value).toBe(false);
});

it("短切屏补读未到的初帧与后台变更，普通短切屏静默", async () => {
  const doc = { hidden: true };
  vi.stubGlobal("document", doc);
  const w = await attach();
  await w.reply(w.command, 0, sync);
  expect(w.sent("web:areas")).toHaveLength(0);
  doc.hidden = false;
  w.live.foreground();
  await vi.advanceTimersByTimeAsync(310);
  expect(w.sent("web:areas")).toHaveLength(1);
  await w.reply("web:areas", 0, { areas, selected: "east" });
  await w.reply("web:lobby", 0, { ok: true, state });
  for (const notify of [false, true]) {
    doc.hidden = true;
    w.live.background();
    if (notify) w.push("web:changed");
    await vi.advanceTimersByTimeAsync(200);
    doc.hidden = false;
    w.live.foreground();
    await vi.advanceTimersByTimeAsync(310);
    expect(w.sent("web:lobby")).toHaveLength(notify ? 2 : 1);
  }
  expect(w.sent(w.command)).toHaveLength(1);
});

it("区域证明在后台到达，或提前收到入席帧，回前台仍按一次证明加载本席", async () => {
  for (const earlySeat of [false, true]) {
    const doc = { hidden: false };
    vi.stubGlobal("document", doc);
    const w = await attach();
    await w.reply(w.command, 0, sync);
    if (earlySeat) w.push("room:state", waiting);
    expect(w.sent("web:areas")).toHaveLength(1);
    doc.hidden = true;
    w.live.background();
    await w.reply("web:areas", 0, { areas, selected: "east" });
    expect(w.sent("web:lobby")).toHaveLength(0);
    doc.hidden = false;
    w.live.foreground();
    await vi.advanceTimersByTimeAsync(310);
    expect(w.sent("web:areas")).toHaveLength(1);
    expect(w.sent("web:lobby")).toHaveLength(1);
    await w.reply("web:lobby", 0, { ok: true, state });
    expect(w.live.lobby.state.value).toEqual(state);
  }
});

it("服务器单通道串行，翻页只读取最终筛选，提交在途时状态推送不重发", async () => {
  const w = await attach();
  await w.reply(w.command, 0, sync);
  await w.reply("web:areas", 0, { areas, selected: "east" });
  await w.reply("web:lobby", 0, { ok: true, state });
  void w.live.lobby.browse("x1", 1);
  void w.live.lobby.browse("x1", 2);
  void w.live.lobby.browse("m1", 1);
  expect(w.sent("web:lobby")).toHaveLength(2);
  await w.reply("web:lobby", 1, { ok: true, state });
  expect(w.sent("web:lobby")[2]?.payload).toEqual({
    areaId: "east",
    input: { type: "state", game: "m1", page: 1 },
  });
  await w.reply("web:lobby", 2, { ok: true, state });
  const write = w.live.lobby.request({ type: "create", game: "x1", mode: "friends" });
  w.push("room:state", waiting);
  expect(w.sent("web:lobby")).toHaveLength(4);
  await w.reply("web:lobby", 3, { ok: true, state });
  await write;
  expect(w.sent("web:lobby")[4]?.payload).toEqual({ areaId: "east", input: { type: "state" } });
  expect(w.sent(w.command)).toHaveLength(1);
});

const recruiting = {
  ...state,
  scope: "东区本人等待桌",
  via: ["web", "dm"],
  canRecruit: true,
  seat: {
    roomId: waiting.roomId,
    game: waiting.game,
    mode: "public",
    owner: "玩家",
    members: 1,
    capacity: 2,
    publicSlots: 1,
    host: true,
    locked: false,
    reserved: false,
    watchable: false,
    enabled: false,
    phase: "waiting",
    revision: 4,
    recruitUntil: 601000,
    seats: [{ id: "本人", name: "玩家", self: true, host: true, status: "online" }],
  },
} satisfies WebLobbyState;
const failedDelivery = { ok: false, code: "DELIVERY_FAILED", state: recruiting };
function sentAction(w: ReturnType<typeof wire>) {
  const write = w.sent("web:lobby")[1];
  if (!write) throw Error("缺少待核对的写操作");
  return (write.payload as { input: { actionId: string } }).input.actionId;
}

async function createThenArrive() {
  const w = await attach();
  await w.reply(w.command, 0, sync);
  await w.reply("web:areas", 0, { areas, selected: "east" });
  await w.reply("web:lobby", 0, { ok: true, state: { ...state, canRecruit: true } });
  const write = w.live.lobby.request({ type: "create", game: "x1", mode: "public", recruit: true });
  w.push("room:state", waiting);
  expect(w.sent("web:lobby")).toHaveLength(2);
  return { ...w, write };
}

it("创建推送先到而回执丢失，换连接核对原号，只有同会话同区可显示本桌投递结果", async () => {
  for (const same of [true, false]) {
    const w = await createThenArrive();
    const client = w.live.lobby;
    const actionId = sentAction(w);
    w.push("disconnect", "transport close");
    const next = wire();
    await vi.advanceTimersByTimeAsync(1001);
    await next.reply(w.command, 0, { ...sync, room: waiting });
    await next.reply("web:areas", 0, { areas, selected: "east" });
    const snapshot = same ? recruiting : { ...recruiting, receiptScope: "东区新会话" };
    await next.reply("web:lobby", 0, { ok: true, state: snapshot });
    await w.reply("web:lobby", 1, failedDelivery);
    await w.write;
    expect(client.error.value).toBe("");
    if (!same) {
      expect(next.sent("web:lobby")).toHaveLength(1);
      expect(client.uncertain.value).toBe(false);
      continue;
    }
    expect(client.uncertain.value).toBe(true);
    expect(next.sent("web:lobby")[1]?.payload).toEqual({
      areaId: "east",
      input: { type: "receipt", actionId },
    });
    await next.reply("web:lobby", 1, {
      ok: true,
      receipt: { actionId, status: "delivery-failed", scope: recruiting.scope },
    });
    expect(client.uncertain.value).toBe(false);
    expect(client.error.value).toMatch(/房间已创建.*Discord.*投递未确认/);
    expect(next.sent("web:lobby")).toHaveLength(2);
    expect(client.state.value).toEqual(snapshot);
  }
});

it("邀请未确认时普通同步、查无记录和串号都不能解锁，核实待投递或成功不用补投", async () => {
  const w = await attach();
  const client = w.live.lobby;
  await w.reply(w.command, 0, { ...sync, room: waiting });
  await w.reply("web:areas", 0, { areas, selected: "east" });
  await w.reply("web:lobby", 0, { ok: true, state: recruiting });
  const op = { type: "invite", roomId: waiting.roomId, targetIds: ["目标"], via: "dm" } as const;
  const write = client.request({ ...op, targetIds: [...op.targetIds] });
  const actionId = sentAction(w);
  await w.reply("web:lobby", 1);
  await write;
  const snapshot = {
    ...recruiting,
    outgoing: [
      { id: "目标", name: "合成玩家", inviteId: "邀请一", status: "pending", expiresAt: 301000 },
    ],
  };
  const answers = [
    { actionId: "无关的另一个操作", status: "confirmed" },
    { actionId, status: "missing" },
    { actionId, status: "pending" },
    { actionId, status: "delivery-pending", scope: snapshot.scope, invites: ["邀请一"] },
    { actionId, status: "confirmed" },
  ];
  for (const [i, receipt] of answers.entries()) {
    await vi.advanceTimersByTimeAsync(301 + (i ? 1000 * 2 ** (i - 1) : 0));
    const j = 2 + i * 2;
    await w.reply("web:lobby", j, { ok: true, state: snapshot });
    expect(client.uncertain.value).toBe(true);
    await client.request({ ...op, targetIds: [...op.targetIds] });
    expect(w.sent("web:lobby")).toHaveLength(j + 2);
    expect(w.sent("web:lobby")[j + 1]?.payload).toEqual({
      areaId: "east",
      input: { type: "receipt", actionId },
    });
    await w.reply("web:lobby", j + 1, { ok: true, receipt });
    if (i < answers.length - 1) expect(client.uncertain.value).toBe(true);
    if (receipt.status === "delivery-pending")
      expect(client.error.value).toMatch(/名额已保留.*Discord.*未确认/);
  }
  expect(client.error.value).toBe("");
  expect(client.uncertain.value).toBe(false);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(w.sent("web:lobby")).toHaveLength(12);
});

it("推送先到且原回执丢失，核对中撤销资格会清空原桌名单和待查号", async () => {
  const w = await createThenArrive();
  const client = w.live.lobby;
  await w.reply("web:lobby", 1);
  await w.write;
  await w.reply("web:lobby", 2, { ok: true, state: recruiting });
  expect(w.sent("web:lobby")[3]?.payload).toEqual({
    areaId: "east",
    input: { type: "receipt", actionId: sentAction(w) },
  });
  await w.reply("web:lobby", 3, { ok: false, code: "UNAUTHORIZED" });
  expect(client.state.value).toBeNull();
  expect(client.selected.value).toBe("");
  expect(client.error.value).toMatch(/资格/);
  void client.refresh();
  await w.reply("web:areas", 1, { areas, selected: "east" });
  await w.reply("web:lobby", 4, { ok: true, state: recruiting });
  expect(w.sent("web:lobby")).toHaveLength(5);
  expect(client.uncertain.value).toBe(false);
  expect(client.error.value).toBe("");
});

it("建桌推送早于招募投递失败时只保留提示，刷新不覆盖新名单，不补发", async () => {
  const w = await createThenArrive();
  const client = w.live.lobby;
  await w.reply("web:lobby", 1, failedDelivery);
  await w.write;
  expect(client.state.value).toBeNull();
  expect(w.sent("web:lobby")[2]?.payload).toEqual({ areaId: "east", input: { type: "state" } });
  const fresh = {
    ...recruiting,
    now: 4000,
    seat: { ...recruiting.seat, revision: 6, locked: true },
  };
  await w.reply("web:lobby", 2, { ok: true, state: fresh });
  expect(client.state.value).toEqual(fresh);
  expect(client.error.value).toMatch(/房间已创建.*Discord.*投递未确认/);
  expect(client.uncertain.value || client.busy.value).toBe(false);
  w.push("web:changed");
  await vi.advanceTimersByTimeAsync(310);
  await w.reply("web:lobby", 3, { ok: true, state: fresh });
  expect(client.error.value).toMatch(/Discord.*投递未确认/);
  expect(
    w
      .sent("web:lobby")
      .slice(2)
      .map((line) => line.payload),
  ).toEqual([
    { areaId: "east", input: { type: "state" } },
    { areaId: "east", input: { type: "state" } },
  ]);
  expect(w.sent(w.command)).toHaveLength(1);
  w.push("room:state", null);
  expect(client.error.value).toBe("");
});

it("旧招募回执不能污染别桌、别区、失去房主身份或重新连接后的同一桌", async () => {
  for (const kind of ["别桌", "换区", "新范围", "房主易人", "重连"]) {
    const w = await createThenArrive();
    const client = w.live.lobby;
    if (kind === "重连") {
      w.push("disconnect", "transport close");
      const next = wire();
      await vi.advanceTimersByTimeAsync(1001);
      await next.reply(w.command, 0, { ...sync, room: waiting });
      await next.reply("web:areas", 0, { areas, selected: "east" });
      await next.reply("web:lobby", 0, { ok: true, state: recruiting });
    } else if (kind === "别桌") {
      w.push("room:state", { ...waiting, roomId: "桌二", epoch: 2 });
    } else if (kind === "换区") {
      w.push("room:state", null);
      client.choose("west");
    }
    await w.reply("web:lobby", 1, failedDelivery);
    await w.write;
    if (kind !== "重连") {
      const fresh = {
        ...recruiting,
        scope: kind === "新范围" ? "不同的区服证明" : recruiting.scope,
        seat: { ...recruiting.seat, host: kind !== "房主易人" },
      };
      await w.reply("web:lobby", 2, { ok: true, state: fresh });
    }
    expect(client.error.value, kind).toBe("");
  }
});

it("Discord 邀请投递失败仅按该批仍待处理的进度提示保留名额", async () => {
  const w = await attach();
  await w.reply(w.command, 0, { ...sync, room: waiting });
  await w.reply("web:areas", 0, { areas, selected: "east" });
  await w.reply("web:lobby", 0, { ok: true, state: recruiting });
  const client = w.live.lobby;
  const request = client.request({
    type: "invite",
    roomId: waiting.roomId,
    targetIds: ["目标"],
    via: "dm",
  });
  const outgoing = [
    { id: "目标", name: "同区玩家", inviteId: "邀请", status: "pending", expiresAt: 301000 },
  ];
  await w.reply("web:lobby", 1, { ...failedDelivery, state: { ...recruiting, outgoing } });
  await request;
  expect(client.error.value).toMatch(/名额已保留.*Discord.*投递未确认/);
  w.push("web:changed");
  await vi.advanceTimersByTimeAsync(310);
  await w.reply("web:lobby", 2, { ok: true, state: { ...recruiting, outgoing } });
  expect(client.error.value).toContain("名额已保留");
  const read = client.refresh();
  await w.reply("web:lobby", 3, {
    ok: true,
    state: { ...recruiting, outgoing: [{ ...outgoing[0], inviteId: "同目标新邀请" }] },
  });
  await read;
  expect(client.error.value).not.toContain("名额已保留");
});

it("招募提示到期后撤下，不把旧回执带到同房重开的等待桌", async () => {
  for (const renewed of [false, true]) {
    const w = await createThenArrive();
    await w.reply("web:lobby", 1, failedDelivery);
    await w.write;
    await w.reply("web:lobby", 2, {
      ok: true,
      state: { ...recruiting, now: recruiting.seat.recruitUntil - 1000 },
    });
    expect(w.live.lobby.error.value).toContain("Discord");
    if (renewed) w.push("room:state", { ...waiting, epoch: 2, version: 4 });
    else await vi.advanceTimersByTimeAsync(1000);
    expect(w.live.lobby.error.value).toBe("");
  }
});

it.each(["d1", "x1", "m1", "m2", "fuse", "fog"] as const)(
  "%s 等待桌只退出一次，保留原区域并在撤权时清空旧名单",
  async (game) => {
    const w = await attach();
    const room = { ...waiting, game };
    await w.reply(w.command, 0, { ...sync, room });
    await w.reply("web:areas", 0, { areas, selected: "east" });
    const lobby = w.live.lobby;
    const games = [
      { ...counts, game, capacity: { d1: 3, x1: 2, m1: 4, m2: 4, fuse: 5, fog: 4 }[game] },
    ];
    const snapshot = { ...state, games };
    await w.reply("web:lobby", 0, { ok: true, state: snapshot });
    lobby.choose("west");
    expect(lobby.selected.value).toBe("east");
    const leave = {
      type: "leave",
      roomId: room.roomId,
      gameId: null,
      actionId: crypto.randomUUID(),
    } as const;
    w.live.sendFree(leave);
    w.live.sendFree(leave);
    expect(w.sent(w.command)).toHaveLength(2);
    expect(w.sent(w.command)[1]?.payload).toEqual(leave);
    await w.reply(w.command, 1, { ok: true, room: null });
    expect(w.sent("web:lobby")[1]?.payload).toEqual({ areaId: "east", input: { type: "state" } });
    await w.reply("web:lobby", 1, { ok: true, state: snapshot });
    expect(w.live.room.value).toBeNull();
    expect(w.live.pending.value).toBe(false);
    expect(lobby.state.value?.games).toEqual(games);
    expect(w.sent("web:areas")).toHaveLength(1);
    void lobby.refresh();
    await w.reply("web:lobby", 2, { ok: false, code: "WRONG_AREA" });
    expect(lobby.state.value).toBeNull();
    expect(lobby.selected.value).toBe("");
    lobby.choose("east");
    expect(w.sent("web:lobby")).toHaveLength(3);
    void lobby.refresh();
    await w.reply("web:areas", 1, { areas: [areas[1]] });
    expect(w.sent("web:lobby")[3]?.payload).toEqual({ areaId: "west", input: { type: "state" } });
  },
);

it("等待室只读组队信息，离桌返回原区域的筛选页，切区重置筛选", async () => {
  const w = await attach();
  await w.reply(w.command, 0, sync);
  await w.reply("web:areas", 0, { areas, selected: "east" });
  await w.reply("web:lobby", 0, { ok: true, state });
  void w.live.lobby.browse("x1", 3);
  await w.reply("web:lobby", 1, { ok: true, state: { ...state, page: 3, pages: 4 } });
  w.push("room:state", waiting);
  expect(w.sent("web:lobby")[2]?.payload).toEqual({ areaId: "east", input: { type: "state" } });
  await w.reply("web:lobby", 2, { ok: true, state });
  w.push("room:state", null);
  expect(w.sent("web:lobby")[3]?.payload).toEqual({
    areaId: "east",
    input: { type: "state", game: "x1", page: 3 },
  });
  await w.reply("web:lobby", 3, { ok: true, state: { ...state, page: 3, pages: 4 } });
  w.live.lobby.choose("west");
  expect(w.sent("web:lobby")[4]?.payload).toEqual({ areaId: "west", input: { type: "state" } });
});

it("在局不轮询大厅，离桌优先恢复可操作的本区大厅", async () => {
  const w = await attach();
  await w.reply(w.command, 0, { ...sync, room: playing });
  for (let i = 0; i < 5; i++) w.push("web:changed");
  await vi.advanceTimersByTimeAsync(600);
  expect(w.lines).toHaveLength(1);
  w.push("room:state", null);
  expect(w.sent("web:areas")).toHaveLength(1);
  await w.reply("web:areas", 0, { areas, selected: "west" });
  await w.reply("web:lobby", 0, { ok: true, state });
  expect(w.live.room.value).toBeNull();
  expect(w.live.lobby.selected.value).toBe("west");
  expect(w.live.lobby.state.value).toEqual(state);
  expect(w.live.pending.value).toBe(false);
});

it("房间停止观战时自动读取可用区域，不留在空大厅", async () => {
  const w = await attach();
  const watch = {
    epoch: 1,
    version: 1,
    packet: {
      game: "d1",
      phase: "playing",
      self: null,
      frame: {
        game: "d1",
        clock: { now: 1000, deadline: 9000 },
        view: {
          phase: "call",
          actor: 1,
          landlord: null,
          seconds: 8,
          bottom: null,
          counts: [17, 17, 17],
          table: null,
          multipliers: [],
          self: null,
          played: [],
        },
      },
    },
  };
  await w.reply(w.command, 0, { ...sync, watch });
  expect(w.live.watching.value).toEqual(watch);
  expect(w.sent("web:areas")).toHaveLength(0);
  w.push("room:watch", null);
  await vi.advanceTimersByTimeAsync(310);
  expect(w.live.watching.value).toBeNull();
  expect(w.sent("web:areas")).toHaveLength(1);
  await w.reply("web:areas", 0, { areas, selected: "east" });
  await w.reply("web:lobby", 0, { ok: true, state });
  expect(w.live.lobby.state.value).toEqual(state);
});

it("刷新发现原区域已撤销立即清空名单和选择，保留带原桌提示的拒绝", async () => {
  const w = await attach();
  await w.reply(w.command, 0, sync);
  await w.reply("web:areas", 0, { areas, selected: "east" });
  await w.reply("web:lobby", 0, { ok: true, state });
  void w.live.lobby.refresh();
  await w.reply("web:lobby", 1, { ok: false, code: "WRONG_AREA", state });
  expect(w.live.lobby.state.value).toEqual(state);
  void w.live.lobby.refresh();
  await w.reply("web:lobby", 2, { ok: false, code: "WRONG_AREA" });
  expect(w.live.lobby.selected.value).toBe("");
  expect(w.live.lobby.areas.value).toEqual([]);
  expect(w.live.lobby.state.value).toBeNull();
  void w.live.lobby.refresh();
  expect(w.sent("web:areas")).toHaveLength(2);
});

it("同桌早到历史可用，跨阶段消息隔离，撤回权限时全清", async () => {
  const w = await attach();
  w.push("room:history", history);
  w.push("room:talk", { ...history, message: { ...sample, id: "二" } });
  expect(w.live.social.feed.value).toBeNull();
  await w.reply(w.command, 0, { ...sync, room: waiting });
  expect(w.live.social.feed.value?.messages.map((m) => m.id)).toEqual(["一", "二"]);
  w.push("room:talk", { ...history, message: { ...sample, id: "二" } });
  w.push("room:talk", { ...history, roomId: "其他桌", message: { ...sample, id: "三" } });
  expect(w.live.social.feed.value?.messages).toHaveLength(2);
  const next = {
    ...history,
    phase: "playing",
    gameId: "首局",
    context: { ...history.context, phase: "playing" },
    messages: [],
  };
  w.push("room:history", next);
  expect(w.live.social.feed.value?.messages).toHaveLength(2);
  w.push("room:state", playing);
  expect(w.live.social.feed.value?.messages).toEqual([]);
  w.push("room:talk", { ...history, message: sample });
  expect(w.live.social.feed.value?.messages).toEqual([]);
  w.push("room:history", null);
  expect(w.live.social.feed.value).toBeNull();
});

it("显示偏好只接收服务端专用匿名键，缺省或格式异常不回退到账号", async () => {
  const w = await attach();
  await w.reply(w.command, 0, { ...sync, room: waiting });
  for (const preferenceKey of ["玩家昵称", "345678901234567890", "A".repeat(64), undefined]) {
    w.push("room:history", { ...history, preferenceKey });
    expect(w.live.social.feed.value).not.toBeNull();
    expect(w.live.social.feed.value?.preferenceKey).toBeUndefined();
  }
  const key = "0123456789abcdef".repeat(4);
  w.push("room:history", { ...history, preferenceKey: key });
  expect(w.live.social.feed.value?.preferenceKey).toEqual(key);
  const before = w.live.social.feed.value?.scope ?? "";
  w.push("room:history", null);
  expect(w.live.social.feed.value).toBeNull();
  w.push("room:history", { ...history, preferenceKey: key, messages: [] });
  expect(w.live.social.feed.value?.scope).not.toBe(before);
  expect(w.live.social.feed.value?.messages).toEqual([]);
  expect(await w.live.social.send({ type: "text", text: "过期草稿" }, before)).toEqual({
    ok: false,
    code: "STALE",
  });
  expect(w.sent("room:social")).toHaveLength(0);
});

it("聊天在途不阻塞准备，受限项目和其他席旧操作不得提交，双方回声只记一次", async () => {
  const w = await attach();
  await w.reply(w.command, 0, { ...sync, room: waiting });
  w.push("room:history", history);
  const origin = w.live.social.feed.value?.scope ?? "";
  expect(await w.live.social.send({ type: "emoji", id: "E02" }, origin)).toEqual({
    ok: false,
    code: "FORBIDDEN",
  });
  expect(await w.live.social.send({ type: "text", text: "你好" }, "过期")).toEqual({
    ok: false,
    code: "STALE",
  });
  const chat = w.live.social.send({ type: "phrase", id: "P01" }, origin);
  expect(w.live.pending.value).toBe(false);
  const request = {
    type: "ready",
    roomId: "桌一",
    gameId: null,
    readyEpoch: 1,
    ready: true,
    actionId: "本次准备",
  } as const;
  w.live.sendFree(request);
  expect(w.sent(w.command)[1]?.payload).toEqual(request);
  expect(w.sent("room:social")).toHaveLength(1);
  expect(w.sent("room:social")[0]?.payload).toEqual({
    roomId: "桌一",
    gameId: null,
    phase: "waiting",
    input: { type: "phrase", id: "P01" },
    actionId: expect.any(String),
  });
  const message = { ...sample, id: "二", input: { type: "phrase", id: "P01" } };
  w.push("room:talk", { ...history, message });
  await w.reply("room:social", 0, { ok: true, message });
  await expect(chat).resolves.toEqual({ ok: true });
  expect(w.live.social.feed.value?.messages).toHaveLength(2);
  expect(w.live.pending.value).toBe(true);
});

it("重连时清旧区权限并按新证明恢复，不自动重发聊天或写请求", async () => {
  const w = await attach();
  await w.reply(w.command, 0, { ...sync, room: waiting });
  await w.reply("web:areas", 0, { areas, selected: "east" });
  w.push("room:history", history);
  const prior = w.live.social.send(
    { type: "text", text: "收到" },
    w.live.social.feed.value?.scope ?? "",
  );
  w.push("disconnect", "transport close");
  expect(w.live.social.feed.value).toBeNull();
  expect(w.live.lobby.state.value).toBeNull();
  await expect(prior).resolves.toMatchObject({ ok: false });
  const next = wire();
  await vi.advanceTimersByTimeAsync(1001);
  expect(next.lines[0]?.payload).toEqual({ type: "sync" });
  await next.reply(w.command, 0, { ...sync, room: waiting });
  await next.reply("web:areas", 0, { areas, selected: "west" });
  await next.reply("web:lobby", 0, { ok: true, state: { ...state, scope: "西区本人" } });
  await w.reply("web:lobby", 0, { ok: true, state });
  await w.reply("room:social", 0, { ok: true, message: sample });
  expect(w.live.lobby.state.value?.scope).toBe("西区本人");
  expect(w.live.social.feed.value).toBeNull();
  expect(next.sent("room:social")).toHaveLength(0);
});

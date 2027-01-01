import { afterEach, expect, it, vi } from "vitest";
import { createSSRApp, h, watch } from "vue";
import { renderToString } from "vue/server-renderer";
import { type FreeRequest, type FreeRoom, freeSessionKey } from "../src/free-room.js";
import LiveClub from "../src/LiveClub.vue";
import { useRoom } from "../src/live.js";

const io = vi.hoisted(() => vi.fn());
const renew = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock(import.meta.resolve("socket.io-client"), () => ({ io }));
vi.mock("../src/gateway.js", async (original) => ({
  ...(await original<typeof import("../src/gateway.js")>()),
  gateway: { session: renew },
  avatar: () => null,
  csrf: async () => ({ headers: { "X-CSRF-Token": "sample" } }),
}));

const roster = ([0, 1, 2, 3] as const).map((seat) => ({
  seat,
  displayName: String(seat),
  online: true,
  ready: true,
  reconnectUntil: null,
}));

const base = {
  mode: "free",
  game: "x1",
  epoch: 4,
  roomId: "r",
  gameId: "g",
  host: 0,
  self: 1,
  readyEpoch: 2,
  timing: "测试时限",
  members: roster.slice(0, 2),
} as const;

const playing = {
  ...base,
  phase: "playing",
  stateVersion: 10,
  version: 12,
  frame: {
    game: "x1",
    epoch: base.epoch,
    view: {
      gameId: base.gameId,
      busy: false,
      seconds: 20,
      seat: 1,
      viewerSeat: 1,
      red: 1,
      turn: "red",
      board: Array.from({ length: 90 }, () => null),
      line: [],
      check: false,
      result: null,
      clocks: { red: 20000, black: 20000 },
    },
  },
} as const satisfies FreeRoom;
const finished = {
  ...base,
  phase: "finished",
  version: 14,
  summary: "旁席已结束对局",
} as const satisfies FreeRoom;

const action = {
  type: "act",
  action: { type: "resign" },
  expectedVersion: 10,
  roomId: "r",
  gameId: "g",
  actionId: "sample",
} as const;

type Ack = (error: Error | null, reply?: unknown) => void;

async function attach(
  live: ReturnType<typeof useRoom>,
  connect: () => Promise<unknown> = live.start,
) {
  vi.stubGlobal("window", globalThis);
  const listeners = new Map<string, (value?: unknown, notice?: string) => void>();
  const emit = vi.fn((_event: string, _command: unknown, _callback: Ack) => {});
  const client = {
    connected: true,
    on: (name: string, fn: (value?: unknown, notice?: string) => void) => listeners.set(name, fn),
    connect: () => listeners.get("connect")?.(),
    removeAllListeners: () => {
      listeners.clear();
      return client;
    },
    disconnect: vi.fn(),
    timeout: vi.fn((_ms: number) => ({ emit })),
    emit,
  };
  io.mockReturnValueOnce(client);
  const seen: (FreeRoom | null)[] = [];
  unwatchers.push(watch(live.room, (room) => seen.push(room), { flush: "sync" }));
  await connect();
  const connected = listeners.get("connect");
  const ack = emit.mock.calls[0]?.[2];
  const push = listeners.get("room:state");
  if (!ack || !push || !connected) throw Error("未启动原席同步");
  const commands = () => emit.mock.calls.map((call) => call[1]);
  expect(commands()).toEqual([{ type: "sync" }]);
  function reply(index: number, result: unknown) {
    const callback = emit.mock.calls[index]?.[2];
    if (!callback) throw Error("没有对应的命令回执");
    callback(null, result);
  }
  function replyToSecond(room: FreeRoom, scope?: "full" | "original") {
    reply(1, { ok: true, room, scope });
  }
  // 由传输层按实际传入的时限报告超时，保留原回调以模拟乱序迟回。
  function withhold(index: number) {
    const ms = client.timeout.mock.calls[index]?.[0];
    const callback = emit.mock.calls[index]?.[2];
    if (!callback || ms !== 8000) throw Error("未按 8 秒等待命令回执");
    setTimeout(() => callback(Error("回执超时")), ms);
  }
  return {
    ack,
    withhold,
    observe: (value: unknown) => listeners.get("room:watch")?.(value),
    push,
    commands,
    seen,
    connected,
    replyToSecond,
    reply,
    lose: () => listeners.get("disconnect")?.("transport close"),
    end: (reason: string) => {
      listeners.get("room:ended")?.(reason);
      listeners.get("disconnect")?.("io server disconnect");
    },
    disconnect: client.disconnect,
  };
}

const unwatchers: (() => void)[] = [];
afterEach(() => {
  for (const stop of unwatchers.splice(0)) stop();
  vi.useRealTimers();
  io.mockReset();
  renew.mockClear();
  vi.unstubAllGlobals();
});

it.each([
  "confirmed",
  "proposal",
  "unapproved",
  "wrong-seat",
  "filled",
  "filled-proposal",
  "missing",
  "other-room",
])("换游戏时掉线按服务器原队与同意状态恢复 %s", async (kind) => {
  vi.useFakeTimers();
  const recheck = vi.fn();
  const live = useRoom(recheck, false, "four");
  const first = await attach(live);
  const frame = {
    ok: true,
    scope: "full",
    offers: catalog,
    room: {
      ...finished,
      self: 0,
      ...(kind.endsWith("proposal") ? { change: { game: "d1", approved: [0] } } : {}),
    },
  };
  first.ack(null, frame);
  if (!kind.endsWith("proposal") && kind !== "unapproved")
    live.sendFree({
      type: "change",
      actionId: "switch",
      roomId: base.roomId,
      gameId: base.gameId,
      game: "d1",
      readyEpoch: base.readyEpoch,
      accept: true,
    });
  first.lose();
  const next = await attach(live, () => vi.advanceTimersByTimeAsync(1000));
  const other = {
    ...base,
    game: "d1",
    self: kind === "wrong-seat" ? 1 : 0,
    roomId: kind === "other-room" ? "other" : base.roomId,
    gameId: null,
    epoch: base.epoch + 1,
    version: finished.version + 1,
    phase: "waiting",
    locator: null,
    members: (kind.startsWith("filled") || kind === "missing"
      ? roster.slice(0, 3)
      : base.members
    ).map((m) => ({ ...m, ready: false })),
  };
  next.ack(null, { ...frame, room: other, receipt: kind === "missing" ? "missing" : "confirmed" });
  expect(next.commands()).toEqual([{ type: "sync" }]);
  if (kind === "confirmed" || kind === "proposal" || kind.startsWith("filled")) {
    expect(recheck).not.toHaveBeenCalled();
    expect(live.room.value).toEqual(other);
  } else {
    expect(live.room.value).toBeNull();
    expect(recheck).toHaveBeenCalledOnce();
  }
  live.stop();
});
it("换游戏条件变化时保留原结算并明确告知，无补交", async () => {
  const live = useRoom(vi.fn(), false, "four");
  const first = await attach(live);
  const frame = { ok: true, scope: "full", offers: catalog, room: { ...finished, self: 0 } };
  first.ack(null, frame);
  live.sendFree({
    type: "change",
    actionId: "switch",
    roomId: base.roomId,
    gameId: base.gameId,
    game: "d1",
    readyEpoch: base.readyEpoch,
    accept: true,
  });
  first.reply(1, { ok: false, code: "ROOM_UNAVAILABLE" });
  first.reply(2, frame);
  expect(live.room.value).toEqual(frame.room);
  expect(live.error.value).toContain("换游戏");
  expect(first.commands().filter((c) => (c as FreeRequest).type === "change")).toHaveLength(1);
  live.stop();
});

it.each(["大厅换号", "同桌换号"] as const)(
  "重连发现%s，不用旧头像展示另一人的桌面",
  async (from) => {
    vi.useFakeTimers();
    const recheck = vi.fn();
    const live = useRoom(recheck, false, "four");
    const first = await attach(live);
    const frame = {
      ok: true,
      scope: "full",
      offers: catalog,
      room: from === "大厅换号" ? null : playing,
    };
    first.ack(null, frame);
    first.lose();
    const next = await attach(live, () => vi.advanceTimersByTimeAsync(1000));
    const epoch = playing.epoch + 1;
    const other = {
      ...playing,
      self: 0 as const,
      epoch,
      gameId: "next",
      frame: {
        ...playing.frame,
        epoch,
        view: { ...playing.frame.view, gameId: "next", seat: 0 as const, viewerSeat: 0 as const },
      },
    };
    next.push(other);
    next.ack(null, { ...frame, room: other });
    expect(live.room.value).toBeNull();
    expect(next.seen).not.toContainEqual(other);
    expect(recheck).toHaveBeenCalledOnce();
    live.stop();
  },
);

it("首次同步前旁席先终局，迟到的在局帧不能复活旧局，核验前后均不闪现棋盘", async () => {
  const live = useRoom(vi.fn(), true, "x1");
  const { ack, push, commands, seen } = await attach(live);
  push(finished);
  push({ ...playing, version: 13 });
  expect(seen).toEqual([]);
  expect(live.offline.value).toBe(true);
  ack(null, { ok: true, room: playing });
  expect(seen).toEqual([finished]);
  expect(live.room.value).toEqual(finished);
  expect(live.offers.value).toEqual([]);
  // 旧桌残留的动作、再来和建房请求不得在结果页发出。
  const target = { roomId: "r", gameId: "g", actionId: "sample" };
  live.sendFree({ ...target, type: "act", expectedVersion: 10, action: { type: "resign" } });
  live.sendFree({ ...target, type: "again", readyEpoch: 2 });
  live.sendFree({
    type: "create",
    mode: "free",
    game: "x1",
    preset: "standard",
    actionId: "create",
  });
  push({ ...playing, version: 15 });
  expect(live.room.value).toEqual(finished);
  expect(commands()).toEqual([{ type: "sync" }]);
});

it("空席使本次恢复失效，后来的推送或成功回执不能恢复已离开的局", async () => {
  const live = useRoom(vi.fn(), true, "x1");
  const { ack, push, commands, seen } = await attach(live);
  push(playing);
  push(null);
  push(finished);
  ack(null, { ok: true, room: playing });
  expect(seen).toEqual([]);
  expect(live.room.value).toBeNull();
  expect(live.offline.value).toBe(true);
  expect(live.pending.value).toBe(false);
  expect(commands()).toEqual([{ type: "sync" }]);
});

it("推送与回执按同一原席的版本合并，旧推送不覆盖新回执", async () => {
  const newer = { ...playing, version: 15, stateVersion: 13 };
  for (const [first, last] of [
    [newer, playing],
    [playing, newer],
  ] as const) {
    const live = useRoom(vi.fn(), true, "x1");
    const { ack, push, seen } = await attach(live);
    push(first);
    push({ ...playing, version: 11 });
    ack(null, { ok: true, room: last });
    expect(seen).toEqual([newer]);
    push({ ...playing, version: 16 });
    expect(live.room.value).toEqual(newer);
  }
});

it.each([
  { roomId: "other" },
  { gameId: "other" },
  { self: 0 },
  { epoch: 5 },
  { phase: "waiting", gameId: null, locator: null },
  { members: [base.members[0]] },
])("异房、异局、异席、换代或无效投影不能借用同步授权 %j", async (change) => {
  const live = useRoom(vi.fn(), true, "x1");
  const { ack, push, seen } = await attach(live);
  push({ ...finished, ...change });
  ack(null, { ok: true, room: playing });
  expect(seen).toEqual([]);
  expect(live.offline.value).toBe(true);
});

it.each(["x1", "four"] as const)("%s 入口拒绝同房同局同席的异玩法终局", async (game) => {
  const live = useRoom(vi.fn(), true, game);
  const { ack, push, seen, commands } = await attach(live);
  push({ ...finished, game: "m1", members: roster });
  ack(null, { ok: true, room: playing });
  expect(seen).toEqual([]);
  expect(live.offline.value).toBe(true);
  expect(commands()).toEqual([{ type: "sync" }]);
});

function sample(now: number) {
  const left = Math.max(0, 1000 - now);
  return {
    ...playing,
    frame: {
      ...playing.frame,
      clock: { version: 10, now, deadline: 1000 },
      view: {
        ...playing.frame.view,
        now,
        seconds: Math.ceil(left / 1000),
        clocks: { red: left, black: 20000 },
      },
    },
  } satisfies FreeRoom;
}

it.each([
  [1000, 800],
  [800, 1000],
])("同版推送采样 %i、回执采样 %i，首次挂载保持到期且不发令", async (first, last) => {
  const live = useRoom(vi.fn(), true, "four");
  const { push, ack, seen, commands } = await attach(live);
  const early = sample(first);
  push({ ...early, frame: { ...early.frame, allowed: ["offerDraw"] } });
  expect(seen).toEqual([]);
  const reply = sample(last);
  ack(null, { ok: true, room: reply });
  expect(reply).toEqual(sample(last));
  expect(live.room.value).not.toHaveProperty("frame.allowed");
  live.sendFree(action);
  expect.soft(commands()).toEqual([{ type: "sync" }]);
  expect(seen).toMatchObject([
    {
      frame: {
        view: { seconds: 0, now: 1000, clocks: { red: 0 } },
        clock: { now: 1000, deadline: 1000 },
      },
    },
  ]);
  push(sample(800));
  live.sendFree(action);
  expect(live.room.value).toMatchObject({ frame: { view: { seconds: 0 } } });
  expect(commands()).toEqual([{ type: "sync" }]);
});

it("等待同步消耗原窗余时，同版重投不续期，新窗可正常操作", async () => {
  vi.useFakeTimers();
  const live = useRoom(vi.fn(), true, "four");
  const { push, ack, commands } = await attach(live);
  push(sample(800));
  vi.advanceTimersByTime(150);
  ack(null, { ok: true, room: sample(800) });
  expect(live.room.value).toMatchObject({ frame: { clock: { now: 950, deadline: 1000 } } });
  vi.advanceTimersByTime(50);
  live.sendFree(action);
  expect(commands()).toEqual([{ type: "sync" }]);
  push(sample(800));
  expect(live.room.value).toMatchObject({ frame: { view: { seconds: 0 } } });
  const stale = sample(800);
  push({
    ...stale,
    version: 13,
    stateVersion: 11,
    frame: { ...stale.frame, clock: { ...stale.frame.clock, version: 11 } },
  });
  live.sendFree({ ...action, expectedVersion: 11 });
  expect(commands()).toEqual([{ type: "sync" }]);
  const next = sample(800);
  push({
    ...next,
    version: 14,
    stateVersion: 12,
    frame: {
      ...next.frame,
      view: { ...next.frame.view, now: 1000 },
      clock: { version: 12, now: 1000, deadline: 1200 },
    },
  });
  const current = { ...action, expectedVersion: 12 };
  live.sendFree(current);
  expect(commands()).toEqual([{ type: "sync" }, current]);
});

it("先到帧不能代替有效在局回执，拒绝、超时、空席和终局不开放原席", async () => {
  for (const reply of [
    undefined,
    { ok: false, code: "UNAUTHORIZED" },
    { ok: true, room: null },
    { ok: true, room: finished },
    { ok: true, room: { ...playing, self: 0 } },
  ]) {
    const recheck = vi.fn();
    const live = useRoom(recheck, true, "x1");
    const { ack, push, seen, commands } = await attach(live);
    push(playing);
    ack(reply ? null : Error("超时"), reply);
    expect(seen).toEqual([]);
    expect(live.offline.value).toBe(true);
    expect(recheck).toHaveBeenCalledTimes(reply?.ok === false ? 1 : 0);
    expect(commands()).toEqual([{ type: "sync" }]);
  }
});

it("重新连接清空先到帧，旧连接的推送与回执不能改写新连接", async () => {
  const live = useRoom(vi.fn(), true, "x1");
  const old = await attach(live);
  old.push(finished);
  live.stop();
  const current = await attach(live);
  old.connected();
  old.push(null);
  old.ack(null, { ok: true, room: playing });
  expect(live.pending.value).toBe(true);
  current.ack(null, { ok: true, room: playing });
  expect(current.seen).toEqual([playing]);
  old.push(finished);
  expect(live.room.value).toEqual(playing);
  expect(current.commands()).toEqual([{ type: "sync" }]);
});

it("在局同步后换代即收回原席，迟到的原代帧不能再次开放", async () => {
  const live = useRoom(vi.fn(), true, "x1");
  const { ack, push, commands } = await attach(live);
  ack(null, { ok: true, room: playing });
  expect(live.room.value).toEqual(playing);
  push({ ...finished, epoch: 5 });
  push(playing);
  expect(live.room.value).toBeNull();
  expect(live.offline.value).toBe(true);
  expect(commands()).toEqual([{ type: "sync" }]);
});

it.each(["d1", "m1", "m2"] as const)("%s 的本人在局手牌不得在先到终局后短暂显示", async (game) => {
  const live = useRoom(vi.fn(), true, game);
  const { ack, push, seen, commands } = await attach(live);
  const common = { gameId: "g", viewerSeat: 1, busy: false, seconds: 10, version: 10, actor: 0 };
  const members = roster.slice(0, game === "d1" ? 3 : 4);
  const tiles = {
    ...common,
    stage: "turn" as const,
    remaining: 30,
    counts: [14, 13, 13, 13],
    river: [],
    offer: null,
    mine: { hand: { concealed: [1, 2, 3] } },
  };
  const frame: Extract<FreeRoom, { phase: "playing" }>["frame"] =
    game === "d1"
      ? {
          game,
          epoch: 4,
          view: {
            ...common,
            phase: "play",
            landlord: 0,
            bottom: null,
            counts: [20, 17, 17],
            table: null,
            multipliers: [],
            self: { seat: 1, hand: [1, 2, 3], choice: null },
          },
        }
      : game === "m1"
        ? { game, epoch: 4, view: { ...tiles, variant: "大众麻将" } }
        : { game, epoch: 4, view: { ...tiles, variant: "四川麻将" } };
  const prior = { ...playing, game, members, frame } satisfies FreeRoom;
  const end = { ...finished, game, members } satisfies FreeRoom;
  push(end);
  expect(seen).toEqual([]);
  ack(null, { ok: true, room: prior });
  expect(seen).toEqual([end]);
  expect(commands()).toEqual([{ type: "sync" }]);
});

it("同步确认后只发送一次同局同版动作，终局之后的旧回执不能覆盖结果", async () => {
  const live = useRoom(vi.fn(), true, "x1");
  const { ack, push, commands, replyToSecond } = await attach(live);
  ack(null, { ok: true, room: playing });
  live.sendFree({ ...action, gameId: "another" });
  live.sendFree({ ...action, roomId: "another" });
  live.sendFree({ ...action, expectedVersion: 9 });
  expect(commands()).toEqual([{ type: "sync" }]);
  live.sendFree(action);
  live.sendFree(action);
  push(finished);
  replyToSecond(playing);
  expect(live.room.value).toEqual(finished);
  expect(live.pending.value).toBe(false);
  expect(commands()).toEqual([{ type: "sync" }, action]);
});

it("同版在局帧以同步回执为准，但已收到的同局终局不能回退为在局", async () => {
  const live = useRoom(vi.fn(), true, "x1");
  const { push, ack, seen } = await attach(live);
  push({ ...playing, frame: { ...playing.frame, view: { ...playing.frame.view, seconds: 30 } } });
  ack(null, { ok: true, room: playing });
  expect(seen).toEqual([playing]);
  live.stop();
  const next = await attach(live);
  next.push(finished);
  next.ack(null, { ok: true, room: { ...playing, version: 15 } });
  expect(next.seen).toEqual([finished]);
});

const catalog = ["d1", "x1", "m1", "m2"].map((game) => ({
  game,
  mode: "free",
  preset: "standard",
  label: "标准",
}));

const sixCatalog = [...catalog, ...["fuse", "fog"].map((game) => ({ ...catalog[0], game }))];

it("观战只采纳已确认的公开帧，断线重连和新局不转为原席，退出无离座写入", async () => {
  vi.useFakeTimers();
  const recheck = vi.fn();
  const live = useRoom(recheck, false, "six");
  const first = await attach(live);
  const view = {
    red: 1,
    turn: "red",
    check: false,
    board: playing.frame.view.board,
    clocks: { red: 20000, black: 20000 },
    line: [],
    seconds: 20,
    ruling: null,
    result: null,
  };
  const packet = {
    game: "x1",
    self: null,
    phase: "playing",
    frame: { game: "x1", view, clock: { now: 0, deadline: 20000 } },
  };
  const reading = { packet, epoch: 1, version: 1 };
  const sync = {
    ok: true,
    scope: "full",
    viaDiscord: true,
    offers: sixCatalog,
    room: null,
    watch: reading,
  };
  first.observe(reading);
  expect(live.watching.value).toBeNull();
  first.ack(null, sync);
  expect(live.watching.value).toEqual(reading);
  expect(live.room.value).toBeNull();
  first.observe({ ...reading, version: 3, epoch: 2 });
  first.observe({ ...reading, version: 2 });
  expect(live.watching.value?.epoch).toBe(2);
  live.sendFree(action);
  expect(first.commands()).toEqual([{ type: "sync" }]);
  const stream = live.epoch.value;
  first.lose();
  expect(live.watching.value?.epoch).toBe(2);
  const next = await attach(live, () => vi.advanceTimersByTimeAsync(1000));
  next.ack(null, sync);
  expect(live.watching.value).toEqual(reading);
  expect(live.epoch.value).toBeGreaterThan(stream);
  live.sendFree({ type: "watchExit" });
  next.reply(1, { ok: true, room: null });
  next.observe({ ...reading, version: 4 });
  expect(live.watching.value).toBeNull();
  expect(next.commands()).toEqual([{ type: "sync" }, { type: "watchExit" }]);
  expect(recheck).not.toHaveBeenCalled();
  live.stop();
});

it("六款页面重连四款服务时保留原局，只采用完整的首发目录", async () => {
  vi.useFakeTimers();
  const recheck = vi.fn();
  const live = useRoom(recheck, false, "six");
  const first = await attach(live);
  first.ack(null, { ok: true, scope: "full", offers: sixCatalog, room: playing });
  expect(live.offers.value).toEqual(sixCatalog);
  first.lose();
  const returned = await attach(live, () => vi.advanceTimersByTimeAsync(1000));
  returned.ack(null, { ok: true, scope: "full", offers: catalog, room: playing });
  expect(returned.commands()).toEqual([{ type: "sync" }]);
  expect(recheck).not.toHaveBeenCalled();
  expect(live.offline.value).toBe(false);
  expect(live.room.value?.gameId).toBe(playing.gameId);
  expect(live.offers.value).toEqual(catalog);
  expect(io.mock.calls.at(-1)?.[0].auth.catalog).toBe("six");
  live.stop();
  for (const offers of [sixCatalog.slice(0, 5), [sixCatalog[4], ...catalog.slice(1)]]) {
    const bad = await attach(live);
    bad.ack(null, { ok: true, scope: "full", offers, room: playing });
    expect(live.offline.value).toBe(true);
    expect(live.offers.value).toEqual([]);
  }
});

it("工坊低号席离开后，原房再开重排席位，前一轮被拒不影响新局短断恢复", async () => {
  vi.useFakeTimers();
  const live = useRoom(vi.fn(), false, "six");
  const first = await attach(live);
  const offers = sixCatalog;
  const old = {
    ...finished,
    game: "fuse",
    self: 1,
    host: 1,
    members: roster.slice(1, 3).map((m) => ({ ...m, ready: m.seat === 2 })),
    partyResult: { winner: 1, paint: null },
  } as const satisfies FreeRoom;
  const sync = { ok: true, scope: "full", offers, room: old };
  first.ack(null, sync);
  const again = {
    type: "again",
    gameId: old.gameId,
    roomId: old.roomId,
    readyEpoch: old.readyEpoch,
  } as const;
  live.sendFree({ ...again, actionId: "first" });
  first.reply(1, { ok: false, code: "ROOM_UNAVAILABLE" });
  first.reply(2, sync);
  live.sendFree({ ...again, actionId: "retry" });
  const members = old.members.map((p, i) => ({ ...p, seat: i as 0 | 1, ready: false }));
  const epoch = old.epoch + 1;
  const next = {
    ...base,
    game: "fuse",
    self: 0,
    host: 0,
    members,
    epoch,
    gameId: "new",
    version: old.version + 1,
    readyEpoch: old.readyEpoch + 1,
    phase: "playing",
    stateVersion: 1,
    frame: {
      game: "fuse",
      epoch,
      clock: { now: 1000, deadline: 31000, version: 1 },
      seats: members.map((p) => ({ name: p.displayName, offline: false })),
      view: {
        gameId: "new",
        ruleVersion: "fuse-round-1",
        baseVersion: 1,
        phase: "act",
        stage: "turn",
        direction: 1,
        remaining: 8,
        bombs: 1,
        actor: 0,
        deadline: 31000,
        turn: { seat: 0, kind: "normal", extraBySeat: [0, 0] },
        players: members.map(({ seat }) => ({ seat, count: 1, out: null, offline: false })),
        self: {
          seat: 0,
          hand: [{ kind: "defuse", id: 1 }],
          actions: [{ type: "draw" }],
          peek: null,
          prediction: null,
        },
      },
    },
  } as const satisfies FreeRoom;
  first.reply(3, { ok: true, room: next });
  expect(live.room.value).toMatchObject({ gameId: "new", self: 0 });
  first.lose();
  expect(live.error.value).toContain("同步原局");
  const second = await attach(live, () => vi.advanceTimersByTimeAsync(1000));
  second.ack(null, { ...sync, room: next });
  expect(second.commands()).toEqual([{ type: "sync" }]);
  expect(live.room.value).toMatchObject({ gameId: "new", self: 0 });
  live.stop();
});

async function clubHtml(live: ReturnType<typeof useRoom>) {
  vi.stubGlobal("document", new EventTarget());
  vi.stubGlobal(
    "window",
    Object.assign(new EventTarget(), { setInterval, clearInterval, setTimeout, clearTimeout }),
  );
  const app = createSSRApp(() => h(LiveClub, { user: { displayName: "测试席", avatarUrl: null } }));
  app.provide(freeSessionKey, () => live);
  return (await renderToString(app)).replaceAll(/<!--.*?-->/g, "");
}

it.each(["waiting", "playing", "finished"] as const)(
  "%s 短断时保留当前视图并锁住操作，自动连回原席，不受本手截止限制",
  async (stage) => {
    vi.useFakeTimers();
    const recheck = vi.fn();
    const live = useRoom(recheck, false, "four");
    const first = await attach(live);
    const room =
      stage === "playing"
        ? playing
        : stage === "finished"
          ? finished
          : { ...base, phase: "waiting" as const, version: 3, gameId: null, locator: null };
    const frame = { ok: true, scope: "full", viaDiscord: true, offers: catalog, room };
    first.ack(null, frame);
    vi.advanceTimersByTime(19999);
    first.lose();
    expect(live.offline.value).toBe(true);
    expect(live.room.value).toEqual(room);
    live.sendFree(action);
    expect(first.commands()).toEqual([{ type: "sync" }]);
    const next = await attach(live, () => vi.advanceTimersByTimeAsync(1000));
    const actual = stage === "playing" ? finished : room;
    next.ack(null, { ...frame, room: actual });
    expect(live.offline.value).toBe(false);
    expect(live.room.value).toEqual(actual);
    expect(recheck).not.toHaveBeenCalled();
    expect(io.mock.calls[1]?.[0].auth).not.toHaveProperty("takeover");
    live.stop();
  },
);

it("落子回执丢失后只读权威状态，重连超过两档仍继续且可正常停止", async () => {
  vi.useFakeTimers();
  const check = vi.fn();
  const live = useRoom(check, false, "four");
  const first = await attach(live);
  const frame = { ok: true, scope: "full", offers: catalog, room: playing };
  first.ack(null, frame);
  live.sendFree(action);
  first.lose();
  expect(live.uncertain.value).toBe(false);
  expect(live.offline.value).toBe(true);
  expect(live.room.value).toEqual(playing);
  for (const ms of [1000, 2500, 5000]) {
    const next = await attach(live, () => vi.advanceTimersByTimeAsync(ms));
    next.lose();
  }
  const last = await attach(live, () => vi.advanceTimersByTimeAsync(10000));
  last.ack(null, { ...frame, room: finished });
  first.reply(1, { ok: true, room: playing });
  expect(live.offline.value).toBe(false);
  expect(live.room.value).toEqual(finished);
  expect(first.commands()).toEqual([{ type: "sync" }, action]);
  expect(last.commands()).toEqual([{ type: "sync" }]);
  expect(check).not.toHaveBeenCalled();
  expect(renew).not.toHaveBeenCalled();
  live.stop();
  expect(vi.getTimerCount()).toBe(0);
});

it.each(["four", "six"] as const)(
  "好友版 %s 只信同步，先到空帧不闪建房，普通版恢复入口",
  async (mode) => {
    const origin = "https://game.example.invalid";
    const assign = vi.fn();
    vi.stubGlobal("location", { origin, assign });
    const live = useRoom(vi.fn(), false, mode);
    const first = await attach(live);
    first.push(null);
    expect(await clubHtml(live)).not.toMatch(/创建房间|加入房间|\/游戏 创建/);
    const sync = {
      ok: true,
      scope: "full",
      offers: mode === "six" ? sixCatalog : catalog,
      room: null,
    };
    first.ack(null, { ...sync, viaDiscord: true });
    const page = await clubHtml(live);
    expect(page).toContain("中国象棋");
    if (mode === "six") for (const name of ["骗子酒馆", "炸弹猫"]) expect(page).toContain(name);
    expect(page).toContain("个人资料");
    expect(page).not.toMatch(/创建房间|加入房间|选择中国象棋|暂未开放/);
    for (const command of ["创建", "邀请", "加入"]) expect(page).toContain(`/游戏 ${command}`);
    live.sendFree({
      type: "create",
      game: "x1",
      mode: "free",
      preset: "standard",
      actionId: "stale",
    });
    const oldDialog = { kind: "join", link: origin + "/invite#locator=" + "a".repeat(43) } as const;
    live.send(oldDialog);
    expect(assign).not.toHaveBeenCalled();
    expect(first.commands()).toEqual([{ type: "sync" }]);
    live.stop();
    const next = await attach(live);
    expect(await clubHtml(live)).not.toContain("创建房间");
    next.ack(null, sync);
    const normal = await clubHtml(live);
    expect(normal).toContain("中国象棋创建房间");
    expect(normal).toContain("加入房间");
    expect(normal).not.toContain("/游戏 创建");
    live.send(oldDialog);
    expect(assign).toHaveBeenCalledTimes(1);
    live.stop();
  },
);

it("好友版房主查座回原房，等待与再开不分享个人入口，无标记时保留原链接", async () => {
  vi.stubGlobal("location", { origin: "https://game.example.invalid" });
  const live = useRoom(vi.fn(), false, "four");
  const { ack, push, commands, reply } = await attach(live);
  const members = roster.slice(0, 1).map((m) => ({ ...m, ready: false }));
  const waiting = {
    ...base,
    phase: "waiting",
    self: 0,
    gameId: null,
    version: 1,
    members,
    locator: null,
  } as const satisfies FreeRoom;
  const sync = { ok: true, scope: "full", offers: catalog };
  ack(null, { ...sync, viaDiscord: true, room: waiting });
  const page = await clubHtml(live);
  expect(page).toContain("邀请好友");
  expect(page).not.toMatch(/复制邀请链接|分享邀请链接|#locator=/);
  const linked = { ...waiting, version: 2, locator: "a".repeat(24) };
  push(linked);
  expect(await clubHtml(live)).not.toContain("#locator=");
  (await confirmation(live, "准备", false))();
  expect(commands()).toEqual([
    { type: "sync" },
    expect.objectContaining({ type: "ready", ready: true, roomId: base.roomId }),
  ]);
  reply(1, { ok: true, room: linked });
  push({ ...finished, self: 0, members });
  const outcome = await clubHtml(live);
  expect(outcome).toContain("再来一局");
  expect(outcome).toContain("邀请好友");
  expect(outcome).not.toContain("新邀请链接");
  live.stop();
  const next = await attach(live);
  next.ack(null, { ...sync, room: linked });
  const normal = await clubHtml(live);
  expect(normal).toContain("复制邀请链接");
  expect(normal).toContain("#locator=");
  expect(normal).not.toContain("邀请好友");
  live.stop();
});

it("象棋对手掉线时提示棋钟继续，结算后只在空出座位时提示换邀请", async () => {
  const live = useRoom(vi.fn(), false, "four");
  const { ack, push, commands } = await attach(live);
  const members = base.members.map((m) => ({ ...m, online: m.seat === base.self, ready: false }));
  const seats = members.map((m) => ({ name: m.displayName, offline: !m.online }));
  const frame = { ...playing.frame, view: { ...playing.frame.view, seats } };
  ack(null, { ok: true, scope: "full", offers: catalog, room: { ...playing, members, frame } });
  const table = await clubHtml(live);
  expect(table).toMatch(/class="v-away"[^>]*>离线/);
  expect(table).toContain("对手离线 · 棋钟继续");
  push({ ...playing, version: playing.version + 1 });
  expect(await clubHtml(live)).not.toContain("棋钟继续");
  push({ ...finished, members });
  expect(await clubHtml(live)).not.toContain("新邀请链接");
  push({
    ...finished,
    host: base.self,
    members: members.filter((m) => m.online),
    readyEpoch: finished.readyEpoch + 1,
    version: finished.version + 1,
  });
  const page = await clubHtml(live);
  expect(page).toContain("对手已离席");
  expect(page).toContain("新邀请链接");
  expect(commands()).toEqual([{ type: "sync" }]);
  (await confirmation(live, "再来一局", false))();
  expect(commands()[1]).toMatchObject({ type: "again", readyEpoch: finished.readyEpoch + 1 });
  live.stop();
});

function limitHandshake(seconds: number) {
  const handlers = new Map<string, (value?: unknown) => void>();
  const limited = Object.assign(Error("未授权"), {
    data: { code: "RATE_LIMITED", retryAfterSeconds: seconds },
  });
  const client = {
    on: (name: string, fn: (value?: unknown) => void) => handlers.set(name, fn),
    connect: () => handlers.get("connect_error")?.(limited),
    removeAllListeners: () => client,
    disconnect: vi.fn(),
  };
  io.mockReturnValueOnce(client);
  return client;
}

it("首次握手受限按服务端时限自动同步，不提前查本人、不接管", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("window", globalThis);
  const recheck = vi.fn();
  const client = limitHandshake(262);
  const live = useRoom(recheck, false, "four");
  await live.start();
  expect(client.disconnect).toHaveBeenCalledOnce();
  expect(live.offline.value).toBe(true);
  expect(live.scope.value).toBeNull();
  expect(live.offers.value).toEqual([]);
  expect(live.identityWait.value).toBe(262);
  const waiting = await clubHtml(live);
  expect(waiting).toContain("自动重连");
  expect(waiting).toMatch(/role="timer"[^>]*>262 秒<\/span>/);
  expect(waiting).not.toMatch(/请点击|重新同步|已登录|保留座位/);
  await vi.advanceTimersByTimeAsync(261999);
  expect(await clubHtml(live)).toMatch(/role="timer"[^>]*>1 秒<\/span>/);
  live.foreground(true);
  await live.start();
  expect(io).toHaveBeenCalledOnce();
  const next = await attach(live, () => vi.advanceTimersByTimeAsync(1));
  expect(io.mock.calls[1]?.[0].auth).not.toHaveProperty("takeover");
  next.ack(null, { ok: true, scope: "full", offers: catalog, room: null });
  expect(live.identityWait.value).toBe(0);
  expect(live.offline.value).toBe(false);
  expect(next.commands()).toEqual([{ type: "sync" }]);
  expect(recheck).not.toHaveBeenCalled();
  next.lose();
  expect(await clubHtml(live)).not.toMatch(/等待已结束|重复授权|role="timer"/);
  live.stop();
});

it("断线后握手限流保留原局，卡在回执前时继续查同一操作且不补交", async () => {
  vi.useFakeTimers();
  const recheck = vi.fn();
  const live = useRoom(recheck, false, "six");
  const first = await attach(live);
  const state = { ok: true, scope: "full", offers: sixCatalog, viaDiscord: true, room: playing };
  first.ack(null, state);
  const start = live.epoch.value;
  live.sendFree(action);
  first.lose();
  limitHandshake(5);
  await vi.advanceTimersToNextTimerAsync();
  expect(live.reconnecting.value).toBe(true);
  expect(live.room.value).toEqual(playing);
  expect(live.epoch.value).toBe(start);
  expect(io.mock.calls[1]?.[0].auth.receipt).toBe(action.actionId);
  expect(recheck).not.toHaveBeenCalled();
  live.foreground(true);
  expect(io).toHaveBeenCalledTimes(2);
  limitHandshake(1);
  await vi.advanceTimersByTimeAsync(5000);
  expect(io.mock.calls[2]?.[0].auth).toMatchObject({ receipt: action.actionId });
  await vi.advanceTimersByTimeAsync(999);
  expect(io).toHaveBeenCalledTimes(3);
  const throttled = await attach(live, () => vi.advanceTimersByTimeAsync(1));
  expect(io.mock.calls[3]?.[0].auth).toMatchObject({ receipt: action.actionId });
  throttled.ack(null, { ok: false, code: "RATE_LIMITED" });
  expect(live.room.value).toEqual(playing);
  expect(live.reconnecting.value).toBe(true);
  expect(live.epoch.value).toBe(start);
  const next = await attach(live, () => vi.advanceTimersToNextTimerAsync());
  expect(io.mock.calls[4]?.[0].auth).toMatchObject({ receipt: action.actionId });
  expect(io.mock.calls[4]?.[0].auth).not.toHaveProperty("takeover");
  next.ack(null, { ...state, room: finished, receipt: "confirmed" });
  expect(live.room.value).toEqual(finished);
  expect(next.commands()).toEqual([{ type: "sync" }]);
  expect(live.offline.value).toBe(false);
  expect(recheck).not.toHaveBeenCalled();
  live.stop();
});

it("切回前台的静默同步偶遇限流，不清空座位、不切断健康连接", async () => {
  vi.useFakeTimers();
  const recheck = vi.fn();
  const live = useRoom(recheck, false, "four");
  const first = await attach(live);
  const state = { ok: true, scope: "full", offers: catalog, room: playing };
  first.ack(null, state);
  live.background();
  await vi.advanceTimersByTimeAsync(1499);
  live.foreground();
  expect(first.commands()).toHaveLength(1);
  live.background();
  await vi.advanceTimersByTimeAsync(1500);
  live.foreground();
  live.foreground(true);
  expect(first.commands()).toHaveLength(2);
  first.reply(1, { ok: false, code: "RATE_LIMITED" });
  expect(live.room.value).toEqual(playing);
  expect(first.disconnect).not.toHaveBeenCalled();
  expect(live.offline.value).toBe(false);
  expect(recheck).not.toHaveBeenCalled();
  first.push(finished);
  expect(live.room.value).toEqual(finished);
  live.stop();
});

it("建房资格核验限流留在大厅，四桌共用等待期，届满只允许手动再试", async () => {
  vi.useFakeTimers();
  const recheck = vi.fn();
  const live = useRoom(recheck, false, "four");
  const { ack, commands, reply, disconnect } = await attach(live);
  ack(null, { ok: true, scope: "full", offers: catalog, room: null });
  const request = {
    type: "create",
    mode: "free",
    game: "x1",
    preset: "standard",
    actionId: crypto.randomUUID(),
  } as const;
  const first = live.openFree(request);
  reply(1, { ok: false, code: "RATE_LIMITED", retryAfterSeconds: 290 });
  expect(await first).toBe("declined");
  expect(live.identityWait.value).toBe(290);
  expect(live.offline.value).toBe(false);
  expect(live.offers.value).toEqual(catalog);
  expect(live.error.value).toBe("");
  expect(recheck).not.toHaveBeenCalled();
  expect(disconnect).not.toHaveBeenCalled();
  const lobby = await clubHtml(live);
  expect(lobby).not.toMatch(/身份核验暂缓|等待已结束|重新同步/);
  expect(lobby).toContain("290 秒后");
  expect(lobby).toContain("中国象棋");
  expect(lobby.match(/<button[^>]*aria-label="中国象棋创建房间"[^>]*>/)?.[0]).toContain("disabled");
  vi.advanceTimersByTime(289999);
  expect(live.identityWait.value).toBe(1);
  expect(await live.openFree({ ...request, game: "d1" })).toBe("declined");
  live.sendFree(request);
  vi.advanceTimersByTime(1);
  expect(live.identityWait.value).toBe(0);
  expect(commands()).toEqual([{ type: "sync" }, request]);
  const temporary = live.openFree({ ...request, actionId: crypto.randomUUID() });
  reply(2, { ok: false, code: "AUTH_UNAVAILABLE" });
  expect(await temporary).toBe("declined");
  expect(live.error.value).toContain("暂时无法核验");
  expect(live.identityWait.value).toBe(0);
  expect(live.offline.value).toBe(false);
  expect(recheck).not.toHaveBeenCalled();
  expect(commands()).toHaveLength(3);
  const again = live.openFree({ ...request, actionId: crypto.randomUUID() });
  reply(3, { ok: false, code: "UNAUTHORIZED" });
  expect(await again).toBe("unknown");
  expect(recheck).toHaveBeenCalledOnce();
  expect(disconnect).toHaveBeenCalledOnce();
});

it("身份限流后手动建房成功，保留新一局的短断同步且不补发建房", async () => {
  vi.useFakeTimers();
  const live = useRoom(vi.fn(), false, "four");
  const { ack, commands, reply, lose } = await attach(live);
  ack(null, { ok: true, scope: "full", offers: catalog, room: null });
  const open = () =>
    live.openFree({
      type: "create",
      mode: "free",
      game: "x1",
      preset: "standard",
      actionId: crypto.randomUUID(),
    });
  const before = open();
  reply(1, { ok: false, code: "RATE_LIMITED", retryAfterSeconds: 5 });
  expect(await before).toBe("declined");
  vi.advanceTimersByTime(5000);
  const after = open();
  reply(2, { ok: true, room: playing });
  expect(await after).toBe("opened");
  lose();
  expect(live.error.value).toContain("同步原局");
  expect(commands()).toHaveLength(3);
  expect(vi.getTimerCount()).toBe(1);
  live.stop();
  expect(vi.getTimerCount()).toBe(0);
});

it("普通房间限速不冒充身份核验等待，离开大厅取消计时", async () => {
  vi.useFakeTimers();
  const live = useRoom(vi.fn(), false, "four");
  const { ack, commands, reply } = await attach(live);
  ack(null, { ok: true, scope: "full", offers: catalog, room: null });
  const create = () =>
    live.openFree({
      type: "create",
      mode: "free",
      game: "x1",
      preset: "standard",
      actionId: crypto.randomUUID(),
    });
  for (const retryAfterSeconds of [undefined, -1, Number.POSITIVE_INFINITY, "300"]) {
    const attempt = create();
    reply(commands().length - 1, { ok: false, code: "RATE_LIMITED", retryAfterSeconds });
    expect(await attempt).toBe("declined");
    expect(live.identityWait.value).toBe(0);
    expect(live.error.value).toContain("频繁");
  }
  const attempt = create();
  reply(commands().length - 1, { ok: false, code: "RATE_LIMITED", retryAfterSeconds: 5 });
  expect(await attempt).toBe("declined");
  expect(live.identityWait.value).toBe(5);
  live.stop();
  expect(live.identityWait.value).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});

// 渲染正式大厅和房间，通过唯一主按钮的组件事件确认，不另造 ready/again 发送逻辑。
async function confirmation(
  live: ReturnType<typeof useRoom>,
  label: string,
  busy: boolean,
  disabled = busy,
) {
  const app = createSSRApp(() => h(LiveClub, { user: { displayName: "末席", avatarUrl: null } }));
  app.provide(freeSessionKey, () => live);
  const presses: (() => void)[] = [];
  app.mixin({
    created() {
      if ("variant" in this.$props && this.$props.variant === "primary") {
        presses.push(() => this.$emit("click"));
      }
    },
  });
  const html = (await renderToString(app)).replaceAll(/<!--.*?-->/g, "");
  const button = html.match(new RegExp(`<button\\b([^>]*)>\\s*${label}\\s*</button>`))?.[1];
  const [press] = presses;
  if (!button || !press || presses.length !== 1) throw Error("未找到唯一的房间确认按钮");
  expect(button).toContain("game-button primary");
  expect(button).toContain(`aria-busy="${busy}"`);
  expect(button.includes("disabled")).toBe(disabled);
  return press;
}

it.each(["首次同步", "操作"])("本人换签穿过%s，只在原连接补读一次，不重发操作", async (step) => {
  const recheck = vi.fn();
  const live = useRoom(recheck, false, "four");
  const client = await attach(live);
  const frame = { ok: true, room: playing, offers: catalog, scope: "full" };
  const rejected = vi.fn();
  const sync = { type: "sync" };
  const acting = step === "操作";
  if (acting) {
    client.ack(null, frame);
    live.sendFree(action, rejected);
  }
  const index = acting ? 1 : 0;
  client.reply(index, { ok: false, code: "SESSION_CHANGED" });
  expect(client.commands()).toEqual(acting ? [sync, action, sync] : [sync, sync]);
  client.reply(index, { ok: false, code: "UNAUTHORIZED" });
  client.reply(index + 1, frame);
  expect(live.room.value?.gameId).toBe(playing.gameId);
  expect(live.offline.value).toBe(false);
  expect(rejected).not.toHaveBeenCalled();
  expect(client.disconnect).not.toHaveBeenCalled();
  expect(recheck).not.toHaveBeenCalled();
  live.stop();
});

it("只有已受理操作的续期提示会触发本人读取，不重发或切换房间", async () => {
  const recheck = vi.fn();
  const live = useRoom(recheck, false, "four");
  const client = await attach(live);
  const frame = { ok: true, room: playing, offers: catalog, scope: "full", renew: true };
  client.ack(null, frame);
  expect(renew).not.toHaveBeenCalled();
  live.sendFree(action);
  client.reply(1, frame);
  client.reply(1, frame);
  expect(renew).toHaveBeenCalledTimes(1);
  expect(client.commands()).toEqual([{ type: "sync" }, action]);
  expect(recheck).not.toHaveBeenCalled();
  live.stop();
});

it("未开局提示不跨房、局、准备轮次或离席，迟到推送不得换回旧桌", async () => {
  for (const next of [
    { ...finished, roomId: "other" },
    { ...finished, gameId: "other" },
    { ...finished, readyEpoch: finished.readyEpoch + 1 },
    {
      ...playing,
      epoch: 5,
      gameId: "new",
      frame: { ...playing.frame, epoch: 5, view: { ...playing.frame.view, gameId: "new" } },
    },
    null,
  ]) {
    const live = useRoom(vi.fn(), false, "four");
    const { ack, push, commands } = await attach(live);
    const room = next && { ...next, version: finished.version + 1 };
    push(finished, "START_PENDING");
    push(room);
    ack(null, { ok: true, scope: "full", offers: catalog, room });
    push(finished, "START_PENDING");
    expect(live.room.value).toEqual(room);
    expect(live.error.value).toBe("");
    expect(commands()).toEqual([{ type: "sync" }]);
    live.stop();
  }
});

for (const type of ["ready", "again"] as const) {
  it.each(["首次同步", "本人回执", "换签补读"] as const)(
    `四桌 ${type} 等待%s时收到旁席未开局提示，收尾只显示同轮通用文案`,
    async (path) => {
      const live = useRoom(vi.fn(), false, "four");
      const { ack, push, reply, commands } = await attach(live);
      const room: FreeRoom =
        type === "ready"
          ? { ...base, phase: "waiting", gameId: null, locator: null, version: 3 }
          : finished;
      const members = room.members.map((m) => ({ ...m, ready: m.seat === room.self }));
      const mine = { ...room, members, version: room.version + 1 };
      const frame = { ok: true, scope: "full", offers: catalog };
      const expected: (FreeRequest | { type: "sync" })[] = [{ type: "sync" }];
      if (path !== "首次同步") {
        const reset = members.map((m) => ({ ...m, ready: false }));
        ack(null, { ...frame, room: { ...room, members: reset } });
        const key = { roomId: room.roomId, gameId: room.gameId, readyEpoch: room.readyEpoch };
        const request: FreeRequest =
          type === "ready"
            ? { ...key, type, ready: true, actionId: "mine" }
            : { ...key, type, actionId: "mine" };
        live.sendFree(request);
        expected.push(request);
      }
      push(mine, "START_PENDING");
      const latest = { ...mine, version: mine.version + 1 };
      push(latest);
      expect(live.pending.value).toBe(true);
      expect(live.error.value).toBe("");
      if (path === "首次同步") expect(live.room.value).toBeNull();
      if (path === "换签补读") {
        reply(1, { ok: false, code: "SESSION_CHANGED" });
        expected.push({ type: "sync" });
      }
      const result = path === "本人回执" ? { ok: true, room: mine } : { ...frame, room: mine };
      reply(expected.length - 1, result);
      expect(live.pending.value).toBe(false);
      expect(live.room.value?.version).toBe(mine.version + 1);
      expect(live.error.value).toBe("暂时无法开局，请核对准备状态后再试。");
      const notice = live.error.value;
      push(structuredClone(latest));
      expect(live.error.value).toBe(notice);
      expect(await clubHtml(live)).toContain(live.error.value);
      push({ ...latest, version: latest.version + 1 });
      expect(live.error.value).toBe("");
      expect(commands()).toEqual(expected);
      live.stop();
    },
  );

  it.each(["本人末位", "旁席末位", "确认超时", "未决断线"] as const)(
    `四桌 ${type} 遇旁席拒绝后只恢复已确认的新局 · %s`,
    async (path) => {
      vi.useFakeTimers();
      const recheck = vi.fn();
      const live = useRoom(recheck, false, "four");
      const first = await attach(live);
      const members = base.members.map((m) => ({ ...m, ready: m.seat !== base.self }));
      const room: FreeRoom =
        type === "ready"
          ? { ...base, members, phase: "waiting", version: 3, gameId: null, locator: null }
          : { ...finished, members };
      const frame = { ok: true, scope: "full", offers: catalog, room };
      first.ack(null, frame);
      first.push(room, "START_PENDING");
      expect(live.error.value).toContain("暂时无法开局");
      expect(first.commands()).toEqual([{ type: "sync" }]);
      const { roomId, gameId, readyEpoch, self, version } = room;
      const key = { roomId, gameId, readyEpoch };
      const confirm = (actionId: string): FreeRequest =>
        type === "ready" ? { ...key, type, ready: true, actionId } : { ...key, type, actionId };
      const request = confirm("first");
      const sync = { type: "sync" };
      live.sendFree(request);
      expect(live.error.value).toBe("");
      first.reply(1, { ok: false, code: "ROOM_UNAVAILABLE" });
      const reset = members.map((m) => ({ ...m, ready: false }));
      const peerLast = path === "旁席末位";
      const current = peerLast
        ? { ...room, members: reset, version: version + 1, readyEpoch: readyEpoch + 1 }
        : room;
      first.reply(2, { ...frame, room: current });
      expect(live.error.value).toContain("暂时无法开局");
      const retry = { ...confirm("retry"), readyEpoch: current.readyEpoch };
      expect(first.commands()).toEqual([sync, request, sync]);
      live.sendFree(retry);
      const epoch = room.epoch + 1;
      const next = {
        ...playing,
        epoch,
        gameId: "new",
        readyEpoch: current.readyEpoch + 1,
        members: reset,
        version: version + 3,
        stateVersion: 1,
        frame: { ...playing.frame, epoch, view: { ...playing.frame.view, gameId: "new" } },
      } satisfies FreeRoom;
      if (path === "确认超时" || path === "未决断线") {
        first.withhold(3);
        first.push(next);
        vi.advanceTimersByTime(7999);
        expect(live.pending.value).toBe(true);
        expect(live.uncertain.value).toBe(false);
        if (path === "未决断线") first.lose();
        vi.advanceTimersByTime(1);
        expect(live.offline.value).toBe(true);
        expect(live.room.value).toMatchObject({ roomId, gameId: "new", epoch, self });
        const resumed = await attach(live, () => vi.advanceTimersByTimeAsync(1000));
        first.reply(3, { ok: true, room: null });
        expect(live.pending.value).toBe(true);
        resumed.ack(null, { ...frame, room: next });
        expect(resumed.commands()).toEqual([sync]);
        expect(live.room.value).toMatchObject({ roomId, gameId: "new", epoch, self });
        expect(live.offline.value).toBe(false);
        expect(io.mock.calls[1]?.[0].auth).not.toHaveProperty("takeover");
      } else {
        if (peerLast) {
          const mine = reset.map((m) => ({ ...m, ready: m.seat === self }));
          first.reply(3, { ok: true, room: { ...current, members: mine, version: version + 2 } });
          first.push(next);
        } else first.reply(3, { ok: true, room: next });
        expect(live.room.value).toEqual(next);
        first.lose();
        expect(live.error.value).toContain("同步原局");
        const resumed = await attach(live, () => vi.advanceTimersByTimeAsync(1000));
        expect(io.mock.calls[1]?.[0].auth).not.toHaveProperty("takeover");
        first.reply(3, { ok: true, room: null });
        expect(live.pending.value).toBe(true);
        resumed.ack(null, { ...frame, room: next });
        first.reply(1, { ok: false, code: "UNAUTHORIZED" });
        expect(live.room.value).toMatchObject({ roomId, gameId: "new", epoch, self });
        expect(live.offline.value).toBe(false);
        expect(resumed.commands()).toEqual([sync]);
      }
      expect(first.commands()).toEqual([sync, request, sync, retry]);
      expect(recheck).not.toHaveBeenCalled();
      live.stop();
    },
  );

  it(`四桌 ${type} 本人限流留在原处，满秒后仅接受手动确认`, async () => {
    vi.useFakeTimers();
    const recheck = vi.fn();
    const live = useRoom(recheck, false, "four");
    const { ack, push, reply, commands, disconnect } = await attach(live);
    const members = base.members.map((m) => ({ ...m, ready: m.seat !== base.host }));
    const room: FreeRoom =
      type === "ready"
        ? {
            ...base,
            self: 0,
            members: members.slice(0, 1),
            phase: "waiting",
            version: 1,
            gameId: null,
            locator: null,
          }
        : { ...finished, self: 0, members };
    ack(null, { ok: true, scope: "full", offers: catalog, room });
    const label = type === "ready" ? "准备" : "再来一局";
    expect(await clubHtml(live)).toContain(type === "ready" ? "已入座 1 / 2" : "对局结束");
    const press = await confirmation(live, label, false);
    press();
    reply(1, { ok: false, code: "RATE_LIMITED", retryAfterSeconds: 287 });
    const html = await clubHtml(live);
    expect(html).toContain("Discord 身份核验暂缓");
    expect(html).toMatch(/<span\b[^>]*role="timer"[^>]*>287 秒<\/span>/);
    expect(html).toContain(`手动点击“${label}”`);
    expect(html).not.toMatch(/重新同步|重试建房|请求过于频繁/);
    expect(html).toMatch(/<button\b(?![^>]*disabled)[^>]*>\s*离开\s*<\/button>/);
    expect(live.identityWait.value).toBe(0);
    expect(live.offline.value).toBe(false);
    expect(disconnect).not.toHaveBeenCalled();
    press();
    vi.advanceTimersByTime(286999);
    push({ ...room, version: room.version + 1 });
    expect(await clubHtml(live)).toMatch(/<span\b[^>]*role="timer"[^>]*>1 秒<\/span>/);
    const blocked = await confirmation(live, label, false, true);
    blocked();
    vi.advanceTimersByTime(1);
    expect(commands()).toEqual([{ type: "sync" }, expect.objectContaining({ type })]);
    const retry = await confirmation(live, label, false);
    retry();
    reply(1, { ok: false, code: "RATE_LIMITED", retryAfterSeconds: 400 });
    retry();
    expect(commands()).toHaveLength(3);
    expect(commands()[2]).toMatchObject({ type, readyEpoch: room.readyEpoch });
    expect(commands()[2]).not.toEqual(commands()[1]);
    reply(2, { ok: false, code: "RATE_LIMITED" });
    const ordinary = await clubHtml(live);
    expect(ordinary).toContain("请求过于频繁");
    expect(ordinary).not.toContain("身份核验暂缓");
    await confirmation(live, label, false);
    expect(recheck).not.toHaveBeenCalled();
    live.stop();
  });

  it.each(["ROOM_UNAVAILABLE", "UNAUTHORIZED"] as const)(
    `四桌象棋末席 ${type} 收到 %s 时区分旁席变化和本人失效`,
    async (code) => {
      const members = base.members.map((m) => ({ ...m, ready: m.seat !== base.self }));
      const room: FreeRoom =
        type === "ready"
          ? { ...base, members, phase: "waiting", version: 3, gameId: null, locator: null }
          : { ...finished, members };
      const recheck = vi.fn();
      const live = useRoom(recheck, false, "four");
      const { ack, reply, commands, seen, disconnect } = await attach(live);
      vi.stubGlobal("window", Object.assign(new EventTarget(), { setTimeout, clearTimeout }));
      vi.stubGlobal("document", new EventTarget());
      const sync = { type: "sync" };
      const frame = { ok: true, scope: "full", offers: catalog, room };
      ack(null, frame);
      const label = type === "ready" ? "准备" : "再来一局";
      const press = await confirmation(live, label, false);
      const request = {
        type,
        roomId: room.roomId,
        gameId: room.gameId,
        readyEpoch: room.readyEpoch,
        actionId: expect.stringMatching(/\S/),
        ...(type === "ready" ? { ready: true } : {}),
      };
      press();
      press();
      expect(commands()).toEqual([sync, request]);
      await confirmation(live, label, true);
      reply(1, { ok: false, code });
      if (code === "UNAUTHORIZED") {
        reply(1, frame);
        press();
        expect(live.room.value).toBeNull();
        expect(live.scope.value).toBeNull();
        expect(live.offline.value).toBe(true);
        expect(live.pending.value).toBe(false);
        expect(disconnect).toHaveBeenCalledTimes(1);
        expect(recheck).toHaveBeenCalledTimes(1);
        expect(commands()).toEqual([sync, request]);
        return;
      }
      expect(live.sending.value).toBe("");
      expect(live.pending.value).toBe(true);
      await confirmation(live, label, true);
      press();
      expect(commands()).toEqual([sync, request, sync]);
      reply(2, structuredClone(frame));
      const retry = await confirmation(live, label, false);
      expect(live.pending.value).toBe(false);
      expect(live.offline.value).toBe(false);
      expect(live.uncertain.value).toBe(false);
      expect(live.scope.value).toBe("full");
      expect(seen).not.toContain(null);
      expect(disconnect).not.toHaveBeenCalled();
      expect(recheck).not.toHaveBeenCalled();
      expect(io).toHaveBeenCalledTimes(1);
      expect(commands()).toEqual([sync, request, sync]);
      retry();
      reply(1, { ok: false, code: "UNAUTHORIZED" });
      retry();
      expect(live.pending.value).toBe(true);
      expect(recheck).not.toHaveBeenCalled();
      expect(commands()).toEqual([sync, request, sync, request]);
      expect(commands()[3]).not.toEqual(commands()[1]);
      const epoch = room.epoch + 1;
      const next = {
        ...playing,
        epoch,
        gameId: "new",
        version: room.version + 1,
        stateVersion: 1,
        members: members.map((m) => ({ ...m, ready: false })),
        frame: { ...playing.frame, epoch, view: { ...playing.frame.view, gameId: "new" } },
      } satisfies FreeRoom;
      reply(3, { ok: true, room: next });
      expect(live.room.value).toEqual(next);
      expect(live.pending.value).toBe(false);
      expect(commands()).toHaveLength(4);
      live.stop();
    },
  );
}

it("新房先到在局推送，断线后仅自动查询，迟回不解锁新连接", async () => {
  vi.useFakeTimers();
  const recheck = vi.fn();
  const live = useRoom(recheck, false, "four");
  const first = await attach(live);
  const lobby = { ok: true, scope: "full", offers: catalog, room: null };
  first.ack(null, lobby);
  const create = {
    type: "create",
    mode: "free",
    game: "x1",
    preset: "standard",
    actionId: "new",
  } as const;
  const opening = live.openFree(create);
  const created = {
    ...playing,
    host: playing.self,
    members: playing.members.map((m) => ({ ...m, ready: false })),
  };
  first.push(created);
  expect(live.pending.value).toBe(true);
  first.lose();
  expect(await opening).toBe("unknown");
  expect(live.offline.value).toBe(true);
  expect(live.room.value).toEqual(created);
  const next = await attach(live, () => vi.advanceTimersByTimeAsync(1000));
  first.reply(1, { ok: true, room: created });
  expect(live.pending.value).toBe(true);
  expect(live.room.value).toEqual(created);
  next.ack(null, lobby);
  expect(live.room.value).toBeNull();
  first.reply(1, { ok: false, code: "UNAUTHORIZED" });
  expect(next.commands()).toEqual([{ type: "sync" }]);
  expect(first.commands()).toEqual([{ type: "sync" }, create]);
  expect(live.offline.value).toBe(false);
  expect(recheck).not.toHaveBeenCalled();
  live.stop();
});

it("准备限流不拦取消和离席，换轮丢弃旧回执，回大厅不限制建房", async () => {
  vi.useFakeTimers();
  const live = useRoom(vi.fn(), false, "four");
  const { ack, push, commands, reply } = await attach(live);
  const room = {
    ...base,
    phase: "waiting",
    gameId: null,
    locator: null,
    version: 4,
    members: base.members.map((m) => ({ ...m, ready: false })),
  } as const;
  ack(null, { ok: true, scope: "full", offers: catalog, room });
  const key = { roomId: room.roomId, gameId: null, readyEpoch: room.readyEpoch };
  const prepare = { ...key, type: "ready", ready: true } as const;
  const limited = { ok: false, code: "RATE_LIMITED", retryAfterSeconds: 60 };
  live.sendFree({ ...prepare, actionId: "a" });
  reply(1, limited);
  live.sendFree({ ...prepare, actionId: "b" });
  expect(commands()).toHaveLength(2);
  const members = room.members.map((m) => ({ ...m, ready: m.seat === room.self }));
  push({ ...room, members, version: 5 });
  live.sendFree({ ...prepare, ready: false, actionId: "cancel" });
  expect(commands()[2]).toMatchObject({ type: "ready", ready: false });
  reply(2, { ok: true, room: { ...room, version: 6 } });
  live.sendFree({ ...prepare, actionId: "c" });
  push({ ...room, readyEpoch: 3, version: 7 });
  reply(3, limited);
  expect(live.error.value).toBe("");
  live.sendFree({ ...prepare, readyEpoch: 3, actionId: "d" });
  reply(4, limited);
  live.sendFree({ type: "leave", roomId: room.roomId, gameId: null, actionId: "leave" });
  expect(commands()[5]).toMatchObject({ type: "leave" });
  reply(5, { ok: true, room: null });
  expect(vi.getTimerCount()).toBe(0);
  expect(await clubHtml(live)).not.toMatch(/身份核验暂缓|重试建房/);
  const opening = live.openFree({
    type: "create",
    mode: "free",
    game: "x1",
    preset: "standard",
    actionId: "new",
  });
  expect(commands()[6]).toMatchObject({ type: "create" });
  reply(6, { ok: true, room: { ...room, roomId: "new" } });
  expect(await opening).toBe("opened");
  live.stop();
});

it.each(["original", "full"] as const)(
  "%s 范围确认前不展示桌面，先到终局和空席均不复活",
  async (scope) => {
    for (const final of [finished, null]) {
      const live = useRoom(vi.fn(), false, "four");
      const { ack, push, seen, commands } = await attach(live);
      push(playing);
      push(final);
      push(playing);
      expect(seen).toEqual([]);
      expect(live.scope.value).toBeNull();
      expect(live.offers.value).toEqual([]);
      ack(null, { ok: true, scope, offers: catalog, room: playing });
      expect(seen).toEqual(final ? [finished] : []);
      expect(live.room.value).toEqual(final);
      const stopped = !final && scope === "original";
      expect(live.offline.value).toBe(stopped);
      expect(live.scope.value).toBe(stopped ? null : scope);
      expect(live.offers.value).toEqual(scope === "full" ? catalog : []);
      live.sendFree(action);
      expect(commands()).toEqual([{ type: "sync" }]);
      if (scope === "original") {
        live.sendFree({
          type: "again",
          roomId: "r",
          gameId: "g",
          readyEpoch: 2,
          actionId: "again",
        });
        expect(commands()).toEqual([{ type: "sync" }]);
      }
      live.stop();
    }
  },
);

it.each(["original", "full"] as const)(
  "%s 等待权限回执期间按收帧时刻计时，过期不发令",
  async (scope) => {
    vi.useFakeTimers();
    for (const [first, last, delay] of [
      [800, 800, 200],
      [1000, 800, 0],
      [800, 1000, 0],
    ] as const) {
      const live = useRoom(vi.fn(), false, "four");
      const { push, ack, seen, commands } = await attach(live);
      push(sample(first));
      vi.advanceTimersByTime(delay);
      expect(seen).toEqual([]);
      ack(null, { ok: true, scope, offers: catalog, room: sample(last) });
      expect(seen).toMatchObject([{ frame: { view: { seconds: 0 }, clock: { now: 1000 } } }]);
      push(sample(800));
      expect(live.room.value).toMatchObject({ frame: { view: { seconds: 0 } } });
      live.sendFree(action);
      expect(commands()).toEqual([{ type: "sync" }]);
      live.stop();
    }
  },
);

it("页面仅限原席时不因 full 扩权，连接内变更范围时收回桌面", async () => {
  const limited = useRoom(vi.fn(), true, "four");
  const first = await attach(limited);
  first.ack(null, { ok: true, scope: "full", offers: catalog, room: playing });
  expect(limited.scope.value).toBe("original");
  expect(limited.offers.value).toEqual([]);
  limited.stop();
  const live = useRoom(vi.fn(), false, "four");
  const { ack, replyToSecond, commands } = await attach(live);
  ack(null, { ok: true, scope: "original", room: playing });
  expect(live.scope.value).toBe("original");
  live.sendFree({ type: "sync" });
  replyToSecond(playing, "full");
  expect(live.room.value).toBeNull();
  expect(live.scope.value).toBeNull();
  expect(live.offline.value).toBe(true);
  expect(commands()).toEqual([{ type: "sync" }, { type: "sync" }]);
});

it.each(["original", "full"] as const)("%s 不接受相同房局与代次下的另一玩法", async (scope) => {
  const live = useRoom(vi.fn(), false, "four");
  const { ack, push, seen, commands } = await attach(live);
  push({ ...finished, game: "m1", members: roster });
  ack(null, { ok: true, scope, offers: catalog, room: playing });
  expect(seen).toEqual([]);
  expect(live.room.value).toBeNull();
  expect(commands()).toEqual([{ type: "sync" }]);
});

it("full 的新局与旧局独立计时，仍可提交一次本局操作", async () => {
  const live = useRoom(vi.fn(), false, "four");
  const { ack, push, commands } = await attach(live);
  push(sample(1000));
  ack(null, { ok: true, scope: "full", offers: catalog, room: sample(800) });
  expect(live.offers.value).toEqual(catalog);
  push(finished);
  push({
    ...playing,
    gameId: "new",
    version: 15,
    frame: { ...playing.frame, view: { ...playing.frame.view, gameId: "new" } },
  });
  expect(live.room.value).toMatchObject({ gameId: "new", frame: { view: { seconds: 20 } } });
  const current = { ...action, gameId: "new" };
  live.sendFree(action);
  live.sendFree(current);
  expect(commands()).toEqual([{ type: "sync" }, current]);
});

it("回前台的静默同步不锁已显示的合法操作，迟到的同步不清空未决回执", async () => {
  vi.useFakeTimers();
  const live = useRoom(vi.fn(), false, "four");
  const first = await attach(live);
  const frame = { ok: true, scope: "full", offers: catalog, room: playing };
  first.ack(null, frame);
  live.foreground(true);
  live.foreground(true);
  expect(live.pending.value).toBe(false);
  live.sendFree(action);
  expect(first.commands()).toEqual([{ type: "sync" }, { type: "sync" }, action]);
  first.reply(1, { ...frame, room: null });
  expect(live.room.value).toEqual(playing);
  expect(live.pending.value).toBe(true);
  first.reply(2, { ok: true, room: finished });
  expect(live.pending.value).toBe(false);
  expect(live.room.value).toEqual(finished);
  live.stop();
});

it("网络在后台恢复，短切可继续自动连接，清席推送优先于旧同步", async () => {
  vi.useFakeTimers();
  const live = useRoom(vi.fn(), false, "four");
  const first = await attach(live);
  const frame = { ok: true, scope: "full", offers: catalog, room: playing };
  first.ack(null, frame);
  live.background();
  vi.stubGlobal("navigator", { onLine: false });
  first.lose();
  vi.stubGlobal("navigator", { onLine: true });
  const next = await attach(live, async () => {
    live.foreground();
    await vi.advanceTimersByTimeAsync(1000);
  });
  next.push(null);
  next.ack(null, frame);
  expect(live.room.value).toBeNull();
  expect(live.offline.value).toBe(false);
  live.stop();
});

it.each(["unavailable", "revoked", "takeover", "unknown"])(
  "服务中断时仅明确换端与撤权停连，其他原因只读重连 · %s",
  async (reason) => {
    vi.useFakeTimers();
    const check = vi.fn();
    const live = useRoom(check, false, "four");
    const first = await attach(live);
    const frame = { ok: true, scope: "full", offers: catalog, room: playing };
    first.ack(null, frame);
    first.end(reason);
    if (reason === "unavailable" || reason === "unknown") {
      expect(live.room.value).toEqual(playing);
      const next = await attach(live, () => vi.advanceTimersByTimeAsync(1000));
      next.ack(null, frame);
      expect(check).not.toHaveBeenCalled();
      expect(live.offline.value).toBe(false);
    } else {
      await vi.advanceTimersByTimeAsync(60000);
      expect(io).toHaveBeenCalledOnce();
      expect(live.room.value).toBeNull();
      if (reason === "takeover") expect(live.conflict.value).toBe(true);
      else expect(check).toHaveBeenCalledOnce();
    }
    live.stop();
  },
);

it("回执查询只携原操作号，未查到时不补交也不误报成功", async () => {
  vi.useFakeTimers();
  const live = useRoom(vi.fn(), false, "four");
  const first = await attach(live);
  const frame = { ok: true, scope: "full", offers: catalog, room: playing };
  first.ack(null, frame);
  live.sendFree(action);
  first.lose();
  const next = await attach(live, () => vi.advanceTimersByTimeAsync(1000));
  expect(io.mock.calls[1]?.[0].auth.receipt).toBe("sample");
  next.ack(null, { ...frame, receipt: "missing" });
  expect(live.error.value).toContain("未确认");
  expect(live.inputEpoch.value).toBe(1);
  expect(next.commands()).toEqual([{ type: "sync" }]);
  expect(live.room.value).toEqual(playing);
  live.stop();
});

it("断网期间更换账号，不能把另一房间的推送显示在旧页", async () => {
  vi.useFakeTimers();
  const recheck = vi.fn();
  const live = useRoom(recheck, false, "four");
  const first = await attach(live);
  const frame = { ok: true, scope: "full", offers: catalog, room: playing };
  first.ack(null, frame);
  first.lose();
  const next = await attach(live, () => vi.advanceTimersByTimeAsync(1000));
  const other = { ...playing, roomId: "other" };
  next.push(other);
  next.ack(null, { ...frame, room: other });
  expect(live.room.value).toBeNull();
  expect(next.seen).not.toContainEqual(other);
  expect(recheck).toHaveBeenCalledOnce();
  live.stop();
});

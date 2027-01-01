import { expect, it } from "vitest";
import {
  type Action,
  doudizhuEngine as engine,
  doudizhuFreeRoom as room,
  type Seat,
  type State,
} from "../src/index.js";
import { ctx, fixture, need } from "./fixtures.js";

const roomId = "00000000-0000-4000-8000-000000000001";
const gameId = "00000000-0000-4000-8000-000000000002";
const input = { gameId, turnMs: 20000, seats: [2, 0, 1] } as const;
const start = () => room.init(input, ctx(0)).state;

function packet(version: number, action: Action, serial = version) {
  const actionId = `00000000-0000-4000-8000-${String(serial).padStart(12, "0")}`;
  return { type: "act", roomId, gameId, actionId, expectedVersion: version, action };
}

function move(state: State, seat: Seat, action: Action, now: number) {
  const { version } = room.project(state, seat, now);
  return need(room.reduce(state, roomId, seat, packet(version, action, now), ctx(now))).state;
}

function bidding() {
  let state = move(start(), 0, { type: "call", yes: true }, 1000);
  state = move(state, 1, { type: "rob", yes: false }, 2000);
  return move(state, 2, { type: "rob", yes: false }, 3000);
}

it("只开三人免费房，按预设计时，恢复核对局号和模式", () => {
  for (const seats of [
    [0, 1],
    [0, 1, 1],
    [0, 1, 3],
    [0, 1, 2, 3],
  ]) {
    expect(() => room.init({ ...input, seats }, ctx(0))).toThrow();
  }
  const state = room.init({ ...input, turnMs: 40000 }, ctx(0)).state;
  expect(engine.project(state, null)).toMatchObject({
    mode: "free",
    clock: "relaxed",
    deadline: 16000,
  });
  expect(() => room.restore(roomId, engine.snapshot(state))).toThrow();
  const coin = fixture("", "", "", 0, { ...state.journal.input, mode: "coin" });
  expect(() => room.restore(gameId, engine.snapshot(coin))).toThrow();
  expect(() => room.project(coin, null, 0)).toThrow();
});

it("投影拒绝早于开局或末步的逻辑时间，同刻与正向倒计时正常", () => {
  const state = room.init(input, ctx(1000)).state;
  expect(() => room.project(state, null, 0)).toThrow("斗地主免费房投影参数不合法");
  expect(room.project(state, null, 1000).seconds).toBe(8);
  expect(room.project(state, null, 2000).seconds).toBe(7);

  const next = move(state, 0, { type: "call", yes: true }, 3000);
  expect(() => room.project(next, 1, 2999)).toThrow("斗地主免费房投影参数不合法");
  expect(room.project(next, 1, 3000).seconds).toBe(8);
  expect(room.project(next, 1, 11000).seconds).toBe(0);

  // 同一公开版本内，暗选也是已受理的末步。恢复后仍以其时间为下界。
  const locked = move(bidding(), 0, { type: "double", yes: false }, 5000);
  const restored = room.restore(gameId, engine.snapshot(locked));
  expect(() => room.project(restored, null, 4999)).toThrow("斗地主免费房投影参数不合法");
  expect(room.project(restored, null, 5000).seconds).toBe(6);
});

it("拒绝观众、错席、越界席、冒领、跨房跨局、旧版和到点动作，不推进状态", () => {
  const state = start();
  const before = engine.snapshot(state);
  const call = packet(1, { type: "call", yes: true });
  for (const seat of [null, 1, 3, -1]) {
    expect(room.reduce(state, roomId, seat, call, ctx(1))).toBeNull();
  }
  for (const bad of [
    { ...call, seat: 0 },
    { ...call, roomId: gameId },
    { ...call, gameId: roomId },
    { ...call, expectedVersion: 2 },
    { ...call, actionId: "" },
    { ...call, action: { type: "call", yes: 1 } },
    { ...call, action: { ...call.action, seat: 1 } },
  ])
    expect(room.reduce(state, roomId, 0, bad, ctx(1))).toBeNull();
  expect(room.reduce(state, roomId, 0, call, ctx(8000))).toBeNull();
  expect(engine.snapshot(state)).toEqual(before);
  expect(need(room.reduce(state, roomId, 0, call, ctx(7999))).state.board.actor).toBe(1);
});

it("仅改变两名对手的暗牌，观众和本人投影保持相同", () => {
  const state = start();
  let draws = 0;
  const other = room.init(input, { now: 0, random: () => (++draws === 3 ? 1 : 0) }).state;
  expect(room.project(other, 1, 0).self?.hand[0] !== room.project(state, 1, 0).self?.hand[0]).toBe(
    true,
  );
  for (const seat of [null, 0] as const) {
    expect(room.project(other, seat, 0)).toEqual(room.project(state, seat, 0));
  }
  const view = room.project(state, null, 0);
  expect(view).toEqual({
    gameId,
    version: 1,
    phase: "call",
    actor: 0,
    landlord: null,
    seconds: 8,
    busy: false,
    bottom: null,
    counts: [17, 17, 17],
    table: null,
    multipliers: [],
    self: null,
    played: [],
  });
});

it("同副叫抢逐席覆盖，暗选不替换已公开的叫抢", () => {
  let state = move(start(), 0, { type: "call", yes: false }, 1000);
  state = move(state, 1, { type: "call", yes: true }, 2000);
  state = move(state, 2, { type: "rob", yes: true }, 3000);
  expect(room.project(state, null, 3000).seatActions).toEqual(["noCall", "call", "rob"]);
  state = move(state, 1, { type: "rob", yes: false }, 4000);
  state = move(state, 2, { type: "double", yes: true }, 5000);
  for (const seat of [...room.seats, null]) {
    const view = room.project(state, seat, 5000);
    expect(view.seatActions).toEqual(["noCall", "noRob", "rob"]);
    expect(view.self?.choice ?? null).toBe(seat === 2 ? true : null);
  }
});

it("一过不清桌，隔手压牌保留别席的不要，自己行动覆盖，连续两过才清桌", () => {
  let state = bidding();
  state = need(engine.timeout(state, need(engine.timer(state)), ctx(11000))).state;
  state = move(state, 0, { type: "play", cards: [0] }, 12000);
  state = move(state, 1, { type: "pass" }, 13000);
  state = room.restore(gameId, JSON.parse(JSON.stringify(engine.snapshot(state))));
  for (const seat of [...room.seats, null]) {
    const view = room.project(state, seat, 13000);
    expect(view.table).toEqual({ seat: 0, cards: [0] });
    expect(view.seatActions).toEqual([null, "pass", "noDouble"]);
  }
  state = move(state, 2, { type: "play", cards: [5] }, 14000);
  const timer = need(engine.timer(state));
  state = need(engine.timeout(state, timer, ctx(timer.deadline))).state;
  expect(room.project(state, null, 34000).seatActions).toEqual(["pass", "pass", null]);
  state = move(state, 1, { type: "play", cards: [10] }, 35000);
  expect(room.project(state, null, 35000).seatActions).toEqual(["pass", null, null]);
  state = move(state, 2, { type: "pass" }, 36000);
  state = move(state, 0, { type: "pass" }, 37000);
  const cleared = room.project(state, null, 37000);
  expect(cleared.table).toBeNull();
  expect(cleared.seatActions).toBeUndefined();
  expect(cleared.played).toEqual([0, 5, 10]);
  state = move(state, 1, { type: "play", cards: [1] }, 38000);
  expect(room.project(state, null, 38000).seatActions).toBeUndefined();
});

it("加倍同版三席分别锁定，重连不丢否，过期定时器和重复动作不再生效，两过保留累计", () => {
  let state = bidding();
  const timer = need(engine.timer(state));
  const original = room.project(state, null, 4000);
  const version = original.version;
  const lock = packet(version, { type: "double", yes: false }, 4000);
  state = need(room.reduce(state, roomId, 0, lock, ctx(4000))).state;
  expect(room.reduce(state, roomId, 0, lock, ctx(4001))).toBeNull();
  const saved = engine.snapshot(state);
  expect(saved.stateVersion).toBe(version + 1);
  state = room.restore(gameId, JSON.parse(JSON.stringify(saved)));
  expect(room.project(state, 0, 4000).self?.choice).toBe(false);
  expect(room.project(state, 1, 4000).self?.choice).toBeNull();
  expect(room.project(state, null, 4000)).toEqual(original);
  for (const seat of [1, 2] as const) {
    const intent = packet(version, { type: "double", yes: seat === 1 }, 4000 + seat);
    state = need(room.reduce(state, roomId, seat, intent, ctx(4000))).state;
  }
  expect(engine.timer(state)).toEqual(timer);
  expect(room.project(state, null, 4000)).toEqual(original);
  expect(engine.timeout(state, timer, ctx(10999))).toBeNull();
  state = need(engine.timeout(state, timer, ctx(11000))).state;
  expect(engine.timeout(state, timer, ctx(11000))).toBeNull();
  expect(room.project(state, null, 11000).seatActions).toEqual(["noDouble", "double", "noDouble"]);
  expect(room.project(state, null, 11000).multipliers.map((x) => x.capped)).toEqual([2, 1]);
  const play = packet(version + 1, { type: "play", cards: [53] }, 4000);
  expect(room.reduce(state, roomId, 0, play, ctx(12000))).toBeNull();
  for (const cards of [[1], [53, 53], [-1], [54], [], Array(21).fill(0)]) {
    const bad = packet(version + 1, { type: "play", cards });
    expect(room.reduce(state, roomId, 0, bad, ctx(12000))).toBeNull();
  }
  state = move(state, 0, { type: "play", cards: [53] }, 12000);
  state = move(state, 1, { type: "pass" }, 13000);
  state = move(state, 2, { type: "pass" }, 14000);
  expect(room.project(state, null, 14000)).toMatchObject({
    table: null,
    actor: 0,
    counts: [19, 17, 17],
    played: [53],
    self: null,
  });
});

it("分时退出只进入待裁，恢复后无计时、无结论、无私牌", () => {
  let state = move(bidding(), 0, { type: "double", yes: true }, 4000);
  state = need(engine.leave(state, [1], ctx(5000))).state;
  state = need(engine.leave(state, [2], ctx(8000))).state;
  state = need(engine.timeout(state, need(engine.timer(state)), ctx(11000))).state;
  state = room.restore(gameId, engine.snapshot(state));
  expect(engine.finish(state)).toBeNull();
  expect(engine.timer(state)).toBeNull();
  const view = room.project(state, null, 11000);
  expect(view.seatActions).toBeUndefined();
  expect(view).toMatchObject({ phase: "review", seconds: null, self: null });
  for (const seat of room.seats) expect(room.project(state, seat, 11000)).toEqual(view);
});

it("无人叫跨副拒绝旧令，三副后超时至终局，三席仅见与观战相同的公开结果", () => {
  let state = start();
  function expire() {
    const timer = need(engine.timer(state));
    state = need(engine.timeout(state, timer, ctx(timer.deadline))).state;
    return timer.deadline;
  }
  for (let i = 0; i < 3; i++) expire();
  expect(room.project(state, null, 24000).seatActions).toBeUndefined();
  expect(room.project(state, null, 24000)).toMatchObject({ actor: 1, bottom: null, played: [] });
  const stale = packet(2, { type: "call", yes: true });
  expect(room.reduce(state, roomId, 1, stale, ctx(24001))).toBeNull();
  for (let i = 0; i < 6; i++) expire();
  expect(room.project(state, null, 72000)).toMatchObject({ phase: "double", landlord: 2 });
  const now = expire();
  const view = room.project(state, 2, now);
  const first = need(view.self?.hand[0]);
  state = move(state, 2, { type: "play", cards: [first] }, now + 1);
  let end = now + 1;
  for (let i = 0; i < 57; i++) end = expire();
  expect(engine.finish(state)).toMatchObject({ mode: "free", finisher: 2, spring: "spring" });
  expect(engine.timer(state)).toBeNull();
  const pub = room.project(state, null, end);
  expect(pub).toMatchObject({ phase: "finished", self: null, counts: [17, 17, 0], seconds: null });
  expect(pub.played).toHaveLength(20);
  for (const seat of room.seats) expect(room.project(state, seat, end)).toEqual(pub);
});

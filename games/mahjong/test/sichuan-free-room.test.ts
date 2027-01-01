import {
  sichuanEngine as engine,
  isSichuanAction,
  sichuanFreeRoom as room,
  type Seat,
  type SichuanAction,
  sichuanRules,
} from "@odysseia/mahjong";
import { expect, it } from "vitest";

const { required } = sichuanRules;
const gameId = "m2-test";
const roomId = "free-room";
const ctx = (now: number) => ({ now, random: () => 0 });

// 与 V2 轨迹使用同一组洗牌交换。只从本人投影取得手牌、选项和公开版号。
function start() {
  let first = true;
  const swaps = new Map([
    [59, 27],
    [58, 43],
    [51, 11],
  ]);
  return room.init(gameId, "standard", {
    now: 0,
    random(limit) {
      if (first) {
        first = false;
        return 0;
      }
      return swaps.get(limit - 1) ?? limit - 1;
    },
  }).state;
}

function request(expectedVersion: number, action: SichuanAction, actionId = "test") {
  return { type: "act", roomId, gameId, actionId, expectedVersion, action };
}

it("四席免费房只接受可信席位和当前房、局、公开窗，拒绝越权与重复提交", () => {
  expect([room.game, room.size]).toEqual(["m2", 4]);
  const state = start();
  const observed = room.project(state, null, 0);
  const player = room.project(state, 0, 0);
  expect(observed).toStrictEqual({
    gameId,
    variant: "四川麻将",
    version: 1,
    stage: "exchange",
    seconds: 20,
    busy: false,
    dealer: 0,
    actor: null,
    remaining: 55,
    counts: [14, 13, 13, 13],
    river: [],
    melds: [[], [], [], []],
    missing: null,
    direction: null,
    batches: [],
    offer: null,
    mine: null,
  });
  const action = {
    kind: "swap",
    tiles: required(player.mine?.hand.concealed).slice(0, 3),
  } as const;
  const cmd = request(player.version, action);
  for (const bad of [
    null,
    { ...cmd, seat: 0 },
    { ...cmd, roomId: "other" },
    { ...cmd, gameId: "other" },
    { ...cmd, expectedVersion: 2 },
    { ...cmd, actionId: "" },
    { ...cmd, action: { ...action, seat: 1 } },
    { ...cmd, action: { kind: "missing", suit: 0 } },
  ])
    expect(room.act(state, roomId, 0, bad, ctx(0))).toBeNull();
  expect(room.act(state, roomId, null, cmd, ctx(0))).toBeNull();
  expect(room.act(state, roomId, 1, cmd, ctx(0))).toBeNull();
  expect(room.act(state, roomId, 0, cmd, ctx(20000))).toBeNull();
  const locked = required(room.act(state, roomId, 0, cmd, ctx(0))?.state);
  expect(room.act(locked, roomId, 0, cmd, ctx(0))).toBeNull();
  expect(room.project(locked, null, 0)).toStrictEqual(observed);
  expect(room.project(locked, 1, 0)).toStrictEqual(room.project(state, 1, 0));
  expect(room.project(locked, 0, 0).mine).toMatchObject({ locked: action.tiles });
  expect(room.project(state, 0, 0)).toStrictEqual(player);
});

it("四川动作只接受合法结构、实体和花色，拒绝吃、畸形响应与附加字段", () => {
  for (const action of [
    { kind: "self" },
    { kind: "discard", tile: 0 },
    { kind: "addedKong", tile: 107 },
    { kind: "concealedKong", tile: 1 },
    { kind: "respond", choice: { kind: "openKong", tiles: [0, 1, 2] } },
  ])
    expect(isSichuanAction(action)).toBe(true);
  for (const action of [
    null,
    [],
    { kind: "swap", tiles: [1, 1, 2] },
    { kind: "discard", tile: 108 },
    { kind: "missing", suit: "0" },
    { kind: "missing", suit: 3 },
    { kind: "self", tile: 0 },
    { kind: "respond", choice: { kind: "chi", tiles: [0, 4] } },
    { kind: "respond", choice: { kind: "pong", tiles: [0] } },
    { kind: "respond", choice: { kind: "pass", tiles: [] } },
    { kind: "respond", choice: { kind: "win", seat: 0 } },
  ])
    expect(isSichuanAction(action)).toBe(false);
});

it("拒绝金币与对照快照，宽松档离席后本人不再能读手牌或提交", () => {
  const state = room.init(gameId, "relaxed", ctx(0)).state;
  expect(room.project(state, 0, 0).seconds).toBe(40);
  for (const override of [{ mode: "coins" }, { timing: "control4" }]) {
    const snapshot = engine.snapshot(state);
    Object.assign(snapshot.data.input, override);
    expect(() => room.restore(snapshot)).toThrow("四川免费房");
  }
  const left = required(engine.leave(state, [0], ctx(1))?.state);
  expect(room.project(left, 0, 1)).toStrictEqual({ ...room.project(left, null, 1), viewerSeat: 0 });
  const tiles = required(room.project(state, 0, 0).mine?.hand.concealed).slice(0, 3);
  expect(room.act(left, roomId, 0, request(1, { kind: "swap", tiles }), ctx(1))).toBeNull();
});

it("同窗私锁、定缺零、过和多人响应可重演，首胡后原席只能旁观血战", () => {
  let state = start();
  let now = 0;
  let seq = 0;
  const view = (seat: Seat | null) => room.project(state, seat, now);
  function act(seat: Seat, action: SichuanAction) {
    const cmd = request(view(seat).version, action, String(++seq));
    state = required(room.act(state, roomId, seat, cmd, ctx(now))?.state);
  }
  function expire() {
    const timer = required(engine.timer(state) ?? undefined);
    now = timer.deadline;
    state = required(engine.timeout(state, timer, ctx(now))?.state);
  }
  function restore() {
    const before = [view(null), view(0), view(2)];
    state = room.restore(JSON.parse(JSON.stringify(engine.snapshot(state))));
    expect([view(null), view(0), view(2)]).toStrictEqual(before);
  }
  for (const s of [0, 1, 2, 3] as const) {
    act(s, { kind: "swap", tiles: required(view(s).mine?.hand.concealed).slice(0, 3) });
  }
  expire();
  now += 1000;
  const missing = { kind: "missing", suit: 0 } as const;
  expect(room.act(state, roomId, 0, request(1, missing), ctx(now))).toBeNull();
  expect(room.act(state, roomId, 0, request(2, missing, "1"), ctx(now))).toBeNull();
  const publicDeclare = view(null);
  act(0, missing);
  for (const s of [1, 2, 3] as const) act(s, { kind: "missing", suit: 2 });
  expect(view(null)).toStrictEqual(publicDeclare);
  expect(view(0)).toMatchObject({
    stage: "declare",
    version: 2,
    direction: 1,
    seconds: 9,
    viewerSeat: 0,
    mine: { sent: [0, 1, 2], received: [12, 13, 14], locked: 0 },
  });
  restore();
  expire();
  act(0, { kind: "discard", tile: 3 });
  const mine = view(1).mine;
  if (!mine || !("responses" in mine)) throw Error("本人缺少响应选项");
  const pong = required(mine.responses.find((c) => c.kind === "pong"));
  act(1, { kind: "respond", choice: pong });
  expire();
  expect(view(null).river).toStrictEqual([{ seat: 0, face: 0, taken: true }]);
  expect(view(null).melds[1]).toStrictEqual([{ kind: "pong", faces: [0, 0, 0] }]);
  act(1, { kind: "discard", tile: 49 });
  const response = view(null);
  expect(response.seconds).toBe(6);
  expect(
    room.act(
      state,
      roomId,
      0,
      request(view(0).version, { kind: "respond", choice: { kind: "pass" } }),
      ctx(now),
    ),
  ).toBeNull();
  expect(view(0).mine).toMatchObject({ locked: null, responses: [] });
  act(2, { kind: "respond", choice: { kind: "win" } });
  expect(view(null)).toStrictEqual(response);
  expire();
  restore();
  expect(view(null).batches).toStrictEqual([{ kind: "discard", wins: [{ seat: 2 }] }]);
  expect(view(2)).toStrictEqual({ ...view(null), viewerSeat: 2 });
  expect(view(0).mine).not.toBeNull();
  expect(view(0).stage).toBe("turn");
  expect(
    room.act(state, roomId, 2, request(view(2).version, { kind: "self" }), ctx(now)),
  ).toBeNull();
});

it("同刻四席离开后按原窗收尾，终局只读投影不带手牌、快照或理论金额", () => {
  const state = start();
  const tiles = required(room.project(state, 0, 0).mine?.hand.concealed).slice(0, 3);
  const accepted = required(
    room.act(state, roomId, 0, request(1, { kind: "swap", tiles }), {
      ...ctx(1),
      leaving: [0, 1, 2, 3],
    })?.state,
  );
  expect(room.project(accepted, 0, 1).mine).toBeNull();
  const timer = required(engine.timer(accepted) ?? undefined);
  const end = required(engine.timeout(accepted, timer, ctx(timer.deadline))?.state);
  const restored = room.restore(JSON.parse(JSON.stringify(engine.snapshot(end))));
  const spectator = room.project(restored, null, timer.deadline);
  expect(spectator).toStrictEqual({
    ...room.project(state, null, 0),
    stage: "end",
    seconds: null,
    version: 2,
  });
  expect(room.project(restored, 0, timer.deadline)).toStrictEqual({ ...spectator, viewerSeat: 0 });
  expect(engine.finish(restored)).toMatchObject({ mode: "free", reason: "beforeMissing" });
  expect(engine.timer(restored)).toBeNull();
});

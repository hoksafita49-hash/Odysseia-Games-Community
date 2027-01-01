import { expect, test } from "vitest";
import {
  type Action,
  projectXiangqiFrame,
  reduceXiangqiAct,
  type Seat,
  type State,
  xiangqi,
} from "../src/index.js";

const gameId = "象棋局一";
const roomId = "免费房一";
const red = 1;
const black = 0;
const room = { mode: "free", game: "x1", roomId, seat: red } as const;
const audience = { game: "x1", gameId, epoch: 7, seat: red } as const;
const cannon = { type: "move", from: "h2", to: "e2" } as const;
const horse = { type: "move", from: "h9", to: "g7" } as const;
function start() {
  return xiangqi.init(
    { gameId, ruleVersion: "X1", clock: "standard" },
    {
      now: 0,
      random: () => red,
    },
  ).state;
}

function ctx(now: number) {
  return {
    now,
    random(): never {
      throw new Error("局中不能重新分色");
    },
  };
}
function request(s: State, action: Action) {
  return {
    type: "act",
    roomId,
    gameId,
    expectedVersion: s.version,
    actionId: String(s.version),
    action,
  };
}
function act(s: State, seat: Seat, action: Action, now: number) {
  const step = reduceXiangqiAct(s, { ...room, seat }, request(s, action), ctx(now));
  if (!step) throw new Error("合法象棋动作被拒绝");
  return step.state;
}
function frame(s: State, seat: Seat | null, now: number) {
  const f = projectXiangqiFrame(s, { ...audience, seat }, now);
  if (!f) throw new Error("缺少象棋桌面帧");
  return f;
}

test("只受理本免费房认证玩家的当前版本动作，重试、错席、越权和换局均不推进", () => {
  const s = start();
  const before = structuredClone(s);
  const cmd = request(s, cannon);
  for (const invalid of [
    { ...room, seat: null },
    { ...room, seat: 2 },
    { ...room, seat: black },
    { ...room, game: "d1" },
    { ...room, mode: "other" },
    { ...room, roomId: "其他房" },
  ])
    expect(reduceXiangqiAct(s, invalid, cmd, ctx(1))).toBeNull();
  for (const invalid of [
    null,
    [],
    { ...cmd, seat: red },
    { ...cmd, type: "leave" },
    { ...cmd, gameId: "旧局" },
    { ...cmd, expectedVersion: 0 },
    { ...cmd, actionId: "" },
    { ...cmd, action: { ...cannon, seat: red } },
    { ...cmd, action: { type: "void" } },
    { ...cmd, action: { ...cannon, to: "e3" } },
  ])
    expect(reduceXiangqiAct(s, room, invalid, ctx(1))).toBeNull();
  const moved = act(s, red, cannon, 8000);
  expect(reduceXiangqiAct(moved, room, cmd, ctx(9000))).toBeNull();
  expect(
    reduceXiangqiAct(
      moved,
      room,
      { ...cmd, expectedVersion: 2, action: { type: "resign" } },
      ctx(9000),
    ),
  ).toBeNull();
  expect(s).toStrictEqual(before);
});

test("本人合法着、申请、双钟及恢复按原坐标投影，观众整帧不带申请与内部序号", () => {
  const s = start();
  const first = frame(s, red, 0);
  expect(first.view.legal).toContainEqual({ from: "h2", to: "e2" });
  expect(first.allowed).toStrictEqual(["resign"]);
  expect(frame(s, black, 0).view.legal).toStrictEqual([]);
  const moved = act(s, red, cannon, 8000);
  expect(frame(moved, red, 8000).allowed).toStrictEqual(["resign", "requestUndo"]);
  const pending = act(moved, red, { type: "requestUndo" }, 9000);
  const restored = xiangqi.restore(JSON.parse(JSON.stringify(xiangqi.snapshot(pending))));
  const f = frame(restored, black, 10000);
  expect(f).toStrictEqual(frame(pending, black, 10000));
  expect(f.view).toMatchObject({
    seat: black,
    viewerSeat: black,
    red,
    turn: "black",
    now: 10000,
    seconds: 598,
    clocks: { red: 597000, black: 598000 },
  });
  expect(f.view.pending).toStrictEqual({ id: 3, by: "red", kind: "undo", expires: 19000 });
  expect(f.view.legal).toContainEqual({ from: "h9", to: "g7" });
  expect(frame(restored, black, 19000).view.pending).toBeNull();
  const watch = frame(restored, null, 10000);
  expect(watch).toStrictEqual(frame(moved, null, 10000));
  expect(watch).toStrictEqual({
    epoch: 7,
    game: "x1",
    view: {
      gameId,
      red,
      turn: "black",
      check: false,
      seconds: 598,
      busy: false,
      clocks: { red: 597000, black: 598000 },
      board: moved.board.map((p) => p && { color: p.color, kind: p.kind }),
      line: [{ from: "h2", to: "e2" }],
      ruling: null,
      result: null,
    },
  });
  const next = act(restored, black, horse, 11000);
  expect(frame(next, red, 12000).view.line.at(-1)).toStrictEqual({ from: "h9", to: "g7" });
  expect(frame(next, red, 12000).view.pending).toBeNull();
  const rejected = act(restored, black, { type: "reply", requestId: 3, accept: false }, 11000);
  const end = (state: State) => act(state, black, { type: "resign" }, 12000);
  const a = end(moved),
    b = end(rejected);
  expect(a.version).not.toBe(b.version);
  expect(frame(a, null, 12000)).toStrictEqual(frame(b, null, 12000));
});

test("过期或无效订阅拒投，棋钟到点收权，命令只触发一次超时", () => {
  const s = start();
  for (const invalid of [
    { ...audience, game: "d1" },
    { ...audience, gameId: "旧局" },
    { ...audience, epoch: -1 },
    { ...audience, seat: 2 },
  ])
    expect(projectXiangqiFrame(s, invalid, 0)).toBeNull();
  expect(projectXiangqiFrame(act(s, red, cannon, 8000), audience, 7999)).toBeNull();
  expect(projectXiangqiFrame(s, audience, Number.NaN)).toBeNull();
  const at = frame(s, red, 600000);
  expect(at.view.seconds).toBe(0);
  expect(at.view.legal).toBeUndefined();
  expect(at.allowed).toStrictEqual([]);
  const done = act(s, red, cannon, 600000);
  expect(frame(done, red, 600000).view).toMatchObject({
    result: { winner: black, reason: "timeout" },
    line: [],
    seconds: null,
  });
  expect(xiangqi.timer(done)).toBeNull();
  expect(reduceXiangqiAct(done, room, request(done, cannon), ctx(600001))).toBeNull();
});

test("答复只接受有效期内的对方，待核示例帧只展示暂停状态", () => {
  const moved = act(start(), red, cannon, 8000);
  const pending = act(moved, red, { type: "requestUndo" }, 9000);
  const reply = { type: "reply", requestId: 3, accept: true } as const;
  expect(reduceXiangqiAct(pending, room, request(pending, reply), ctx(10000))).toBeNull();
  expect(
    reduceXiangqiAct(pending, { ...room, seat: black }, request(pending, reply), ctx(19000)),
  ).toBeNull();
  const restored = act(pending, black, reply, 18999);
  expect(frame(restored, red, 18999).view).toMatchObject({
    turn: "red",
    clocks: { red: 600000, black: 600000 },
    line: [],
    pending: null,
  });

  // 仅验证待核态的受众边界，不将合成棋例作为规则裁决证据。
  const review: State = {
    ...moved,
    line: moved.line.map((ply) => ({ ...ply, ruling: { type: "review", article: "23.4" } })),
  };
  for (const seat of [red, black, null] as const) {
    const f = frame(review, seat, 12000);
    expect(f.view.ruling).toStrictEqual({ type: "review" });
    expect(f.view.result).toBeNull();
    expect(f.view.seconds).toBeNull();
    expect(f.view.legal).toBeUndefined();
    expect(f.view.pending).toBeUndefined();
    expect(f.allowed).toStrictEqual(seat === null ? undefined : []);
  }
  expect(
    reduceXiangqiAct(review, room, request(review, { type: "resign" }), ctx(12000)),
  ).toBeNull();
});

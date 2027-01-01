import { expect, test } from "vitest";
import { initialBoard, square } from "../src/board.js";
import {
  type Action,
  replay,
  replayEvent,
  type State,
  voidAfterFault,
  xiangqi as x,
} from "../src/index.js";
import { requestOptions } from "../src/turn.js";
import { act, command, ctx, move, playLine, start, timer } from "./match.js";

test("开局、固定分色、多局重置和宽松档", () => {
  const a = start(1, "relaxed");
  expect(a.red).toBe(1);
  expect(timer(a).deadline).toBe(1200000);
  const b = act(a, 1, move("h2e2"), 2000);
  expect(b.clocks.red).toBe(1208000);
  expect(start(1, "relaxed")).toEqual(a);
  expect(start().line).toHaveLength(0);
  expect(() => x.init(a.input, { now: 0, random: () => 2 })).toThrow();
});

test("错席、重复、过期和非法动作不改盘、不续钟、不抽随机", () => {
  const s = start();
  const input = command(s, 0, move("h2e2"));
  for (const bad of [
    { ...input, seat: 1 as const },
    { ...input, expectedVersion: 0 },
    { ...input, gameId: "局二" },
    { ...input, actionId: "" },
    command(s, 0, move("z9a9")),
    command(s, 0, move("h2h7")),
    command(s, 0, { type: "requestUndo" }),
    command(s, 0, { type: "offerDraw" }),
  ]) {
    expect(x.reduce(s, bad, ctx(1))).toBeNull();
  }
  const next = act(s, 0, input.action, 500);
  expect(x.reduce(next, input, ctx(501))).toBeNull();
  expect(
    x.reduce(
      next,
      { ...input, expectedVersion: next.version, action: { type: "resign" } },
      ctx(501),
    ),
  ).toBeNull();
  expect(x.reduce(next, command(next, 1, { type: "resign" }), ctx(499))).toBeNull();
  expect(x.timeout(next, timer(s), ctx(600000))).toBeNull();
  expect(s).toEqual(start());
});

test("双方确认仅撤最近一手，双钟、棋子身份、被吃子和申请次数正确", () => {
  const a = act(start(), 0, move("h2h9"), 8000);
  expect(a.clocks.red).toBe(597000);
  const b = act(a, 0, { type: "requestUndo" }, 9000);
  expect(x.project(b, null)).toEqual(x.project(a, null));
  expect(x.project(b, 1).pending).toMatchObject({ id: 3, by: "red", target: 2 });
  const yes: Action = { type: "reply", requestId: 3, accept: true };
  expect(x.reduce(b, command(b, 0, yes), ctx(11000))).toBeNull();
  expect(x.reduce(b, command(b, 1, { ...yes, requestId: 2 }), ctx(11000))).toBeNull();
  expect(x.reduce(b, command(b, 1, move("h7h9")), ctx(11000))).toBeNull();
  const c = act(b, 1, yes, 11000);
  expect(c.turn).toBe("red");
  expect(c.board).toEqual(initialBoard());
  expect(c.clocks).toEqual({ red: 600000, black: 600000 });
  expect(c.log.at(-1)).toMatchObject({ undone: 2 });
  expect(timer(c).deadline).toBe(611000);
  const d = act(c, 0, move("h2e2"), 15000);
  expect(x.reduce(d, command(d, 0, { type: "requestUndo" }), ctx(16000))).toBeNull();
  expect(x.restore(x.snapshot(d))).toEqual(d);
});

test("X1 悔棋后分支替换、跳转、快照加事件回放及篡改检测", () => {
  const a = playLine(start(), "h2e2 h9g7");
  expect(() => replay(a, 1)).toThrow();
  const b = act(a, 1, { type: "requestUndo" }, 2100);
  const c = act(b, 0, { type: "reply", requestId: 4, accept: true }, 2200);
  const d = act(c, 1, move("b9c7"), 3000);
  const end = act(d, 0, { type: "resign" }, 4000);
  expect(replay(end, 0).board).toEqual(initialBoard());
  expect(replay(end, 1).clocks).toEqual(c.clocks);
  expect(replay(end, 2).board[square("g7")]).toBeNull();
  expect(replay(end, 2).board[square("c7")]?.kind).toBe("H");
  expect(() => replay(end, 3)).toThrow();
  const snapshot = JSON.parse(JSON.stringify(x.snapshot(b)));
  let restored = x.restore(snapshot);
  for (const event of end.log.slice(b.version)) restored = replayEvent(restored, event);
  expect(restored).toEqual(end);
  snapshot.data.log[1].seq = 42;
  expect(() => x.restore(snapshot)).toThrow();
  expect(() => x.restore({ ...x.snapshot(b), eventSeq: 0 })).toThrow();
});

test("新着优先受理则旧同意失效，拒绝与到期均不延长棋钟", () => {
  const a = playLine(start(), "h2e2");
  const b = act(a, 0, { type: "requestUndo" }, 1500);
  const reply: Action = { type: "reply", requestId: 3, accept: true };
  const moved = act(b, 1, move("h9g7"), 2000);
  expect(x.reduce(moved, command(moved, 1, reply), ctx(2000))).toBeNull();
  const declined = act(b, 1, { ...reply, accept: false }, 2000);
  expect(timer(declined).deadline).toBe(timer(a).deadline);
  expect(x.timeout(b, timer(b), ctx(11499))).toBeNull();
  const expired = x.timeout(b, timer(b), ctx(11500))?.state;
  expect(expired?.pending).toBeNull();
  expect(expired && timer(expired).deadline).toBe(timer(a).deadline);
  expect(x.reduce(b, command(b, 1, reply), ctx(11500))).toBeNull();
});

test("X02/X06 同刻首个认输锁终局，重试、后续离席和故障不改判", () => {
  const a = start();
  const end = act(a, 0, { type: "resign" }, 1000, [1]);
  expect(x.finish(end)).toMatchObject({
    winner: 1,
    reason: "resign",
    netNumerators: ["-1", "1"],
    denominator: "1",
  });
  expect(x.reduce(end, command(end, 1, { type: "resign" }), ctx(1000))).toBeNull();
  expect(x.leave(end, [0], ctx(1200))).toBeNull();
  expect(voidAfterFault(end, 1200, { unrecoverable: true, noCommittedResult: true })).toBeNull();
  expect(x.timer(end)).toBeNull();
  expect(x.finish(x.restore(x.snapshot(end)))).toEqual(x.finish(end));
});

test("X03/X04 到点优先超时，双方掉线也只耗行棋方时间", () => {
  const s = start();
  const t = timer(s);
  for (const action of [move("h2e2"), { type: "resign" } as const]) {
    const end = act(s, 0, action, 600000);
    expect(x.finish(end)).toMatchObject({
      reason: "timeout",
      winner: 1,
      plies: 0,
      clocks: { red: 0, black: 600000 },
    });
  }
  expect(x.timeout(s, t, ctx(597000))).toBeNull();
  expect(x.timeout(s, { ...t, windowId: "旧局" }, ctx(600000))).toBeNull();
  const end = x.timeout(s, t, ctx(600001, [1]))?.state;
  expect(end?.outcome).toEqual({ reason: "timeout", winner: "black" });
  expect(end && x.timeout(end, t, ctx(600002))).toBeNull();
});

test("X05 平台停机十秒由逻辑钟排除，红剩三秒，复机剩两秒，落子后六秒", () => {
  const s = start();
  const logical = (wall: number) => wall - Math.min(10000, Math.max(0, wall - 598000));
  const restored = x.restore(x.snapshot(s));
  expect(timer(restored).deadline - logical(608000)).toBe(2000);
  const next = act(restored, 0, move("h2e2"), logical(609000));
  expect(next.clocks.red).toBe(6000);
  const end = act(next, 1, { type: "resign" }, logical(610000));
  expect(x.finish(end)).toMatchObject({ reason: "resign", winner: 0, netNumerators: ["1", "-1"] });
});

test("X07 仅核实未提交且不可恢复才作废，无有效理论向量", () => {
  const a = start();
  const end = voidAfterFault(a, 1000, { unrecoverable: true, noCommittedResult: true })?.state;
  if (!end) throw new Error("未作废");
  expect(x.finish(end)).toMatchObject({ reason: "void", kind: "void" });
  expect(x.finish(end)).not.toHaveProperty("netNumerators");
  expect(x.restore(x.snapshot(end))).toEqual(end);
  expect(() => replay(end, 0)).toThrow();
});

test("双离席依权威受理序，先完成同刻合法动作", () => {
  const s = start(1);
  for (const seats of [
    [0, 1],
    [1, 0],
  ] as const) {
    const end = x.leave(s, seats, ctx(50))?.state;
    expect(end && x.finish(end)?.winner).toBe(seats[1]);
    const after = act(s, 1, move("h2e2"), 50, seats);
    expect(x.finish(after)).toMatchObject({ winner: seats[1], plies: 1 });
  }
  expect(x.leave(s, [], ctx(50))).toBeNull();
});

test("观战投影无待答、内部序号和审计，调用方不能修改原盘", () => {
  const a = playLine(start(), "h2e2");
  const b = act(a, 0, { type: "requestUndo" }, 1100);
  const view = x.project(b, null);
  for (const key of ["log", "pending", "version", "undoUsed", "seq", "seat"])
    expect(view).not.toHaveProperty(key);
  view.clocks.red = 0;
  expect(b.clocks.red).toBe(604000);
  expect(x.finish(b)).toBeNull();
});
test("双马控宫从初盘第 19 手将死，重放结果一致，终局优先同刻离席", () => {
  const moves =
    "g3g4 c6c5 h0g2 c5c4 g2f4 a9a8 f4d5 a8a9 d5f6 a9a8 b0c2 a8a9 c2e1 a9a8 e1d3 a8a9 d3c5 g6g5 c5d7";
  const s = playLine(start(), moves.slice(0, -5));
  const end = act(s, 0, move("c5d7"), 19000, [0]);
  expect(x.finish(end)).toMatchObject({ reason: "checkmate", plies: 19, winner: 0 });
  expect(replay(end, 19).board).toEqual(end.board);
  expect(x.restore(x.snapshot(end))).toEqual(end);
  expect(playLine(start(), moves).outcome).toEqual(end.outcome);
});

test("X01 第25回合结束后可提和，拒绝后本回合不能再提，协议和零权重", () => {
  const line = [
    "a0a1 a9a8",
    "a1a2 a8a7",
    "a2a1 a7a8",
    "a1a0 a8a9",
    "i0i1 i9i8",
    "i1i2 i8i7",
    "i2i1 i7i8",
    "i1i0 i8i9",
    "b0c2 b9c7",
    "c2b0 c7b9",
    "h0g2 h9g7",
    "g2h0 g7h9",
    "a3a4 a6a5",
  ];
  const early = playLine(start(), line.slice(0, 12).join(" "));
  expect(x.reduce(early, command(early, 0, { type: "offerDraw" }), ctx(24001))).toBeNull();
  const s = playLine(early, [line[12], ...line.slice(0, 12)].join(" "));
  const pending = act(s, 0, { type: "offerDraw" }, 50001);
  const no = act(pending, 1, { type: "reply", requestId: 52, accept: false }, 50002);
  // 申请前与被拒后本人投影相同，权限必须从权威状态判定。
  expect(x.project(no, 0)).toStrictEqual(x.project(s, 0));
  expect(requestOptions(s, 0, 50001).allowed).toEqual(["resign", "offerDraw"]);
  const restored = x.restore(JSON.parse(JSON.stringify(x.snapshot(no))));
  expect(requestOptions(restored, 0, 50003).allowed).toEqual(["resign"]);
  expect(x.project(restored, null)).toStrictEqual(x.project(s, null));
  expect(x.project(pending, null)).toStrictEqual(x.project(s, null));
  expect(requestOptions(pending, 1, 50002)).toEqual({ allowed: ["resign"], replyId: 52 });
  expect(requestOptions(pending, 1, 60001)).toEqual({
    allowed: ["resign", "requestUndo"],
    replyId: null,
  });
  expect(requestOptions(pending, 0, 60001).allowed).toEqual(["resign"]);
  const undo = act(pending, 1, { type: "requestUndo" }, 60001);
  expect(undo.pending).toMatchObject({ kind: "undo", id: 53, by: "black" });
  expect(
    x.reduce(undo, command(undo, 0, { type: "reply", requestId: 52, accept: true }), ctx(60001)),
  ).toBeNull();
  expect(x.reduce(no, command(no, 0, { type: "offerDraw" }), ctx(50003))).toBeNull();
  const end = act(pending, 1, { type: "reply", requestId: 52, accept: true }, 50002);
  expect(x.finish(end)).toMatchObject({
    kind: "weight",
    reason: "agreement",
    winner: null,
    netNumerators: ["0", "0"],
  });
  expect(end.clocks.red).toBe(s.clocks.red - 2);
  // 有效求和的应答者不是走棋方。双截止同刻仍是走棋方超时。
  const deadline = timer(s).deadline;
  const late = act(s, 0, { type: "offerDraw" }, deadline - 10000);
  expect(requestOptions(late, 1, deadline)).toEqual({ allowed: [], replyId: null });
  const timeout = act(late, 1, { type: "reply", requestId: 52, accept: true }, deadline);
  expect(x.finish(timeout)).toMatchObject({ reason: "timeout", winner: 1, plies: 50 });
});

test("前25回合普通循环由红方变着，悔棋还原剩余机会与历史", () => {
  const loop = "b0c2 b9c7 c2b0 c7b9";
  const a = playLine(start(), [loop, loop, loop].join(" "));
  expect(x.project(a, 0).ruling).toMatchObject({ type: "change", side: "red", elapsed: 0 });
  const b = playLine(a, "b0c2");
  const c = act(b, 0, { type: "requestUndo" }, 13001);
  const d = act(c, 1, { type: "reply", requestId: 15, accept: true }, 13002);
  expect(d.line).toEqual(a.line);
  const alt = playLine(d, "h0g2");
  expect(x.project(alt, 0).ruling).toBeNull();
  expect(x.finish(playLine(a, "b0c2 b9c7 c2b0"))).toMatchObject({ reason: "unchanged", winner: 1 });
});

test("到点无法靠同意悔棋挽救，旧回调不二次裁决", () => {
  const a = playLine(start(), "h2e2");
  const b = act(a, 0, { type: "requestUndo" }, 600000);
  const end = act(b, 1, { type: "reply", requestId: 3, accept: true }, 601000);
  expect(x.finish(end)).toMatchObject({ reason: "timeout", winner: 0, plies: 1 });
  expect(x.timeout(end, timer(b), ctx(601001))).toBeNull();
});
test("错误开局不消耗随机序列，重复离席和动作夹带额外字段被拒", () => {
  let draws = 0;
  const s = start();
  expect(() =>
    x.init(
      { ...s.input, gameId: "" },
      {
        now: 0,
        random() {
          draws++;
          return 0;
        },
      },
    ),
  ).toThrow();
  expect(draws).toBe(0);
  expect(x.leave(s, [0, 0], ctx(1))).toBeNull();
  const unexpected = { type: "resign", winner: 0 } as const;
  expect(x.reduce(s, command(s, 0, unexpected), ctx(10))).toBeNull();
});

test("终局公开投影不暴露曾经私下申请的次数与事件序号", () => {
  const a = playLine(start(), "h2e2");
  const b = act(a, 0, { type: "requestUndo" }, 1001);
  const c = act(b, 1, { type: "reply", requestId: 3, accept: false }, 1002);
  const stop = (s: State) => act(s, 1, { type: "resign" }, 1003);
  const direct = stop(a);
  const requested = stop(c);
  expect(x.project(direct, null)).toEqual(x.project(requested, null));
  expect([x.finish(direct)?.seq, x.finish(requested)?.seq]).toEqual([3, 5]);

  // 只序列化引擎投影。运行时外发封装由后续联机专项检查。
  for (const end of [direct, requested]) {
    const restored = x.restore(JSON.parse(JSON.stringify(x.snapshot(end))));
    expect(x.finish(restored)).toEqual(x.finish(end));
    for (const seat of [null, 0, 1] as const) {
      const frame = x.project(restored, seat);
      const wire = JSON.stringify(frame);
      expect(wire).toBe(JSON.stringify(x.project(end, seat)));
      expect(wire).not.toMatch(/"(?:seq|log|operation|actionId|undone|netNumerators|requestId)":/);
      expect(frame.result).toEqual({ reason: "resign", winner: 0 });
      if (seat === null) {
        expect(wire).toBe(JSON.stringify(x.project(direct, null)));
        expect(frame).not.toHaveProperty("pending");
        expect(frame).not.toHaveProperty("undoUsed");
      } else {
        expect(frame.pending).toBeNull();
        expect(frame.undoUsed).toBe(seat === 0 && end === requested);
        expect(frame.legal).toEqual([]);
        if (seat === 1) expect(frame).toEqual(x.project(direct, seat));
      }
    }
  }
});

test("合法着列表仅给可行棋的本人，其他席、终局和公开投影不发", () => {
  const s = start(1);
  expect(x.project(s, 1).legal).toHaveLength(44);
  expect(x.project(s, 0).legal).toEqual([]);
  expect(x.project(s, null)).not.toHaveProperty("legal");
  const end = act(s, 1, { type: "resign" }, 10);
  expect(x.project(end, 1).legal).toEqual([]);
});

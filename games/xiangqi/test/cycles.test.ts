import { expect, test } from "vitest";
import { label, legal, square } from "../src/board.js";
import { legalMoves, replay, replayEvent, type State, xiangqi as x } from "../src/index.js";
import { requestOptions } from "../src/turn.js";
import { act, command, ctx, move, playLine, start, timer } from "./match.js";

// 从标准初盘行棋。黑炮横走五线，红车在四线对准同一枚炮。
// 第 6～23 手构成九回合观察窗，只有三点分支同时满足三次同盘循环。
const opening = "a0a1 i9i8 a1d1 h7h5 d1d4 i8i9 d4h4 h5f5 h4f4 f5d5 f4d4";
const fourPoints = `${opening} d5b5 d4b4 b5h5 b4h4`;
const periodic = `${fourPoints} h5f5 h4f4 f5d5 f4d4 d5b5 d4b4 b5h5 b4h4`;
const uneven = `${fourPoints} h5d5 h4d4 d5b5 d4b4 b5f5 b4f4 f5h5 f4h4`;
const overlap = `${opening} d5h5 d4h4 h5f5 h4f4 f5d5 f4d4 d5h5 d4h4 h5f5 h4f4 f5d5 f4d4`;
const request = {
  type: "change",
  side: "red",
  article: "23.4",
  start: 5,
  period: 8,
  elapsed: 0,
} as const;
const review = { type: "review", article: "23.4" } as const;

function restore(s: State) {
  return x.restore(JSON.parse(JSON.stringify(x.snapshot(s))));
}

function nineChases(notation: string) {
  const s = playLine(start(1), notation);
  expect(s.line).toHaveLength(23);
  expect(s.line.slice(0, -1).every((p) => p.ruling === null)).toBe(true);
  const red = s.line.slice(5).filter((p) => p.side === "red");
  expect(red).toHaveLength(9);
  for (const p of red) expect(p.threat).toMatchObject({ type: "chase", target: square("h7") });
  return s;
}

function assertFrozen(s: State, oldTimer: ReturnType<typeof timer>) {
  const before = structuredClone(s);
  expect(s.line.at(-1)?.ruling).toEqual(review);
  expect(x.finish(s)).toBeNull();
  expect(x.timer(s)).toBeNull();
  expect(s.outcome).toBeNull();
  for (const viewer of [null, 0, 1] as const) {
    const view = x.project(s, viewer);
    expect(view).toMatchObject({ ruling: review, result: null, deadline: null });
    expect(view.line.at(-1)?.ruling).toEqual(review);
  }
  // 选取在盘面上确实合法的一着，排除因错席或非法走法而被拒的可能。
  const candidate = legal(s.board, s.turn).next().value;
  if (!candidate) throw new Error("待核局面应有合法应手");
  const next = move(label(candidate.from) + label(candidate.to));
  const now = ctx(s.opened + 1);
  for (const seat of [0, 1] as const) {
    expect(legalMoves(s, seat)).toEqual([]);
    expect(requestOptions(s, seat, now.now)).toEqual({ allowed: [], replyId: null });
    expect(x.project(s, seat).legal).toEqual([]);
    for (const action of [next, { type: "resign" }, { type: "requestUndo" }] as const) {
      expect(x.reduce(s, command(s, seat, action), now)).toBeNull();
    }
    expect(x.leave(s, [seat], now)).toBeNull();
  }
  expect(x.timeout(s, oldTimer, ctx(oldTimer.deadline))).toBeNull();
  expect(() => replay(s, 0)).toThrow();
  expect(s).toEqual(before);
}

test.each([
  ["非等周期", uneven, 4],
  ["三点与普通循环交叠", overlap, 3],
] as const)("标准初盘 · %s 仅待核，恢复仍停钟", (_, notation, points) => {
  const s = nineChases(notation);
  const tail = s.line.slice(5);
  expect(new Set(tail.filter((p) => p.side === "red").map((p) => p.to)).size).toBe(points);
  const keys = tail.map((p) => p.key);
  expect(keys.slice(6).every((key, i) => key === keys[i])).toBe(points === 3);
  const prior = playLine(start(1), notation.split(" ").slice(0, -1).join(" "));
  const wake = timer(prior);
  const event = s.log.at(-1);
  if (!event) throw new Error("缺少待核事件");
  expect(replayEvent(prior, event)).toEqual(s);
  assertFrozen(s, wake);
  const recovered = restore(s);
  expect(recovered).toEqual(s);
  assertFrozen(recovered, wake);
});

test("四点长捉 · 对手先改线待核，悔棋恢复变着机会，第二次走闲解除", () => {
  const s = nineChases(periodic);
  expect(x.project(s, null).ruling).toEqual(request);
  const deviated = playLine(s, "h5d5");
  assertFrozen(restore(deviated), timer(s));
  const before = playLine(s, "h5f5 h4f4 f5d5");
  expect(before.line.slice(-3).map((p) => p.ruling)).toEqual(
    [1, 2, 3].map((elapsed) => ({ ...request, elapsed })),
  );
  const resumed = restore(before);
  const repeated = playLine(resumed, "f4d4");
  expect(x.finish(repeated)).toMatchObject({
    reason: "unchanged",
    winner: 0,
    plies: 27,
    ruling: { type: "loss", side: "red", article: "23.5.2" },
  });
  const changed = playLine(resumed, "f4f1");
  expect(changed.line.at(-1)).toMatchObject({ threat: { type: "quiet" }, ruling: null });
  expect(x.finish(changed)).toBeNull();
  expect(x.timer(changed)).not.toBeNull();
  const asked = act(changed, 1, { type: "requestUndo" }, changed.opened + 1);
  const reverted = act(
    asked,
    0,
    { type: "reply", requestId: asked.version, accept: true },
    changed.opened + 2,
  );
  expect(reverted.line).toEqual(before.line);
  expect(reverted.clocks).toEqual(before.clocks);
  expect(x.project(reverted, null).ruling).toEqual({ ...request, elapsed: 3 });
  const end = playLine(restore(reverted), "f4d4");
  expect(end.outcome).toEqual(repeated.outcome);
  expect(replay(end, 27)).toEqual(replay(repeated, 27));
  expect(x.project(end, null).line).toEqual(x.project(repeated, null).line);
});

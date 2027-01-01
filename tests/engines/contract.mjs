import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";

// 只比较服务端契约的可观察结果。失败日志不输出快照、牌或随机序列。
function same(a, b, what) {
  assert.ok(isDeepStrictEqual(a, b), what);
}
export function context(now, seed) {
  const draws = [];
  return {
    draws,
    ctx: {
      now,
      random(max) {
        assert.ok(Number.isSafeInteger(max) && max > 0);
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
        const n = seed % max;
        draws.push([max, n]);
        return n;
      },
    },
  };
}

export function verifyEngine({
  engine,
  input,
  seats,
  first,
  assertViews,
  assertResult,
  seed = 11,
  adjudicateAtDeadline = false,
}) {
  assert.ok(seats.length > 1 && new Set(seats).size === seats.length);
  function observe(s) {
    const before = structuredClone(engine.snapshot(s));
    const wire = JSON.parse(JSON.stringify(before));
    const copy = engine.restore(wire);
    const inspect = (state) => ({
      publicView: engine.project(state, null),
      personal: seats.map((i) => engine.project(state, i)),
      timer: engine.timer(state),
      result: engine.finish(state),
    });
    const views = inspect(s);
    assertViews(views);
    same(inspect(copy), views, "恢复后公开、本人、时钟或结果不一致");
    same(engine.snapshot(copy), before, "快照往返不同");
    same(engine.snapshot(s), before, "投影或快照改动了原局");
    return { copy, ...views };
  }
  function init(options) {
    const run = () => {
      const { ctx, draws } = context(0, seed);
      const { state, events } = engine.init(structuredClone(options), ctx);
      return { state, events, draws, snapshot: engine.snapshot(state) };
    };
    const a = run(),
      b = run();
    same(a, b, "相同输入与随机序列开局不同");
    return a.state;
  }
  function rejected(s, invoke, now) {
    const before = structuredClone(engine.snapshot(s));
    const { ctx, draws } = context(now, seed);
    assert.ok(invoke(s, ctx) === null, "应拒绝的输入被受理");
    assert.equal(draws.length, 0, "拒绝路径消耗了随机值");
    same(engine.snapshot(s), before, "拒绝路径改变了状态");
  }
  function transition(s, invoke, now) {
    const before = structuredClone(engine.snapshot(s));
    const { copy } = observe(s);
    const run = (state) => {
      const { ctx, draws } = context(now, seed + 1);
      const step = invoke(state, ctx);
      assert.ok(step && Array.isArray(step.events), "合法转换未被受理");
      return { ...step, draws, snapshot: engine.snapshot(step.state) };
    };
    const a = run(s),
      b = run(copy);
    same(engine.snapshot(s), before, "合法转换原地修改输入");
    same(a, b, "恢复后重演的事件、随机进度或状态不同");
    observe(a.state);
    return a.state;
  }
  const s = init(input);
  const start = observe(s);
  assert.ok(start.timer && start.timer.deadline > 1 && start.result === null);
  const command = first(start);
  assert.ok(seats.includes(command.seat) && command.gameId === input.gameId);
  const apply = (state, ctx) => engine.reduce(state, structuredClone(command), ctx);
  const timeout = (state, ctx) => engine.timeout(state, structuredClone(start.timer), ctx);
  const due = start.timer.deadline;
  if (adjudicateAtDeadline) {
    const expired = transition(s, apply, due);
    const expected = transition(s, timeout, due);
    same(engine.finish(expired), engine.finish(expected), "棋钟已到，不能执行迟到动作");
    same(engine.project(expired, null), engine.project(expected, null), "迟到动作改变了棋盘");
    const result = engine.finish(expired);
    assert.equal(result.reason, "timeout");
    assert.equal(due, 600000);
    assert.equal(result.winner, 1 - start.publicView.red);
    assert.deepEqual(result.clocks, { red: 0, black: 600000 });
    assert.equal(result.plies, 0);
    same(engine.project(expired, null).board, start.publicView.board, "时尽后产生落子");
    assert.equal(engine.timer(expired), null);
    for (const seat of seats)
      same(engine.project(expired, seat), engine.project(expected, seat), "时尽双方投影不同");
    rejected(expired, timeout, due + 1);
    rejected(expired, apply, due + 1);
  } else rejected(s, apply, due);
  rejected(s, timeout, due - 1);
  const moved = transition(s, apply, 1);
  rejected(moved, apply, 1);
  rejected(observe(moved).copy, apply, 1);
  const timed = transition(s, timeout, due);
  rejected(timed, timeout, due);
  let done = transition(s, (state, ctx) => engine.leave(state, [...seats], ctx), 1);
  // 麻将等玩法的固定窗必须先封口，不能把私下离席当成立即终局。
  for (let count = 0; count < 3 && engine.finish(done) === null; count++) {
    const timer = engine.timer(done);
    assert.ok(timer);
    done = transition(done, (state, ctx) => engine.timeout(state, timer, ctx), timer.deadline);
  }
  const end = observe(done);
  assert.ok(end.result !== null && end.timer === null);
  assertResult(end.result);
  rejected(done, timeout, due);
  const next = init({ ...input, gameId: `${input.gameId}-next` });
  const reset = observe(next);
  assert.ok(reset.result === null && reset.timer !== null);
  rejected(next, apply, 1);
  same(engine.snapshot(done), engine.snapshot(end.copy), "重开影响上局结果");
  return { start, reset };
}

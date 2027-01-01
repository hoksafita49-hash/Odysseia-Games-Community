import assert from "node:assert/strict";
import { test } from "node:test";
import { context, verifyEngine } from "../engines/contract.mjs";
import { compareTable, gameView } from "./projection.mjs";

// 通过公开 SDK 驱动骗子酒馆，缺少引擎依赖时明确报告。
const { bluffEngine: engine } = await import("@odysseia/bluff-deck");
const seats = [0, 1, 2, 3];
const challenge = { type: "challenge" };
const play = (...cards) => ({ type: "play", cardIds: cards.map((c) => c.id) });
const gameId = "y03-independent-test";
const input = { gameId, ruleVersion: "Y-0.3", turnMs: 20000 };
function tape(seed, roll) {
  const { ctx, draws } = context(0, seed);
  return {
    count: () => draws.length,
    random(max) {
      const n = ctx.random(max);
      if (max === 100 && roll !== undefined) return roll - 1;
      return n;
    },
  };
}
function setup(seed = 20144) {
  return engine.init(input, { now: 0, ...tape(seed) }).state;
}
const timer = (s) => engine.timer(s);
const clock = (now, options = {}) => ({ now, ...tape(42), ...options });
const view = (s, i = null) => engine.project(s, i);
function inspect(s) {
  const publicView = view(s);
  gameView(publicView, null);
  const table = seats.map((i) => view(s, i));
  compareTable(table);
  for (const v of table) assert.deepEqual({ ...v, hand: [], legal: [] }, publicView);
  const copy = engine.restore(JSON.parse(JSON.stringify(engine.snapshot(s))));
  for (const i of [...seats, null]) assert.deepEqual(view(copy, i), view(s, i));
  assert.deepEqual(timer(copy), timer(s));
  assert.deepEqual(engine.finish(copy), engine.finish(s));
  return table;
}
let next = 0;
const command = (s, action, seat = view(s).actor) => ({
  gameId,
  actionId: `test-${++next}`,
  expectedVersion: engine.snapshot(s).stateVersion,
  seat,
  action,
});
function accepted(s, action, ctx = clock(1)) {
  const copy = structuredClone(engine.snapshot(s));
  const result = engine.reduce(s, command(s, action), ctx);
  assert.ok(result);
  assert.deepEqual(engine.snapshot(s), copy);
  inspect(result.state);
  return result.state;
}
function unchanged(s, fn, now = 1) {
  const before = structuredClone(engine.snapshot(s));
  const random = tape(3);
  assert.equal(fn({ now, ...random }), null);
  assert.equal(random.count(), 0);
  assert.deepEqual(engine.snapshot(s), before);
}
function reject(s, c, now = 1) {
  unchanged(s, (ctx) => engine.reduce(s, c, ctx), now);
}
function findOpening(predicate) {
  for (let seed = 1; seed <= 2048; seed++) {
    const s = setup(seed);
    const a = view(s).actor;
    const p = view(s, a);
    if (predicate(p)) return { s, a, b: (a + 1) % 4, p };
  }
  throw Error("未找到目标发牌样本");
}

test("Y01、Y03 四席五张，只有行动席能提交自己的实体", () => {
  const s = setup(),
    a = view(s).actor,
    b = (a + 1) % 4;
  const table = inspect(s);
  assert.ok(table.every((p) => p.hand.length === 5));
  assert.equal(timer(s).deadline, 20000);
  const [x, y, z, w] = table[a].hand;
  for (const action of [play(), play(x, x), play(x, y, z, w), play(table[b].hand[0]), challenge]) {
    reject(s, command(s, action));
  }
  reject(s, command(s, play(table[b].hand[0]), b));
  const t = accepted(s, play(x));
  reject(t, command(t, challenge, a), 2);
  reject(t, command(t, challenge, (b + 1) % 4), 2);
});
for (const truthful of [true, false]) {
  test(`Y02、Y04 万能牌混出与责任归属 ${truthful}`, () => {
    const { s, a, b, p } = findOpening(
      ({ hand, target }) =>
        target === 8 &&
        hand.some((c) => c.rank === "wild") &&
        hand.filter((c) => c.rank === 8).length >= 2 &&
        hand.some((c) => c.rank === 7),
    );
    const [x, y] = p.hand.filter((c) => c.rank === 8),
      star = p.hand.find((c) => c.rank === "wild"),
      seven = p.hand.find((c) => c.rank === 7);
    const t = accepted(s, play(x, star, truthful ? y : seven));
    const alternative = accepted(s, play(x, star, truthful ? seven : y));
    for (const i of [...seats, null])
      if (i !== a) assert.deepEqual(view(t, i), view(alternative, i));
    assert.deepEqual(view(t).last, { seat: a, count: 3 });
    const u = accepted(t, challenge, clock(2, tape(73, 100)));
    assert.equal(view(u).reveal.penalized, truthful ? b : a);
    assert.deepEqual(view(u).reveal.cards, [8, "wild", truthful ? 8 : 7]);
  });
}
test("Y05、Y16 跟牌或质疑只认首个，旧版本重放不抽值", () => {
  const s = setup(),
    a = view(s).actor;
  const t = accepted(s, play(...view(s, a).hand.slice(0, 3)));
  const b = view(t).actor,
    card = view(t, b).hand[0];
  for (const first of [challenge, play(card)]) {
    const stale = command(t, first === challenge ? play(card) : challenge);
    const u = accepted(t, first, clock(2, tape(7, 100)));
    reject(u, stale, 3);
    const restored = engine.restore(structuredClone(engine.snapshot(u)));
    reject(restored, stale, 3);
    if (first !== challenge) {
      assert.deepEqual(view(u).last, { seat: b, count: 1 });
      const resolved = accepted(u, challenge, clock(4, tape(8, 100)));
      assert.deepEqual(view(resolved).reveal.cards, [card.rank]);
    }
  }
});
test("Y08 截止前后、旧时钟、按发到顺序扣牌", () => {
  const s = setup(),
    a = view(s).actor;
  const t = accepted(s, play(view(s, a).hand[0]), clock(0));
  const due = timer(t),
    b = view(t).actor;
  assert.equal(due.deadline, 20000);
  accepted(t, challenge, clock(19999));
  reject(t, command(t, challenge), 20000);
  unchanged(t, (ctx) => engine.timeout(t, due, ctx), 19999);
  const u = engine.timeout(t, due, clock(20000)).state;
  inspect(u);
  assert.deepEqual(view(u, b).hand, view(t, b).hand.slice(1));
  assert.deepEqual(view(u).last, { seat: b, count: 1 });
  assert.equal(view(u).actor, (b + 1) % 4);
  unchanged(u, (ctx) => engine.timeout(u, due, ctx), 20000);
});
test("Y09 未换人不重置时钟，换人获得完整时限，上手离席重发", () => {
  const s = setup(),
    a = view(s).actor,
    b = (a + 1) % 4,
    c = (a + 2) % 4;
  const leave = (s, i) => engine.leave(s, [i], clock(3000)).state;
  assert.equal(view(leave(s, a)).actor, b);
  const t = accepted(s, play(view(s, a).hand[0]));
  assert.equal(timer(leave(t, c)).deadline, timer(t).deadline);
  const u = leave(t, b);
  assert.equal(view(u).actor, c);
  assert.equal(timer(u).deadline, 23000);
  const redeal = leave(t, a);
  assert.equal(view(redeal).round, view(t).round + 1);
  assert.equal(view(redeal).last, null);
  inspect(redeal);
});
test("Y13、Y14、Y15 同刻离席先裁决，终局不可重开", () => {
  const s = setup();
  const left = engine.leave(s, [0, 1, 3], clock(1)).state;
  assert.equal(engine.finish(left).winner, 2);
  const all = engine.leave(s, seats, clock(1)).state;
  assert.equal(engine.finish(all).winner, null);
  const two = engine.leave(s, [2, 3], clock(1)).state;
  const a = view(two).actor;
  const bad = view(two, a).hand.find((c) => c.rank !== "wild" && c.rank !== view(two).target);
  assert.ok(bad, "样本须有假牌");
  const t = accepted(two, play(bad), clock(2)),
    b = view(t).actor;
  const normal = accepted(t, challenge, clock(3, tape(1, 10)));
  assert.equal(engine.finish(normal).winner, b);
  unchanged(normal, (ctx) => engine.timeout(normal, timer(t), ctx), 21000);
  const same = accepted(t, challenge, clock(3, { ...tape(1, 10), leaving: [b] }));
  assert.equal(engine.finish(same).winner, null);
  assert.equal(view(same).reveal.penalized, a);
});
test("Y06、Y07、Y10 强制质疑和超时，仅翻最后一手", () => {
  const s = setup();
  let state = engine.leave(s, [2, 3], clock(1)).state;
  for (const [i, count] of [3, 3, 2].entries()) {
    const actor = view(state).actor;
    state = accepted(state, play(...view(state, actor).hand.slice(0, count)), clock(i + 2));
  }
  const actor = view(state).actor;
  assert.deepEqual(view(state, actor).legal, ["challenge"]);
  reject(state, command(state, play(view(state, actor).hand[0])), 6);
  const due = timer(state);
  const next = engine.timeout(state, due, clock(due.deadline, tape(8, 100))).state;
  assert.equal(view(next).reveal.cards.length, 2);
  assert.equal(view(next).reveal.challenger, actor);
  unchanged(next, (ctx) => engine.timeout(next, due, ctx), due.deadline);
});
test("共用契约：同输入重演、快照、超时、全退和下一局", () => {
  const { start, reset } = verifyEngine({
    engine,
    input,
    seats,
    first: ({ personal, publicView }) => {
      const seat = publicView.actor;
      return {
        gameId,
        actionId: "opening",
        expectedVersion: 1,
        seat,
        action: play(personal[seat].hand[0]),
      };
    },
    assertViews: ({ publicView, personal, result }) => {
      gameView(publicView, null);
      compareTable(personal, result !== null);
      for (const v of personal) assert.deepEqual({ ...v, hand: [], legal: [] }, publicView);
    },
    assertResult: (r) => {
      assert.equal(r.reason, "all-left");
      assert.equal(r.winner, null);
      assert.equal(r.netNumerators.length, 4);
      assert.equal(
        r.netNumerators.reduce((sum, n) => sum + BigInt(n), 0n),
        0n,
      );
    },
  });
  for (const v of [start, reset]) {
    assert.ok(v.publicView.players.every((p) => p.active && p.count === 5 && p.risk === 10));
    assert.equal(v.publicView.last, null);
    assert.equal(v.publicView.reveal, null);
    assert.equal(v.timer.deadline, 20000);
  }
});

test("Y04 责任人连续受罚，第三罚 35 出局、36 存活", () => {
  // 两席，首家交替。假牌罚出牌者，真牌罚质疑者，保持为同一人。
  for (let seed = 1; seed <= 512; seed++) {
    let s = engine.leave(setup(seed), [2, 3], clock(1)).state;
    const victim = view(s).actor;
    for (const [i, risk] of [10, 20, 35].entries()) {
      const actor = view(s).actor;
      const card = view(s, actor).hand.find(
        (c) => (c.rank === "wild" || c.rank === view(s).target) === (actor !== victim),
      );
      if (!card) break;
      assert.equal(view(s).players.find((p) => p.seat === victim).risk, risk);
      const t = accepted(s, play(card), clock(2 + i * 2));
      const resolve = (roll) => {
        const u = accepted(t, challenge, clock(3 + i * 2, tape(seed, roll)));
        assert.equal(view(u).reveal.penalized, victim);
        assert.equal(view(u).reveal.roll, roll);
        return u;
      };
      if (i === 2) {
        const out = resolve(35),
          survive = resolve(36);
        assert.ok(view(out).reveal.eliminated && engine.finish(out).winner === 1 - victim);
        assert.ok(!view(survive).reveal.eliminated && engine.finish(survive) === null);
        assert.equal(view(survive).players.find((p) => p.seat === victim).risk, 55);
        return;
      }
      s = resolve(100);
    }
  }
  throw Error("未找到连续三次同席受罚样本");
});

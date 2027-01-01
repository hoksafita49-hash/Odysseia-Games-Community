import assert from "node:assert/strict";
import { test } from "node:test";
import { isDeepStrictEqual } from "node:util";
import { context, verifyEngine } from "./contract.mjs";

const { bombParty: l } = await import("@odysseia/bomb-party");
const { xiangqi: x } = await import("@odysseia/xiangqi");
const { doudizhuEngine: d } = await import("@odysseia/doudizhu");
const { standardEngine: m, sichuanEngine: s, sichuanRules } = await import("@odysseia/mahjong");
const free = { timing: "standard", mode: "free" };
const spec = [
  [l, "L-0.3", 3, { count: 3 }, (v) => [v.actor, { type: "draw" }]],
  [
    d,
    "D1-R0.3",
    3,
    { clock: "standard", mode: "free" },
    (v) => [v.actor, { type: "call", yes: true }],
  ],
  [x, "X1", 2, { clock: "standard" }, (v, p) => [v.red, { type: "move", ...p[v.red].legal[0] }]],
  [
    m,
    "M1-R0.3",
    4,
    free,
    (v, p) => [v.dealer, { kind: "discard", tile: p[v.dealer].mine.hand.concealed[0] }],
  ],
  [
    s,
    "M2-R0.3",
    4,
    free,
    (_, p) => [0, { kind: "swap", tiles: sichuanRules.defaultSwap(p[0].mine.hand.concealed) }],
  ],
];
const command = (gameId, seat, expectedVersion, action, actionId = "first") => ({
  gameId,
  seat,
  expectedVersion,
  actionId,
  action,
});
function total(result, count) {
  const net = result.N ?? result.netNumerators ?? result.theory?.numerators;
  assert.ok(Array.isArray(net) && net.length === count);
  assert.equal(
    net.reduce((sum, n) => sum + BigInt(n), 0n),
    0n,
  );
}
for (const [engine, ruleVersion, count, params, choose] of spec) {
  const input = { ...params, gameId: `qa-${ruleVersion}`, ruleVersion };
  test(`${ruleVersion} 受众、时钟、过期、重放及终局`, () => {
    const seats = Array.from({ length: count }, (_, i) => i);
    verifyEngine({
      engine,
      adjudicateAtDeadline: engine === x,
      seats,
      input,
      first: ({ publicView: v, personal: p }) => {
        const [i, a] = choose(v, p);
        return command(input.gameId, i, engine === x ? 1 : (p[i].baseVersion ?? p[i].version), a);
      },
      assertViews: ({ publicView: v, personal: p }) => {
        const ids = new Set();
        for (const [i, mine] of p.entries()) {
          const shared = { ...mine };
          if (engine === x) {
            assert.equal(mine.seat, i);
            for (const key of ["seat", "legal", "pending", "undoUsed"]) {
              assert.ok(!(key in v));
              delete shared[key];
            }
          } else {
            const key = engine === s || engine === m ? "mine" : "self";
            assert.equal(v[key], null);
            const own = mine[key];
            shared[key] = null;
            if (own) {
              if ("seat" in own) assert.equal(own.seat, i);
              const hand = own.hand.concealed ?? own.hand;
              for (const item of hand) {
                const id = typeof item === "number" ? item : item.id;
                assert.ok(id !== undefined && !ids.has(id), "实体跨席重复");
                ids.add(id);
              }
            }
          }
          assert.ok(isDeepStrictEqual(v, shared), "本人私有字段以外的公开投影有差异");
        }
        for (const field of ["deck", "wall", "draws", "journal", "events", "random", "snapshot"])
          assert.ok(!(field in v));
      },
      assertResult: (r) => total(r, count),
    });
  });
}

for (const [seed, type] of [
  [4, "transfer"],
  [34, "take"],
]) {
  test(`L 固定窗 ${type} 只按本人已见版本反制`, () => {
    const { ctx } = context(0, seed);
    const state = l.init({ gameId: "T", ruleVersion: "L-0.3", count: 3 }, ctx).state;
    const v = l.project(state, 0);
    const action = v.self.actions.find((a) => a.type === type && a.target === 1);
    assert.ok(action);
    const start = l.reduce(state, command("T", 0, v.baseVersion, action), ctx).state;
    const first = l.project(start, 1);
    const counter = first.self.actions.find((a) => a.type === "counter");
    assert.ok(counter);
    const reply = command("T", 1, first.baseVersion, counter, "response");
    const left = l.leave(start, [2], { ...ctx, now: 1000 }).state;
    const reconnect = l.restore(JSON.parse(JSON.stringify(l.snapshot(left))));
    assert.deepEqual(l.project(reconnect, 1), first);
    assert.deepEqual(l.timer(reconnect), l.timer(start));
    const apply = (t) => l.reduce(t, reply, { ...ctx, now: 1500 });
    const a = apply(start),
      b = apply(reconnect);
    assert.ok(a && b);
    assert.deepEqual(l.project(a.state, 1), l.project(b.state, 1));
    assert.deepEqual(l.project(b.state, null), l.project(start, null));
    const due = l.timer(b.state);
    const next = l.timeout(b.state, due, { ...ctx, now: due.deadline }).state;
    assert.equal(l.project(next, 0).chain.blocks, 1);
    assert.equal(l.reduce(next, reply, { ...ctx, now: due.deadline + 1 }), null);
  });
}
for (const n of [0, 1, 4]) {
  test(`四川 ${n} 人私下换牌不改变下一窗版本`, () => {
    const { ctx } = context(0, 102);
    const gameId = "window";
    let t = s.init({ ...free, ruleVersion: "M2-R0.3", gameId }, ctx).state;
    const before = s.project(t, null);
    for (let i = 0; i < n; i++) {
      const v = s.project(t, i);
      const action = { kind: "swap", tiles: sichuanRules.defaultSwap(v.mine.hand.concealed) };
      t = s.reduce(t, command(gameId, i, v.version, action, `swap${i}`), ctx).state;
      assert.deepEqual(s.project(t, null), before);
    }
    const timer = s.timer(t);
    t = s.timeout(t, timer, { ...ctx, now: timer.deadline }).state;
    t = s.restore(JSON.parse(JSON.stringify(s.snapshot(t))));
    for (let i = 0; i < 4; i++) {
      const v = s.project(t, i);
      assert.equal(v.version, before.version + 1);
      const c = command(gameId, i, v.version, { kind: "missing", suit: 2 }, `decl${i}`);
      const now = { ...ctx, now: timer.deadline + 1 };
      assert.equal(s.reduce(t, { ...c, expectedVersion: before.version }, now), null);
      t = s.reduce(t, c, now).state;
    }
    const end = s.timer(t);
    t = s.timeout(t, end, { ...ctx, now: end.deadline }).state;
    assert.deepEqual(s.project(t, null).missing, [2, 2, 2, 2]);
  });
}
test("炸弹派对拆弹与秘密放回：本人私锁不影响其他视角与开窗版本", () => {
  const gameId = "blast";
  for (let seed = 1; seed <= 256; seed++) {
    const { ctx } = context(0, seed);
    const start = l.init({ gameId, ruleVersion: "L-0.3", count: 4 }, ctx).state;
    const pub = l.project(start, null),
      a = pub.actor;
    const draw = command(gameId, a, pub.baseVersion, { type: "draw" });
    let state = l.reduce(start, draw, ctx).state;
    if (l.project(state, null).phase !== "blast") continue;
    const defuse = l.project(state, a).self.actions.find((x) => x.type === "defuse");
    if (!defuse) continue;
    for (const [idx, type] of ["defuse", "return"].entries()) {
      const me = l.project(state, a);
      const cmd = command(
        gameId,
        a,
        me.baseVersion,
        me.self.actions.find((x) => x.type === type && (type !== "return" || x.depth === 2)),
        type,
      );
      const now = l.timer(state).deadline - 100;
      const active = l.leave(state, [(a + 2 + idx) % 4], { ...ctx, now: now - 1 }).state;
      const resumed = l.restore(JSON.parse(JSON.stringify(l.snapshot(active))));
      assert.deepEqual(l.project(resumed, a), me);
      const other = (a + 1) % 4,
        publicBefore = l.project(resumed, null),
        before = l.project(resumed, other);
      assert.equal(
        l.reduce(resumed, { ...cmd, expectedVersion: me.baseVersion - 1 }, { ...ctx, now }),
        null,
      );
      const step = l.reduce(resumed, cmd, { ...ctx, now });
      assert.ok(step);
      const saved = l.restore(JSON.parse(JSON.stringify(l.snapshot(step.state))));
      assert.deepEqual(l.project(saved, other), before);
      assert.deepEqual(l.project(saved, null), publicBefore);
      assert.equal(l.project(saved, a).self.locked, type === "return" ? 2 : defuse.id);
      const timer = l.timer(saved);
      state = l.timeout(saved, timer, { ...ctx, now: timer.deadline }).state;
    }
    return;
  }
  assert.fail("缺少合法拆弹样本");
});

test("四川庄家自摸与三家离席同刻结算后不再摸弃", async () => {
  const { deal, createWall } = await import("@odysseia/mahjong");
  const gameId = "same-time",
    all = [0, 1, 2, 3];
  const sent = [
    [36, 37, 38],
    [20, 21, 22],
    [24, 25, 26],
    [16, 17, 18],
  ];
  const dealer = [0, 1, 2, 4, 5, 6, 8, 9, 10, 12, 13, ...sent[0]];
  const slots = deal(createWall(108), 0).hands;
  const pool = createWall(108).filter((i) => !dealer.includes(i) && !sent.flat().includes(i));
  const layout = [];
  for (const i of all) {
    const hand = i === 0 ? dealer : pool.splice(0, 10).concat(sent[i]);
    slots[i].forEach((pos, j) => {
      layout[pos] = hand[j];
    });
  }
  layout.push(...pool);
  const order = createWall(108);
  function random(bound) {
    if (bound === 4 && order.length === 108 && !begun) {
      begun = true;
      return 0;
    }
    if (order.length === 1) return 0;
    assert.equal(bound, order.length);
    const at = order.indexOf(layout[bound - 1]);
    order[at] = order[bound - 1];
    order.pop();
    return at;
  }
  let begun = false;
  let state = s.init({ ...free, ruleVersion: "M2-R0.3", gameId }, { now: 0, random }).state;
  let now = 0;
  for (const action of ["swap", "missing"]) {
    for (const i of all) {
      const v = s.project(state, i);
      const a = action === "swap" ? { kind: "swap", tiles: sent[i] } : { kind: "missing", suit: 2 };
      state = s.reduce(state, command(gameId, i, v.version, a, `${action}${i}`), {
        now,
        random,
      }).state;
    }
    const timer = s.timer(state);
    now = timer.deadline;
    state = s.timeout(state, timer, { now, random }).state;
  }
  const v = s.project(state, 0);
  assert.equal(v.remaining, 55);
  const c = command(gameId, 0, v.version, { kind: "self" }, "win");
  for (const count of [0, 1, 3]) {
    const t = count ? s.leave(state, all.slice(1, count + 1), { now, random }).state : state;
    const after = s.reduce(t, c, { now, random, leaving: all.slice(count + 1) }).state;
    const end = s.restore(JSON.parse(JSON.stringify(s.snapshot(after))));
    assert.equal(s.project(end, null).remaining, 55);
    assert.equal(s.project(end, null).river.length, 0);
    const result = s.finish(end);
    assert.equal(result.reason, "abandoned");
    assert.equal(result.transfers.filter((t) => t.reason === "self").length, 3);
    total(result, 4);
  }
  const continuing = s.reduce(state, c, { now, random, leaving: [2, 3] }).state;
  assert.equal(s.project(continuing, null).remaining, 54);
  assert.equal(s.project(continuing, null).actor, 1);
});

import { expect, it } from "vitest";
import { type Action, bombParty as game, replay, type Seat, version } from "../src/index.js";
import { seeded } from "./seed.js";
import { command, failRandom, Table } from "./table.js";

const A = 0,
  B = 1;

// 从真实开局按时钟抽牌，拆后放底，直至公开余堆数等于存活席数减一。
// 只按本人投影选动作，不在测试中重排牌或补手牌。
function reachBombs(count: number, seed: number) {
  const start = game.init(
    { gameId: "临界", ruleVersion: version, count },
    { now: 0, random: seeded(seed) },
  );
  const t = new Table(start.state);
  t.events.push(...start.events);
  for (let i = 0; i < 100; i++) {
    const pub = game.project(t.s, null);
    if (pub.phase === "act" && pub.remaining === count - 1) {
      expect(pub.actor).toBe(A);
      expect(t.s.deck.every((c) => c.kind === "bomb")).toBe(true);
      expect(pub.players.every((p) => p.out === null)).toBe(true);
      return t;
    }
    if (pub.phase === "return" && pub.actor !== null) {
      const last = game.project(t.s, pub.actor).self?.actions.at(-1);
      if (last?.type !== "return") throw new Error("缺少放底选项");
      t.move(pub.actor, last);
    }
    t.tick();
  }
  throw new Error("未到达指定残局");
}

function timer(t: Table) {
  const active = game.timer(t.s);
  if (!active) throw new Error("应有计时窗口");
  return active;
}

// 以同一到期时刻的原始输入复投，不能再耗随机、再减弹或再生成终局。
function close(t: Table, leaving: Seat[] = []) {
  const old = timer(t);
  expect(game.timeout(t.s, old, t.context(old.deadline - 1))).toBeNull();
  t.tick(leaving);
  const after = game.snapshot(t.s);
  expect(game.timeout(t.s, old, { now: old.deadline, random: failRandom, leaving })).toBeNull();
  expect(game.snapshot(t.s)).toEqual(after);
}

function rejectAtDeadline(t: Table, seat: Seat, action: Action) {
  expect(game.project(t.s, seat).self?.actions).toContainEqual(action);
  t.reject(seat, action, timer(t).deadline);
}

function assertEnd(t: Table, winner: Seat | null, placements: Seat[][], netNumerators: string[]) {
  const result = game.finish(t.s);
  expect(result).toMatchObject({
    winner,
    placements,
    netNumerators,
    denominator: "1",
    amountKind: "weight",
    basis: "netOnly",
    edges: [],
  });
  expect(result?.outcomes.reduce((n, p) => n + p.winsDelta, 0)).toBe(winner === null ? 0 : 1);
  expect(game.timer(t.s)).toBeNull();
  expect(game.project(t.s, null)).toMatchObject({
    phase: "end",
    actor: null,
    baseVersion: null,
    deadline: null,
  });
  const before = game.snapshot(t.s);
  expect(game.leave(t.s, [B, A], { now: t.s.now, random: failRandom })).toBeNull();
  expect(game.snapshot(t.s)).toEqual(before);
  const restored = game.restore(JSON.parse(JSON.stringify(before)));
  const replayed = replay(null, JSON.parse(JSON.stringify(t.events)));
  for (const final of [restored, replayed]) {
    expect(final).toEqual(t.s);
    expect(game.finish(final)).toEqual(result);
  }
}

for (const [count, seed] of [
  [2, 5],
  [5, 2],
] as const) {
  const five = count === 5;

  it(`${count} 人临界行动窗按本人投影逐项试走，同令换席或过期均拒绝`, () => {
    const t = reachBombs(count, seed);
    const saved = game.snapshot(t.s);
    const view = game.project(t.s, A);
    const actions = view.self?.actions;
    if (!actions || view.deadline === null || view.baseVersion === null)
      throw new Error("缺少行动窗口");
    const kinds = actions.map((a) => a.type).sort();
    expect(kinds).toEqual(
      five
        ? ["draw", "peek", "shuffle", "skip", "take", "transfer"]
        : ["draw", "peek", "skip", "take", "transfer"],
    );
    for (const { seat } of view.players.slice(1)) {
      expect(game.project(t.s, seat).self?.actions).toEqual([]);
    }
    for (const action of actions) {
      const cmd = command(t.s, A, action);
      const now = view.deadline - 1;
      expect(game.reduce(t.s, { ...cmd, seat: B }, { now, random: failRandom })).toBeNull();
      rejectAtDeadline(t, A, action);
      const step = game.reduce(t.s, cmd, { now, random: seeded(seed) });
      if (!step) throw new Error(`投影动作被拒绝 ${action.type}`);
      expect(game.reduce(step.state, cmd, { now, random: failRandom })).toBeNull();
      const after = game.project(step.state, A);
      expect(after.baseVersion).toBe(view.baseVersion + 1);
      if (action.type === "transfer" || action.type === "take") {
        expect(action.target).toBe(B);
        expect(after).toMatchObject({
          phase: "counter",
          actor: B,
          chain: { target: B, tool: action.type, blocks: 0 },
        });
      }
      if (action.type === "peek")
        expect(after.self?.peek).toEqual(five ? ["bomb", "bomb"] : ["bomb"]);
      if (action.type === "skip") expect(after.actor).toBe(B);
      if (action.type === "draw") expect(after.phase).toBe("blast");
      if (action.type === "shuffle") {
        expect(after.remaining).toBe(count - 1);
        expect(step.state.deck.map((c) => c.id).sort()).toEqual(t.s.deck.map((c) => c.id).sort());
      }
      expect(game.snapshot(t.s)).toEqual(saved);
    }
  });

  it(`${count} 人只余炸弹，代抽者在反制截止退出，仍拆弹放回再合批`, () => {
    const t = reachBombs(count, seed);
    const mark = t.events.length;
    const bomb = t.s.deck[0];
    const transfer = command(t.s, A, { type: "transfer", target: B });
    t.apply(game.reduce(t.s, transfer, t.context(t.s.now)));
    const due = timer(t).deadline;
    if (five) t.apply(game.leave(t.s, [2], t.context(due - 1)));
    rejectAtDeadline(t, B, { type: "counter" });
    close(t, [B]);
    expect(t.s.phase).toMatchObject({ type: "blast", drawer: B });
    expect(t.s.deck).toHaveLength(count - 2);
    expect(game.project(t.s, B)).toEqual(game.project(t.s, null));
    expect(game.finish(t.s)).toBeNull();
    close(t, five ? [3] : []);
    expect(t.s.phase.type).toBe("return");
    expect(t.s.spent.at(-1)?.kind).toBe("defuse");
    expect(game.finish(t.s)).toBeNull();
    t.s = game.restore(JSON.parse(JSON.stringify(game.snapshot(t.s))));
    const bounds: number[] = [];
    t.random = (bound) => {
      bounds.push(bound);
      return bound - 1;
    };
    close(t, five ? [4, B] : [B]);
    expect(bounds).toEqual(five ? [4, 4, 3, 2, 1] : [1, 1]);
    const effects = t.events.slice(mark).flatMap((e) => e.effects);
    expect(effects.map((e) => e.type)).toEqual([
      "play",
      "draw",
      "play",
      "return",
      ...Array(count - 1).fill("remove"),
      "out",
    ]);
    expect(effects[1]).toEqual({ type: "draw", seat: B, card: bomb });
    expect(effects[3]).toEqual({ type: "return", seat: B, depth: count - 1 });
    expect(effects[4]).toEqual({ type: "remove", card: bomb });
    expect(t.s.deck).toHaveLength(0);
    expect(game.reduce(t.s, transfer, { now: t.s.now, random: failRandom })).toBeNull();
    assertEnd(
      t,
      A,
      [[A], five ? [B, 2, 3, 4] : [B]],
      five ? ["4", "-1", "-1", "-1", "-1"] : ["1", "-1"],
    );
  });

  it(`${count} 人代抽拆弹后保留回合，最后一颗炸弹与同刻全退只裁一次`, () => {
    const t = reachBombs(count, seed);
    const bomb = t.s.deck[0];
    t.move(A, { type: "transfer", target: B });
    close(t, five ? [2] : []);
    const kit = game.project(t.s, B).self?.actions[0];
    if (kit?.type !== "defuse") throw new Error("缺少代抽者拆弹");
    rejectAtDeadline(t, B, kit);
    close(t, five ? [3] : []);
    expect(t.s.spent.at(-1)?.id).toBe(kit.id);
    const put = { type: "return", depth: 1 } as const;
    rejectAtDeadline(t, B, put);
    t.move(B, put, timer(t).deadline - 1);
    t.random = (bound) => bound - 1;
    close(t, five ? [4] : []);
    t.random = failRandom;
    expect(t.s.deck).toEqual([bomb]);
    expect(game.project(t.s, B)).toMatchObject({ phase: "act", actor: B, turn: B, remaining: 1 });
    rejectAtDeadline(t, B, { type: "draw" });
    close(t);
    expect(t.s.deck).toHaveLength(0);
    expect(t.s.phase).toMatchObject({ type: "blast", drawer: B, bomb });
    expect(game.finish(t.s)).toBeNull();
    const prior = game.snapshot(t.s);
    close(t, [B, A]);
    expect(t.events.at(-1)?.effects).toEqual([{ type: "out", seats: [A, B], blast: B }]);
    expect(t.s.players[B]?.out).toBe("blast");
    expect(t.s.players[A]?.out).toBe("left");
    assertEnd(
      t,
      null,
      five
        ? [
            [A, B],
            [2, 3, 4],
          ]
        : [[A, B]],
      five ? ["3", "3", "-2", "-2", "-2"] : ["0", "0"],
    );
    const other = new Table(game.restore(prior));
    close(other, [A, B]);
    expect(other.s).toEqual(t.s);
  });
}

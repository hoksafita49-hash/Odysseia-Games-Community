import { expect, it } from "vitest";
import { bombParty as game, replay, type Seat, type State, version } from "../src/index.js";
import { seeded } from "./seed.js";
import { Table } from "./table.js";

function restore(s: State): State {
  return game.restore(JSON.parse(JSON.stringify(game.snapshot(s))));
}

// 比对完整投影，包括时限、可操作版本、本人可见动作和手牌。
// 私锁期间仅放回者知道深度，偷看后仅偷看者允许收到不同的牌面。
function compare(a: Table, b: Table, allow?: { seat: Seat; field: "locked" | "peek" }) {
  const visible = game.project(a.s, null);
  expect(visible).toEqual(game.project(b.s, null));
  expect(visible.self).toBeNull();
  expect(game.timer(a.s)).toEqual(game.timer(b.s));
  for (const { seat } of visible.players) {
    const x = game.project(a.s, seat);
    const y = game.project(b.s, seat);
    if (allow?.seat === seat) {
      if (!x.self || !y.self) throw new Error("缺少本人投影");
      // 只排除这一项允许不同的内容，其余本人信息和可操作项仍须全部一致。
      expect({ ...x, self: { ...x.self, [allow.field]: null } }).toEqual({
        ...y,
        self: { ...y.self, [allow.field]: null },
      });
    } else expect(x).toEqual(y);
  }
  for (const t of [a, b]) {
    const saved = restore(t.s);
    expect(game.project(saved, null)).toEqual(visible);
    for (const { seat } of visible.players) {
      expect(game.project(saved, seat)).toEqual(game.project(t.s, seat));
    }
    t.s = saved;
  }
}

const A = 0,
  B = 1;
for (const [count, seed] of [
  [2, 23],
  [5, 65],
] as const) {
  it(`${count} 人同局放第二或第三，换席后仅偷看者能分辨，直到公开抽爆`, () => {
    const init = game.init(
      { gameId: "秘密放回", count, ruleVersion: version },
      { now: 0, random: seeded(seed) },
    );
    const left = new Table(init.state);
    const right = new Table(restore(init.state));
    const pair = [left, right] as const;
    const [bomb, first, second] = init.state.deck;
    if (
      bomb?.kind !== "bomb" ||
      !first ||
      !second ||
      first.kind === "bomb" ||
      second.kind === "bomb"
    )
      throw new Error("固定种子的前三张已变化");
    for (const t of pair) {
      t.move(A, { type: "draw" }, 100);
      const kit = game.project(t.s, A).self?.actions[0];
      if (kit?.type !== "defuse") throw new Error("缺少拆弹选项");
      t.move(A, kit, 1100);
    }
    compare(left, right);
    for (const t of pair) t.tick();
    compare(left, right);
    const before = game.project(left.s, null);
    expect(before).toMatchObject({ phase: "return", actor: A, deadline: 11100 });
    for (const [i, t] of pair.entries()) {
      const depth = i + 2;
      const put = game
        .project(t.s, A)
        .self?.actions.find((a) => a.type === "return" && a.depth === depth);
      if (!put) throw new Error("缺少秘密放回选项");
      t.move(A, put, 6000);
      expect(game.project(t.s, null)).toEqual(before);
    }
    compare(left, right, { seat: A, field: "locked" });
    for (const [i, t] of pair.entries()) {
      expect(game.project(t.s, A).self).toMatchObject({ locked: i + 2, actions: [] });
      t.reject(A, { type: "return", depth: 1 }, 7000);
      t.tick();
      expect(t.s.deck[i + 1]).toEqual(bomb);
      expect(game.project(t.s, null)).toMatchObject({ phase: "act", actor: B, turn: B });
    }
    compare(left, right);
    for (const t of pair) t.move(B, { type: "peek" }, 12000);
    compare(left, right, { seat: B, field: "peek" });
    expect(game.project(left.s, B).self?.peek).toEqual([first.kind, "bomb"]);
    expect(game.project(right.s, B).self?.peek).toEqual([first.kind, second.kind]);
    for (const t of pair) {
      t.move(B, { type: "draw" }, 13000);
      expect(game.project(t.s, B).self?.hand.at(-1)).toEqual(first);
    }
    compare(left, right, { seat: B, field: "peek" });
    const next = count === 2 ? A : 2;
    for (const t of pair) {
      expect(game.project(t.s, next).self?.actions).toContainEqual({ type: "draw" });
      t.move(next, { type: "draw" }, 14000);
      expect(replay(null, JSON.parse(JSON.stringify([...init.events, ...t.events])))).toEqual(t.s);
    }
    expect(game.project(left.s, null)).toMatchObject({ phase: "blast", actor: next });
    expect(game.project(right.s, null).phase).toBe("act");
    expect(game.project(right.s, next).self?.hand.at(-1)).toEqual(second);
  });
}

import { expect, it } from "vitest";
import { pack } from "../src/deck.js";
import {
  bombParty as game,
  replay,
  type Seat,
  type Snapshot,
  type State,
  version,
} from "../src/index.js";
import { seeded } from "./seed.js";
import { command, failRandom, Table } from "./table.js";

function inventory(s: State) {
  const cards = [...s.deck, ...s.spent, ...s.players.flatMap((p) => [...p.hand, ...p.sealed])];
  if (s.phase.type === "blast" || s.phase.type === "return") cards.push(s.phase.bomb);
  expect(cards.sort((a, b) => a.id - b.id)).toEqual(pack(s.players.length));
}

function reconnect(t: Table) {
  const before = t.s;
  const saved: Snapshot = JSON.parse(JSON.stringify(game.snapshot(before)));
  t.s = game.restore(saved);
  inventory(t.s);
  expect(game.timer(t.s)).toEqual(game.timer(before));
  const pub = game.project(t.s, null);
  expect(pub).toEqual(game.project(before, null));
  expect(pub.self).toBeNull();
  for (const { seat } of pub.players) {
    const own = game.project(t.s, seat);
    expect(own).toEqual(game.project(before, seat));
    expect({ ...own, self: null }).toEqual(pub);
  }
  return saved;
}

// 固定合法发牌：A 转给 B，B、A 各挡一次，B 代抽首张炸弹。
// 三至五人分别在反制、拆弹和放回窗追加待退席。两人局在放回私锁后由 A 退出。
for (const [count, seed] of [
  [2, 362],
  [3, 282],
  [4, 425],
  [5, 76],
] as const) {
  it(`${count} 人跨窗恢复到终局，种子 ${seed}`, () => {
    const random = seeded(seed);
    const init = game.init(
      { gameId: `G2-${count}`, count, ruleVersion: version },
      { now: 0, random },
    );
    const bomb = init.state.deck[0];
    expect(bomb?.kind).toBe("bomb");
    const t = new Table(init.state);
    inventory(t.s);
    const checkpoints: Snapshot[] = [];
    const A = 0,
      B = 1;
    // 待退未公示时，仍可用退前看到的命令，已锁操作重连后不能改选。
    function lock(
      cmd: ReturnType<typeof command>,
      value: string | number,
      at: number,
      leaving?: Seat,
    ) {
      const { seat } = cmd;
      const other = seat === A ? B : A;
      inventory(t.s);
      const start = game.project(t.s, seat);
      const observer = game.project(t.s, other);
      const pub = game.project(t.s, null);
      const timer = game.timer(t.s);
      if (!timer) throw new Error("缺少固定窗");
      expect(start.self?.actions).toContainEqual(cmd.action);
      if (leaving !== undefined) {
        t.apply(game.leave(t.s, [leaving], t.context(at - 100)));
        checkpoints.push(reconnect(t));
        expect(game.project(t.s, leaving)).toEqual(pub);
        expect(game.project(t.s, seat)).toEqual(start);
      }
      t.apply(game.reduce(t.s, cmd, t.context(at)));
      checkpoints.push(reconnect(t));
      expect(game.project(t.s, null)).toEqual(pub);
      expect(game.timer(t.s)).toEqual(timer);
      expect(game.project(t.s, other)).toEqual(observer);
      expect(game.project(t.s, seat)).toMatchObject({
        baseVersion: cmd.expectedVersion,
        self: { locked: value, actions: [] },
      });
      expect(game.reduce(t.s, cmd, t.context(at + 1))).toBeNull();
      expect(game.timeout(t.s, timer, t.context(timer.deadline - 1))).toBeNull();
      return timer;
    }
    t.move(A, { type: "transfer", target: B });
    const counter = command(t.s, B, { type: "counter" });
    const first = lock(counter, "counter", 1500, count >= 3 ? 2 : undefined);
    t.tick();
    expect(game.timeout(t.s, first, t.context(4000))).toBeNull();
    lock(command(t.s, A, { type: "counter" }), "counter", 5500);
    t.tick();
    expect(game.reduce(t.s, { ...counter, actionId: "首层迟到" }, t.context(8100))).toBeNull();
    lock(command(t.s, B, { type: "pass" }), "pass", 9500);
    t.tick();
    expect(t.s.now).toBe(12000);
    expect(t.s.phase).toMatchObject({ type: "blast", drawer: B, bomb });
    const kit = game.project(t.s, B).self?.actions[0];
    if (kit?.type !== "defuse") throw new Error("起手拆弹缺失");
    const defuse = command(t.s, B, kit);
    lock(defuse, kit.id, 13500, count >= 4 ? 3 : undefined);
    t.tick();
    expect(t.s.spent.at(-1)?.id).toBe(kit.id);
    expect(t.s.phase).toMatchObject({ type: "return", drawer: B, bomb });
    const put = command(t.s, B, { type: "return", depth: 1 });
    const timer = lock(put, 1, 18500, count === 5 ? 4 : undefined);
    if (count === 2) {
      t.apply(game.leave(t.s, [A], t.context(19000)));
      checkpoints.push(reconnect(t));
      expect(game.project(t.s, B).self?.locked).toBe(1);
    }
    // 不提供缺选放回的随机槽位。每次只允许从剩余炸弹中移走末颗。
    const bounds: number[] = [];
    t.random = (bound) => {
      bounds.push(bound);
      return bound - 1;
    };
    t.tick();
    t.random = failRandom;
    inventory(t.s);
    expect(t.s.now).toBe(23000);
    expect(bounds).toEqual(
      count === 2 ? [1] : Array.from({ length: count - 2 }, (_, i) => count - 1 - i),
    );
    expect(t.events.at(-1)?.effects[0]).toEqual({ type: "return", seat: B, depth: 1 });
    expect(game.timeout(t.s, timer, t.context(23000))).toBeNull();
    if (count > 2) {
      expect(t.s.eliminated).toEqual([Array.from({ length: count - 2 }, (_, i) => i + 2)]);
      expect(t.s.deck[0]).toEqual(bomb);
      expect(game.project(t.s, B)).toMatchObject({ phase: "act", turn: B, actor: B });
      t.move(B, { type: "draw" }, 24000);
      expect(t.s.phase).toMatchObject({ type: "blast", drawer: B, bomb });
      expect(game.reduce(t.s, defuse, t.context(24500))).toBeNull();
      t.tick();
    }
    const expected = game.finish(t.s);
    expect(expected?.winner).toBe(count === 2 ? B : A);
    expect(expected?.placements).toEqual(
      count === 2 ? [[B], [A]] : [[A], [B], Array.from({ length: count - 2 }, (_, i) => i + 2)],
    );
    expect(expected?.netNumerators.map(Number).reduce((a, b) => a + b, 0)).toBe(0);
    expect(game.timer(t.s)).toBeNull();
    inventory(t.s);
    const log: typeof t.events = JSON.parse(JSON.stringify([...init.events, ...t.events]));
    for (const saved of [null, ...checkpoints]) {
      const end = replay(saved, log.slice(saved?.eventSeq ?? 0));
      expect(end).toEqual(t.s);
      expect(game.finish(end)).toEqual(expected);
      expect(game.reduce(end, put, t.context(end.now))).toBeNull();
      expect(game.timeout(end, timer, t.context(end.now))).toBeNull();
    }
  });
}

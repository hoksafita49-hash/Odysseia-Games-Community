import { expect, it } from "vitest";
import { bombParty as game, replay, type Seat, version } from "../src/index.js";
import { command, fixture, Table, tape } from "./table.js";

function reconnect(t: Table, seat: Seat) {
  const before = game.project(t.s, seat);
  t.s = game.restore(JSON.parse(JSON.stringify(game.snapshot(t.s))));
  expect(game.project(t.s, seat)).toEqual(before);
}

for (const [tool, seed] of [
  ["transfer", 4],
  ["take", 34],
] as const) {
  it(`R-L 固定窗 ${tool} 无关席退出不改变已发出的反制命令`, () => {
    let x: number = seed;
    const random = (bound: number) => {
      x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
      return x % bound;
    };
    const init = game.init({ gameId: "T", count: 3, ruleVersion: version }, { now: 0, random });
    const t = new Table(init.state, random);
    t.move(0, { type: tool, target: 1 });
    const view = game.project(t.s, 1);
    expect(view.self?.actions).toContainEqual({ type: "counter" });
    const cmd = command(t.s, 1, { type: "counter" });
    expect(cmd.expectedVersion).toBe(2);
    const timer = game.timer(t.s);
    expect(timer).toMatchObject({ windowId: "T:2", deadline: 4000 });
    const control = game.reduce(t.s, cmd, t.context(1500));
    if (!control) throw new Error("无待退席时应能反制");
    t.apply(game.leave(t.s, [2], t.context(1000)));
    expect(game.project(t.s, 1)).toEqual(view);
    expect(game.timer(t.s)).toEqual(timer);
    reconnect(t, 1);
    expect(command(t.s, 1, { type: "counter" })).toEqual(cmd);
    expect(game.reduce(t.s, { ...cmd, expectedVersion: 3 }, t.context(1500))).toBeNull();
    t.apply(game.reduce(t.s, cmd, t.context(1500)));
    expect(game.project(t.s, 1)).toEqual(game.project(control.state, 1));
    expect(game.project(t.s, null).baseVersion).toBe(2);
    expect(game.snapshot(t.s).eventSeq).toBe(4);
    reconnect(t, 1);
    t.reject(1, { type: "pass" }, 2000);
    t.tick();
    expect(game.project(t.s, 0)).toMatchObject({
      baseVersion: 3,
      actor: 0,
      chain: { blocks: 1 },
      deadline: 8000,
    });
    t.tick();
    const effects = t.events.flatMap((e) => e.effects);
    expect(effects.filter((e) => e.type === "exchange")).toEqual([]);
    expect(effects.filter((e) => e.type === "draw").map((e) => e.seat)).toEqual(
      tool === "transfer" ? [0] : [],
    );
    expect(replay(null, JSON.parse(JSON.stringify([...init.events, ...t.events])))).toEqual(t.s);
  });
}

it("拆弹与秘密放回的私锁、待退、重连均沿用各自开窗版本", () => {
  const t = new Table(fixture(["拆拆", "跳", "看", "洗"], "爆看爆洗爆"), tape([1, 1]));
  t.move(0, { type: "draw" });
  const before = game.snapshot(t.s);
  const me = game.project(t.s, 0);
  const kit = me.self?.actions.at(-1);
  if (kit?.type !== "defuse") throw new Error("缺少可用拆弹");
  const defuse = command(t.s, 0, kit);
  const publicBlast = game.project(t.s, null);
  t.apply(game.leave(t.s, [2], t.context(1000)));
  reconnect(t, 0);
  expect(game.project(t.s, 0)).toEqual(me);
  t.apply(game.reduce(t.s, defuse, t.context(1500)));
  reconnect(t, 0);
  expect(game.project(t.s, 0).self?.locked).toBe(kit.id);
  expect(game.project(t.s, null)).toEqual(publicBlast);
  t.tick();
  expect(t.s.spent.at(-1)?.id).toBe(kit.id);
  const put = command(t.s, 0, { type: "return", depth: 2 });
  expect(put.expectedVersion).toBe(defuse.expectedVersion + 1);
  const publicReturn = game.project(t.s, null);
  t.apply(game.leave(t.s, [3], t.context(6000)));
  reconnect(t, 0);
  expect(
    game.reduce(t.s, { ...put, expectedVersion: defuse.expectedVersion }, t.context(6200)),
  ).toBeNull();
  t.apply(game.reduce(t.s, put, t.context(6500)));
  reconnect(t, 0);
  expect(game.project(t.s, 0).self?.locked).toBe(2);
  expect(game.project(t.s, null)).toEqual(publicReturn);
  t.reject(0, { type: "return", depth: 1 }, 6700);
  t.tick();
  expect(t.s.deck[1]?.kind).toBe("bomb");
  expect(t.s.eliminated).toEqual([[2, 3]]);
  expect(replay(before, JSON.parse(JSON.stringify(t.events.slice(1))))).toEqual(t.s);
});

it("同席再获反制权时，首层迟到的放行不能作用于第三层", () => {
  const t = new Table(fixture(["转挡", "挡挡"], "爆"));
  t.move(0, { type: "transfer", target: 1 });
  const stale = command(t.s, 1, { type: "pass" });
  t.move(1, { type: "counter" });
  t.tick();
  t.move(0, { type: "counter" });
  t.tick();
  reconnect(t, 1);
  expect(game.project(t.s, 1).baseVersion).toBe(stale.expectedVersion + 2);
  expect(game.reduce(t.s, stale, t.context(8500))).toBeNull();
  t.move(1, { type: "pass" }, 8500);
});
it("普通窗公开离席重算下家，保留截止时间并拒绝旧抽牌命令", () => {
  const t = new Table(fixture(["转", "跳", "看"], "爆洗爆"), tape([0]));
  const stale = command(t.s, 0, { type: "draw" });
  const first = game.project(t.s, 0);
  expect(first.self?.actions).toContainEqual({ type: "transfer", target: 1 });
  t.apply(game.leave(t.s, [1], t.context(1000)));
  const current = game.project(t.s, 0);
  expect(current.deadline).toBe(first.deadline);
  expect(current.baseVersion).toBe(stale.expectedVersion + 1);
  expect(current.self?.actions).toContainEqual({ type: "transfer", target: 2 });
  expect(game.reduce(t.s, stale, t.context(1500))).toBeNull();
  t.move(0, { type: "draw" }, 1500);
});

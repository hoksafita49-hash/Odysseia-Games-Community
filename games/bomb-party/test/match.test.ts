import { expect, it } from "vitest";
import { bombParty as game, replay, type Seat, version } from "../src/index.js";
import { fixture, show, Table, tape } from "./table.js";

// 从教学样本的目标牌序反推每次洗牌的槽位，不依赖推演脚本的随机源。
function choices(initial: string, final: string) {
  const cards = Array.from(initial);
  const rolls: number[] = [];
  for (let i = cards.length - 1; i > 0; i--) {
    const desired = final.charAt(i);
    const j = cards.indexOf(desired);
    const last = cards.pop();
    if (j < 0 || last === undefined) throw new Error("教学牌序不匹配");
    if (j < i) cards[j] = last;
    rolls.push(j);
  }
  expect(cards[0]).toBe(final[0]);
  return rolls;
}
it("L20970 按教学牌序复核 15 回合与 176 秒终局", () => {
  const s = fixture(
    ["拆看看跳看", "拆跳跳转挡", "拆取跳挡洗"],
    "挡看爆洗转洗挡拆跳转转看转看挡跳拆挡爆取看取洗挡挡转",
  );
  const rolls = [0];
  const t = new Table(s, tape(rolls));
  const A = 0,
    B = 1,
    C = 2;
  function check(seconds: number, left: number, hands: string) {
    expect(t.s.now).toBe(seconds * 1000);
    expect(t.s.deck.length).toBe(left);
    expect(t.s.players.map((p) => (p.out ? "—" : show(p.hand))).join("/")).toBe(hands);
  }
  function transfer(seat: Seat, target: Seat, at: number) {
    t.move(seat, { type: "transfer", target }, at);
    t.move(target, { type: "counter" });
    t.tick();
    t.move(seat, { type: "counter" });
    t.tick();
    t.tick();
  }
  function defuse(seat: Seat) {
    t.tick();
    t.move(seat, { type: "return", depth: 1 });
    t.tick();
  }
  t.move(A, { type: "peek" }, 3000);
  expect(game.project(t.s, A).self?.peek).toEqual(["counter", "peek"]);
  t.move(A, { type: "skip" }, 9000);
  check(9, 26, "拆看看/拆跳跳转挡/拆取跳挡洗");
  t.move(B, { type: "draw" }, 15000);
  check(15, 25, "拆看看/拆跳跳转挡挡/拆取跳挡洗");
  t.move(C, { type: "take", target: A }, 18000);
  t.tick();
  t.move(C, { type: "skip" }, 28000);
  check(28, 25, "看看/拆跳跳转挡挡/拆挡洗拆");
  t.move(A, { type: "peek" }, 31000);
  t.move(A, { type: "draw" }, 37000);
  check(37, 24, "看看/拆跳跳转挡挡/拆挡洗拆");
  transfer(B, C, 43000);
  defuse(C);
  check(66, 24, "看看/拆跳跳挡/洗拆");
  t.move(C, { type: "draw" }, 72000);
  defuse(C);
  check(83, 24, "看看/拆跳跳挡/洗");
  t.move(A, { type: "peek" }, 86000);
  t.move(A, { type: "draw" }, 92000);
  t.tick();
  check(97, 23, "—/拆跳跳挡/洗");
  t.move(B, { type: "draw" }, 103000);
  check(103, 22, "—/拆跳跳挡洗/洗");
  t.move(C, { type: "draw" }, 109000);
  check(109, 21, "—/拆跳跳挡洗/洗转");
  t.move(B, { type: "draw" }, 115000);
  check(115, 20, "—/拆跳跳挡洗洗/洗转");
  t.move(C, { type: "draw" }, 121000);
  check(121, 19, "—/拆跳跳挡洗洗/洗转挡");
  t.move(B, { type: "skip" }, 127000);
  check(127, 19, "—/拆跳挡洗洗/洗转挡");
  const sorted = "挡爆转转看转跳看跳拆洗挡拆挡挡看转取取";
  rolls.push(...choices(show(t.s.deck), sorted));
  t.move(C, { type: "shuffle" }, 130000);
  expect(show(t.s.deck)).toBe(sorted);
  t.move(C, { type: "draw" }, 136000);
  check(136, 18, "—/拆跳挡洗洗/转挡挡");
  t.move(B, { type: "draw" }, 142000);
  defuse(B);
  check(153, 18, "—/跳挡洗洗/转挡挡");
  transfer(C, B, 159000);
  t.tick();
  check(176, 17, "—/—/挡");
  expect(game.finish(t.s)).toMatchObject({
    winner: C,
    placements: [[C], [B], [A]],
    netNumerators: ["-2", "0", "2"],
    denominator: "1",
    amountKind: "weight",
    basis: "netOnly",
    edges: [],
  });
  expect(rolls).toEqual([]);
  expect(replay(game.snapshot(s), t.events)).toEqual(t.s);
  expect(t.s.spent.length + t.s.players.flatMap((p) => p.sealed).length).toBe(23);
});

it.each([2, 3, 4, 5])("%i 人连续开新局，默认超时直至唯一赢家，开局及中途快照均可回放", (count) => {
  for (let i = 0; i < 12; i++) {
    let seed = 100 + i;
    const random = (bound: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % bound;
    };
    const input = { gameId: `试桌-${count}-${i}`, count, ruleVersion: version } as const;
    const init = game.init(input, { now: 0, random });
    const t = new Table(init.state, random);
    expect(game.finish(t.s)).toBeNull();
    expect(t.s.version).toBe(1);
    expect(t.s.eliminated).toEqual([]);
    t.tick();
    const mid = game.snapshot(t.s);
    while (t.s.phase.type !== "end" && t.events.length < 100) t.tick();
    const result = game.finish(t.s);
    expect(result?.winner).toBeTypeOf("number");
    expect(result?.netNumerators.map(Number).reduce((a, b) => a + b, 0)).toBe(0);
    expect(result?.placements.flat().sort()).toEqual(Array.from({ length: count }, (_, j) => j));
    expect(replay(null, [...init.events, ...t.events])).toEqual(t.s);
    expect(replay(mid, t.events.slice(1))).toEqual(t.s);
    expect(game.timer(t.s)).toBeNull();
    expect(game.project(t.s, null).self).toBeNull();
  }
});

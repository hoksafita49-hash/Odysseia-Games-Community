import { expect, it } from "vitest";
import { doudizhuEngine as game, type Seat, type State } from "../src/index.js";
import {
  act,
  command,
  ctx,
  doubleWindow,
  fixture,
  leadAgain,
  leave,
  need,
  pass,
  play,
  tick,
} from "./fixtures.js";

function verify(s: State, amounts: number[], stats: number[][]) {
  const r = need(game.finish(s));
  expect(r.amountKind).toBe("weight");
  expect(r.denominator).toBe("1");
  expect(r.netNumerators.map((n) => Number(n) * 50)).toEqual(amounts);
  expect(r.outcomes.map((x) => [x.winsDelta, x.gamesDelta])).toEqual(stats);
  const sums = [0, 0, 0];
  for (const edge of r.edges) {
    sums[edge.from] = need(sums[edge.from]) - Number(edge.numerator);
    sums[edge.to] = need(sums[edge.to]) + Number(edge.numerator);
  }
  expect(sums.map(String)).toEqual(r.netNumerators);
  expect(game.timer(s)).toBeNull();
  expect(game.finish(game.restore(JSON.parse(JSON.stringify(game.snapshot(s)))))).toEqual(r);
  return r;
}
const win = [1, 1],
  loss = [0, 1],
  excluded = [0, 0];
function asym(s: State) {
  return tick(act(doubleWindow(s, true), 1, { type: "double", yes: true }));
}

it("D01、T07 地主二抢春天，末手优先于同刻离席，结论只生效一次", () => {
  let s = asym(fixture("345678899TTJJJQQQKKK"));
  for (const hand of ["34567", "8899TT", "JJJQQQ"]) s = leadAgain(s, hand);
  const cmd = command(s, 0, { type: "play", cards: s.board.hands[0] });
  const end = need(game.reduce(s, cmd, ctx(8001, [1]))).state;
  const r = verify(end, [1200, -800, -400], [win, loss, loss]);
  expect(r.spring).toBe("spring");
  expect(r.plays).toEqual([4, 0, 0]);
  expect(r.edges.map((e) => e.capped)).toEqual([16, 8]);
  expect(r.leaving).toEqual([]);
  expect(game.reduce(end, cmd, ctx(8001))).toBeNull();
  expect(game.leave(end, [1], ctx(8001))).toBeNull();
  expect(game.finish(need(game.reduce(s, cmd, ctx(8001))).state)).toEqual(r);
});

it("D02 反春，飞机拆对双翼，赢家两条边反向", () => {
  let s = asym(fixture("3", "43334445556667788"));
  s = pass(pass(play(play(s, "3"), "4")));
  const r = verify(play(s, "3334445556667788"), [-1200, 800, 400], [loss, win, win]);
  expect(r.spring).toBe("reverseSpring");
  expect(r.finisher).toBe(1);
  expect(r.edges.map((e) => [e.from, e.to])).toEqual([
    [0, 1],
    [0, 2],
  ]);
});

it("D03 单农民退出只付本人边，保护席不计分母", () => {
  let s = doubleWindow(fixture());
  for (const seat of [0, 2] as const) s = act(s, seat, { type: "double", yes: true });
  const r = verify(leave(tick(s), [1], 8100), [100, -100, 0], [win, loss, excluded]);
  expect(r.multipliers.map((e) => e.raw)).toEqual([2, 4]);
  expect(r.edges).toHaveLength(1);
  expect(r.outcomes[2].protected).toBe(true);
});

it("D04 最后一手王炸计入，封顶前 32/16，农民曾成功出牌不算春天", () => {
  let s = asym(fixture("333456789TJQKA2222XY", "5"));
  s = play(s, "3");
  s = play(s, "5");
  s = pass(s);
  s = leadAgain(s, "2222");
  for (const hand of ["456789TJQKA", "33"]) s = leadAgain(s, hand);
  const r = verify(play(s, "XY"), [1600, -800, -800], [win, loss, loss]);
  expect(r.multipliers.map((e) => [e.raw, e.capped])).toEqual([
    [32, 16],
    [16, 16],
  ]);
  expect(r.spring).toBeNull();
  expect(r.edges[0]?.factorSources).toHaveLength(5);
});

it("D05 角色未定，同刻退出不结边，未退出者排除", () => {
  const s = act(fixture(), 0, { type: "call", yes: true });
  const r = verify(leave(s, [2, 1], 1), [0, 0, 0], [excluded, loss, loss]);
  expect(r.landlord).toBeNull();
  expect(r.edges).toEqual([]);
});

it("D06 截止前退出到点取消全窗，恰到点先揭再结退", () => {
  const s = act(doubleWindow(fixture()), 1, { type: "double", yes: true }, 100);
  const pending = leave(s, [2], 7999);
  expect(game.finish(pending)).toBeNull();
  expect(game.project(pending, null)).toEqual(game.project(s, null));
  expect(
    game.reduce(pending, command(pending, 0, { type: "double", yes: true }), ctx(7999)),
  ).toBeNull();
  const cancel = verify(tick(pending), [50, 0, -50], [win, excluded, loss]);
  expect(cancel.history.some((f) => f.type === "reveal")).toBe(false);
  expect(cancel.multipliers.map((e) => e.raw)).toEqual([1, 1]);
  const reveal = verify(leave(s, [2], 8000), [50, 0, -50], [win, excluded, loss]);
  expect(reveal.multipliers.map((e) => e.raw)).toEqual([2, 1]);
  expect(game.finish(tick(s, [2]))).toEqual(reveal);
});

it.each([
  { batch: [0], amounts: [-100, 50, 50], stats: [loss, win, win] },
  { batch: [1, 2], amounts: [100, -50, -50], stats: [win, loss, loss] },
  { batch: [0, 1], amounts: [0, 0, 0], stats: [loss, loss, excluded] },
  { batch: [0, 1, 2], amounts: [0, 0, 0], stats: [loss, loss, loss] },
] satisfies { batch: Seat[]; amounts: number[]; stats: number[][] }[])(
  "同批退赛 $batch 无额外春天",
  ({ batch, amounts, stats }) => {
    const s = doubleWindow(fixture());
    const r = verify(tick(leave(s, batch, 2000)), amounts, stats);
    expect(r.spring).toBeNull();
    expect(game.finish(leave(tick(s), batch, 9000))?.netNumerators).toEqual(r.netNumerators);
  },
);

it("加倍期间分时多退待确认，保持整窗截止，不推断新的责任", () => {
  const first = leave(doubleWindow(fixture()), [1], 2000);
  for (const seat of [0, 2] as const) {
    const second = leave(first, [seat], 5000);
    expect(game.timer(second)).toEqual(game.timer(first));
    const end = tick(second);
    expect(end.board.phase).toBe("review");
    expect(game.timer(end)).toBeNull();
    expect(game.finish(end)).toBeNull();
    expect(game.project(end, 0).self).toBeNull();
    expect(game.restore(game.snapshot(end))).toEqual(end);
  }
});

it("同点不同花色不能压，大小王可以拆出，四带二不翻倍", () => {
  let s = tick(doubleWindow(fixture("777788XY")));
  s = play(s, "777788");
  expect(game.project(s, null).multipliers.map((x) => x.raw)).toEqual([1, 1]);
  s = pass(pass(s));
  s = play(s, "X");
  expect(s.board.table?.pattern.kind).toBe("single");
  expect(s.board.hands[0]).toContain(53);
  const other = tick(doubleWindow(fixture("34567", "34567")));
  const lead = play(other, "34567");
  const same = command(lead, 1, { type: "play", cards: lead.board.hands[1].slice(0, 5) });
  expect(game.reduce(lead, same, ctx(8000))).toBeNull();
});

it("农民走完前地主已出两手，无反春", () => {
  let s = tick(doubleWindow(fixture("34", "93334445556667788")));
  s = leadAgain(s, "3");
  s = pass(pass(play(play(s, "4"), "9")));
  const r = verify(play(s, "3334445556667788"), [-100, 50, 50], [loss, win, win]);
  expect(r.spring).toBeNull();
});

it("三抢后地主加倍及本人加倍逐边计算，退出只采用公开事件", () => {
  let s = act(fixture(), 0, { type: "call", yes: true });
  for (const seat of [1, 2, 0] as const) s = act(s, seat, { type: "rob", yes: true });
  s = act(act(s, 0, { type: "double", yes: true }), 2, { type: "double", yes: true });
  const r = verify(leave(tick(s), [0], 8001), [-1600, 800, 800], [loss, win, win]);
  expect(r.multipliers.map((m) => m.raw)).toEqual([16, 32]);
  const cancelled = verify(tick(leave(s, [0], 7999)), [-800, 400, 400], [loss, win, win]);
  expect(cancelled.multipliers.map((m) => m.raw)).toEqual([8, 8]);
  expect(cancelled.history.some((f) => f.type === "reveal")).toBe(false);
});

it("末手炸弹与春天各翻一次，使用完整地主手牌", () => {
  const s = tick(doubleWindow(fixture("33344455566677882222")));
  const end = play(leadAgain(s, "3334445556667788"), "2222");
  const result = verify(end, [400, -200, -200], [win, loss, loss]);
  expect(result.history.slice(-3).map((f) => f.type)).toEqual(["play", "spring", "end"]);
  expect(game.project(end, 1).self).toBeNull();
  expect(game.project(end, null).counts).toEqual([0, 17, 17]);
  expect(result.history.filter((f) => f.type === "end")).toHaveLength(1);
});

it("地主为中间席时按原座序输出，保护席无收付", () => {
  let s = act(fixture(), 0, { type: "call", yes: false });
  s = act(s, 1, { type: "call", yes: true });
  s = act(s, 2, { type: "rob", yes: false });
  s = act(s, 2, { type: "double", yes: true });
  const r = verify(leave(tick(s), [2], 9000), [0, 100, -100], [excluded, win, loss]);
  expect(r.landlord).toBe(1);
  expect(r.edges[0]).toMatchObject({ from: 2, to: 1, numerator: "2" });
});

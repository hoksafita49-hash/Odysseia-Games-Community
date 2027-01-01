import { expect, it } from "vitest";
import {
  beats,
  classify,
  doudizhuEngine as game,
  legalActions,
  type Seat,
  type State,
  seats,
} from "../src/index.js";
import { legalPlays } from "../src/plays.js";
import {
  act,
  cards,
  command,
  ctx,
  doubleWindow,
  fixture,
  leave,
  need,
  play,
  tick,
} from "./fixtures.js";

const key = (set: readonly number[]) => [...set].sort((a, b) => a - b).join(",");

it.each([
  ["3333444455XY", "33344466"],
  ["7777888899TT", "66667788"],
  ["333444555678", "44455567"],
  ["44556677882X", "334455"],
  ["JJJQQQKKAA22", "TTTJJJ3344"],
  ["3456789TJQKA2", "34567"],
  ["2222XY", "AAAA"],
  ["33334444", "XY"],
])("穷举 %s 全部实体子集，领出与跟 %s 均无遗漏、重复或非法组合", (text, previous) => {
  const hand = cards(text);
  const top = need(classify(cards(previous)));
  const leads: string[] = [],
    responses: string[] = [];
  for (let mask = 1; mask < 2 ** hand.length; mask++) {
    const chosen = hand.filter((_, i) => (mask & (1 << i)) !== 0);
    const pattern = classify(chosen);
    if (!pattern) continue;
    leads.push(key(chosen));
    if (beats(pattern, top)) responses.push(key(chosen));
  }
  expect([...legalPlays(hand)].map(key).sort()).toEqual(leads.sort());
  expect([...legalPlays([...hand].reverse(), top)].map(key).sort()).toEqual(responses.sort());
});

it.each([
  ["33344422", "44455566", true],
  ["33344455", "333444AA", false],
  ["3334445566", "4445556677", true],
  ["3334445566", "44455567", false],
  ["333444555666", "444555666789", false],
  ["333444555666", "444555666777", true],
  ["333322", "444456", true],
  ["33334455", "44445566", true],
  ["33334455", "444455", false],
  ["3333", "44445566", false],
  ["33334455", "3333", true],
  ["2222", "XY", true],
  ["XY", "XY", false],
] as const)("跟牌 %s → %s 仅比较同型主体，炸弹和王炸例外", (last, next, allowed) => {
  const a = need(classify(cards(last))),
    b = need(classify(cards(next)));
  expect(beats(b, a)).toBe(allowed);
  expect([...legalPlays(cards(next), a)].some((set) => set.length === next.length)).toBe(allowed);
});

it("任意两种四张炸弹严格按点数比较，王炸只可过", () => {
  const bombs = [..."3456789TJQKA2"].map((c) => need(classify(cards(c.repeat(4)))));
  const rocket = need(classify(cards("XY")));
  for (const [i, left] of bombs.entries()) {
    for (const [j, right] of bombs.entries()) expect(beats(left, right)).toBe(i > j);
    expect(beats(rocket, left)).toBe(true);
    expect(beats(left, rocket)).toBe(false);
  }
  const state = play(tick(doubleWindow(fixture("XY"))), "XY");
  expect([...legalActions(state, 1, 8000)]).toEqual([{ type: "pass" }]);
});

it("叫抢、加倍、离席、截止和终局仅生成当前席可交的动作", () => {
  const start = fixture();
  const rob = act(start, 0, { type: "call", yes: true });
  const open = doubleWindow(start);
  const locked = act(open, 1, { type: "double", yes: false }, 500);
  const pending = leave(locked, [1], 2000);
  const review = tick(leave(pending, [2], 5000));
  const end = tick(pending);
  for (const [s, actor, kind] of [
    [start, 0, "call"],
    [rob, 1, "rob"],
    [open, 2, "double"],
  ] as const) {
    const actions = [...legalActions(s, actor, 7999)];
    expect(actions).toEqual([
      { type: kind, yes: false },
      { type: kind, yes: true },
    ]);
    for (const action of actions)
      expect(game.reduce(s, command(s, actor, action), ctx(7999))).not.toBeNull();
    expect([...legalActions(s, actor, 8000)]).toEqual([]);
  }
  expect([...legalActions(start, 1, 0)]).toEqual([]);
  expect([...legalActions(locked, 1, 501)]).toEqual([]);
  expect([...legalActions(locked, 2, 499)]).toEqual([]);
  expect([...legalActions(locked, 2, 500)]).toEqual([...legalActions(open, 2, 500)]);
  expect([...legalActions(open, 3 as Seat, 0)]).toEqual([]);
  for (const state of [pending, review, end]) {
    for (const seat of seats)
      expect([...legalActions(state, seat, state === pending ? 2001 : 8000)]).toEqual([]);
  }
});

function accepted(s: State, seat: Seat) {
  const before = game.snapshot(s);
  const list = [...legalActions(s, seat, 8000)];
  for (const action of list) {
    const step = need(game.reduce(s, command(s, seat, action), ctx(8000)));
    if (action.type === "play")
      expect(step.state.board.hands[seat].length).toBe(
        s.board.hands[seat].length - action.cards.length,
      );
  }
  expect(game.snapshot(s)).toEqual(before);
  return list;
}

it("逐个提交飞机带单的跟牌候选，手中炸弹可拆，双王只可单独合打", () => {
  const s = play(tick(doubleWindow(fixture("33344455", "66667777889TJQKXY"))), "33344455");
  const actions = accepted(s, 1);
  expect(actions.filter((a) => a.type === "pass")).toHaveLength(1);
  const kinds = actions.flatMap((a) => (a.type === "play" ? [need(classify(a.cards)).kind] : []));
  // 两组三张各有四种选法，余九张任取两张，剔除双王。
  expect(kinds.filter((k) => k === "planeSingles")).toHaveLength(4 * 4 * (36 - 1));
  expect(kinds.filter((k) => k === "bomb")).toHaveLength(2);
  expect(kinds.filter((k) => k === "rocket")).toHaveLength(1);
  expect(kinds).toHaveLength(563);
  expect([...legalActions(s, 2, 8000)]).toEqual([]);
  expect([...legalActions(s, 1, 28000)]).toEqual([]);
});

it("领出不允许过，手序及对手暗牌不改变可用实体集合", () => {
  const s = tick(doubleWindow(fixture("333444555666778899XY")));
  const other = structuredClone(s);
  const h = other.board.hands;
  [h[1], h[2]] = [h[2], h[1]];
  h[0].reverse();
  const list = [...legalActions(s, 0, 8000)];
  expect(list.length).toBeGreaterThan(0);
  expect(list.every((a) => a.type === "play")).toBe(true);
  expect([...legalActions(other, 0, 8000)]).toEqual(list);
  expect([...legalActions(game.restore(game.snapshot(s)), 0, 8000)]).toEqual(list);
  expect([...legalActions(s, 0, 28000)]).toEqual([]);
});

it("二十张上限及带牌拆分，非法手牌不能产生候选", () => {
  for (const hand of [[], [0, 0], [54], [-1], cards("333344445555666677778")])
    expect([...legalPlays(hand)]).toEqual([]);
  for (const text of ["3334445556667778899X", "333444555666778899TT"]) {
    const hand = cards(text);
    expect(hand).toHaveLength(20);
    const all = [...legalPlays(hand)].filter((ids) => ids.length === 20);
    expect(all.map(key)).toEqual([key(hand)]);
  }
});

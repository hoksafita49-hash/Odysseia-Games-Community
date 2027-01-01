import {
  type Action,
  doudizhuEngine as game,
  type Input,
  rank,
  type Seat,
  type State,
  seats,
} from "../src/index.js";

export function cards(text: string): number[] {
  const used = new Set<number>();
  return [...text].map((symbol) => {
    const index = "3456789TJQKA2XY".indexOf(symbol);
    const base = index < 13 ? index * 4 : 52 + index - 13;
    let id = base;
    while (used.has(id)) id++;
    if (index < 0 || id - base >= (index < 13 ? 4 : 1)) throw new Error("测试牌超出一副");
    used.add(id);
    return id;
  });
}

export function need<T>(x: T | null | undefined): T {
  if (x == null) throw new Error("预期有结果");
  return x;
}
export const input: Input = {
  gameId: "D1",
  ruleVersion: "D1-R0.3",
  clock: "standard",
  mode: "coin",
};
export function ctx(now: number, leaving: Seat[] = []) {
  return { now, leaving, random: () => 0 };
}

// 先按指定点数占用全副中的实体，缺位用剩余牌补齐，再转换为抽取序号。
export function fixture(a = "", b = "", c = "", first: Seat = 0, settings = input) {
  const deck = Array.from({ length: 54 }, (_, i) => i);
  const order: number[] = [];
  const all = cards(a + b + c);
  const hands = [
    all.slice(0, a.length),
    all.slice(a.length, a.length + b.length),
    all.slice(a.length + b.length),
  ];
  for (const seat of seats) {
    const hand = need(hands[seat]);
    hand.forEach((id, i) => {
      order[i < 17 ? 3 * i + seat : 51 + i - 17] = id;
    });
  }
  const rest = deck.filter((id) => !all.includes(id));
  for (let i = 0; i < 54; i++) order[i] ??= need(rest.shift());
  const randoms = [
    first,
    ...order.slice(0, 53).map((id) => {
      const index = deck.indexOf(id);
      deck.splice(index, 1);
      return index;
    }),
  ];
  return game.init(settings, { now: 0, random: () => need(randoms.shift()) }).state;
}
export function command(s: State, seat: Seat, action: Action) {
  return {
    gameId: s.journal.input.gameId,
    actionId: `动作${s.journal.steps.length}`,
    expectedVersion: s.board.version,
    seat,
    action,
  };
}
export function act(
  s: State,
  seat: Seat,
  action: Action,
  now = s.journal.steps.at(-1)?.now ?? 0,
  leaving: Seat[] = [],
) {
  return need(game.reduce(s, command(s, seat, action), ctx(now, leaving))).state;
}
export function tick(s: State, leaving: Seat[] = []) {
  return need(game.timeout(s, need(game.timer(s)), ctx(s.board.deadline, leaving))).state;
}
export function doubleWindow(s: State, rob = false) {
  s = act(s, 0, { type: "call", yes: true });
  s = act(s, 1, { type: "rob", yes: rob });
  s = act(s, 2, { type: "rob", yes: false });
  return rob ? act(s, 0, { type: "rob", yes: true }) : s;
}
export function play(s: State, text: string, leaving: Seat[] = []) {
  const seat = need(s.board.actor);
  const held = [...s.board.hands[seat]];
  const ids = cards(text).map((c) => {
    const pos = held.findIndex((id) => rank(id) === rank(c));
    if (pos < 0) throw new Error(`测试缺牌 ${text}`);
    return need(held.splice(pos, 1)[0]);
  });
  return act(s, seat, { type: "play", cards: ids }, undefined, leaving);
}
export function pass(s: State) {
  return act(s, need(s.board.actor), { type: "pass" });
}
export function leadAgain(s: State, text: string) {
  return pass(pass(play(s, text)));
}
export function leave(s: State, batch: Seat[], now: number) {
  return need(game.leave(s, batch, ctx(now))).state;
}

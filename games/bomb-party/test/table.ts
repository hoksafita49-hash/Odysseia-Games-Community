import { expect } from "vitest";
import { type Card, pack } from "../src/deck.js";
import {
  type Action,
  type Context,
  bombParty as game,
  type RecordEntry,
  type Seat,
  type State,
  version,
} from "../src/index.js";

const glyphs = {
  peek: "看",
  shuffle: "洗",
  transfer: "转",
  counter: "挡",
  skip: "跳",
  take: "取",
  defuse: "拆",
  bomb: "爆",
};
export function glyph(card: Card) {
  return glyphs[card.kind];
}
export function show(cards: Card[]) {
  return cards.map(glyph).join("");
}
export function failRandom(): never {
  throw new Error("意外消费随机数");
}
export function tape(values: number[]) {
  return (bound: number) => {
    const value = values.shift();
    if (value === undefined || value < 0 || value >= bound) throw new Error("随机带不匹配");
    return value;
  };
}
export function fixture(hands: string[], deck: string) {
  const n = hands.length;
  const s = game.init(
    { gameId: "试桌", ruleVersion: version, count: n },
    { now: 0, random: () => 0 },
  ).state;
  const stock = pack(n);
  const cards = (text: string) =>
    Array.from(text, (c) => {
      const i = stock.findIndex((card) => glyph(card) === c);
      const card = i < 0 ? undefined : stock.splice(i, 1)[0];
      if (!card) throw new Error(`超出牌表 ${c}`);
      return card;
    });
  s.deck = cards(deck);
  for (const p of s.players) p.hand = cards(hands[p.seat] ?? "");
  s.spent = stock;
  return game.restore(game.snapshot(s));
}
export function command(s: State, seat: Seat, action: Action) {
  const view = game.project(s, seat);
  if (view.baseVersion === null) throw new Error("终局无操作窗口");
  return {
    seat,
    action,
    actionId: `动作-${seat}-${view.baseVersion}-${action.type}`,
    gameId: view.gameId,
    expectedVersion: view.baseVersion,
  };
}
export class Table {
  s: State;
  events: RecordEntry[] = [];
  random: Context["random"];
  constructor(s: State, random = failRandom as Context["random"]) {
    this.s = s;
    this.random = random;
  }
  context(now: number, leaving: Seat[] = []) {
    return { now, leaving, random: this.random };
  }
  apply(result: ReturnType<typeof game.reduce>) {
    if (!result) throw new Error(`步骤被拒绝 ${this.s.phase.type} ${this.s.version}`);
    this.s = game.restore(game.snapshot(result.state));
    this.events.push(...result.events);
  }
  move(seat: Seat, action: Action, at = this.s.now, exits: Seat[] = []) {
    this.apply(game.reduce(this.s, command(this.s, seat, action), this.context(at, exits)));
  }
  tick(exits: Seat[] = []) {
    const t = game.timer(this.s);
    if (!t) throw new Error("缺少计时器");
    this.apply(game.timeout(this.s, t, this.context(t.deadline, exits)));
  }
  reject(seat: Seat, action: Action, at = this.s.now) {
    const before = structuredClone(this.s);
    expect(
      game.reduce(this.s, command(this.s, seat, action), { now: at, random: failRandom }),
    ).toBeNull();
    expect(this.s).toEqual(before);
  }
}

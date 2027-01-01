import {
  attackRange,
  type Board,
  distance,
  equipAt,
  faceOf,
  has,
  heroOf,
  isRed,
  label,
  need,
  note,
  type PickIndex,
  physicalCard,
  settle,
  shuffle,
} from "./board.js";
import type { Card } from "./deck.js";
import type { FenghuoOption } from "./protocol.js";
import { type Flow, type Hero, option, type Request } from "./skill-api.js";
import { trial } from "./trial.js";

/** 终局立即退出整条效果链，所有待决行动在该边界失效。 */
export class EndOfGame extends Error {}

export function removeCard(zone: Card[], id: string) {
  const index = zone.findIndex((c) => c.id === id);
  if (index < 0) throw new Error("当前区域没有指定的牌");
  return need(zone.splice(index, 1)[0]);
}

export function singleCard(p: Hero, ids: string[]) {
  return need([...p.hand, ...p.equipment].find((c) => c.id === ids[0]));
}

export function ids(cards: Card[]) {
  return cards.map((c) => c.id);
}
export function seats(players: Hero[]) {
  return players.map((p) => p.seat);
}
export function owned(p: Hero) {
  return [...p.hand, ...p.equipment];
}

type Details = Partial<Pick<Request, "source" | "target" | "face" | "table">>;

export class Table {
  readonly b: Board;
  readonly random: PickIndex;
  constructor(b: Board, random: PickIndex) {
    this.b = b;
    this.random = random;
  }
  get players() {
    return this.b.players;
  }
  get turn() {
    return this.at(this.b.turn);
  }
  get phase() {
    return need(this.b.phase);
  }
  get lord() {
    return this.at(this.b.lord);
  }
  get skip() {
    return this.b.skip;
  }
  at(seat: number) {
    return need(this.players[seat]);
  }
  living(from = this.turn) {
    const n = this.players.length;
    return this.players
      .map((_, i) => this.at((from.seat + i * trial.direction + n) % n))
      .filter((p) => !p.dead);
  }
  has(p: Hero, skill: string) {
    return has(p, skill);
  }
  female(p: Hero) {
    return ["H07", "H19", "H24", "H30", "H32", "H33", "H39", "H47"].includes(need(p.hero));
  }
  faction(p: Hero) {
    return heroOf(p).faction;
  }
  card(id: string) {
    return { ...physicalCard(id) };
  }
  suit(p: Hero, c: Card): Card["suit"] {
    return c.suit === "spade" && has(p, "红颜") ? "heart" : c.suit;
  }
  red(p: Hero, c: Card) {
    return isRed(this.suit(p, c));
  }
  weapon(p: Hero) {
    return equipAt(p, "武器");
  }
  armor(p: Hero) {
    return equipAt(p, "防具")?.artId;
  }
  range(p: Hero) {
    return attackRange(p);
  }
  distance(p: Hero, q: Hero, cost?: readonly string[]) {
    return distance(this.b, p, q, cost);
  }
  canSlash(p: Hero, q: Hero, ignoreDistance = false, cost: readonly string[] = []) {
    const weapon = this.weapon(p);
    const range = weapon && cost.includes(weapon.id) ? 1 : this.range(p);
    return (
      !p.dead &&
      !q.dead &&
      p !== q &&
      !(has(q, "空城") && q.hand.length === 0) &&
      (ignoreDistance || p.flags.天义 === 1 || this.distance(p, q, cost) <= range)
    );
  }
  log(message: string) {
    note(this.b, message);
  }

  *one(
    p: Hero,
    stage: Request["stage"],
    prompt: string,
    options: FenghuoOption[],
    optional: boolean,
    details: Details = {},
    privateCards: Card[] = [],
  ): Flow<import("./skill-api.js").Answer> {
    const menu = optional ? [...options, option("pass", "pass", "放弃")] : options;
    if (!menu.length) throw new Error("强制窗口缺少合法操作");
    const answers = yield {
      stage,
      prompt,
      actor: p.seat,
      source: this.turn.seat,
      target: p.seat,
      face: null,
      table: [],
      ...details,
      menus: [{ seat: p.seat, options: menu, privateCards }],
      ms: stage === "play" ? this.b.playMs : trial.ms[stage],
    };
    return need(answers[0]);
  }
  *ask(
    p: Hero,
    prompt: string,
    options: FenghuoOption[],
    optional: boolean,
    privateCards: Card[] = [],
    details: Details = {},
  ): Flow<import("./protocol.js").FenghuoAction | null> {
    if (p.dead) return null;
    const { action } = yield* this.one(
      p,
      "skill",
      prompt,
      options,
      optional,
      details,
      privateCards,
    );
    return action.type === "pass" ? null : action;
  }
  *confirm(p: Hero, skill: string): Flow<boolean> {
    const answer = yield* this.ask(
      p,
      `${label(p)} 是否发动「${skill}」？`,
      [option("skill", "invoke", `发动${skill}`, { skill })],
      true,
    );
    if (answer) this.log(`${label(p)} 发动了「${skill}」。`);
    return !!answer;
  }

  take(count: number) {
    const result: Card[] = [];
    for (let i = 0; i < count; i++) {
      if (!this.b.pile.length) {
        if (!this.b.discard.length) {
          settle(this.b, null, "牌堆与弃牌堆均无牌可发，本局中止。");
          throw new EndOfGame();
        }
        this.b.pile = shuffle(this.b.discard.splice(0), this.random);
        this.log("弃牌堆已重新洗牌。");
      }
      const card = need(this.b.pile.shift());
      result.push(card);
      this.b.processing.push(card);
    }
    return result;
  }
  receive(p: Hero, cards: Card[]) {
    if (p.dead) {
      this.drop(cards);
      return;
    }
    for (const c of cards) p.hand.push(removeCard(this.b.processing, c.id));
  }
  putBack(top: Card[], bottom: Card[]) {
    this.b.pile.unshift(...top.map((c) => removeCard(this.b.processing, c.id)));
    this.b.pile.push(...bottom.map((c) => removeCard(this.b.processing, c.id)));
  }
  drop(cards: Card[]) {
    for (const c of cards) this.b.discard.push(removeCard(this.b.processing, c.id));
  }
  draw(p: Hero, count: number) {
    if (p.dead || count <= 0) return;
    this.receive(p, this.take(count));
    this.log(`${label(p)} 摸了 ${count} 张牌。`);
  }
  heal(p: Hero, count: number) {
    if (p.dead || count <= 0 || p.hp >= p.maxHp) return;
    const amount = Math.min(count, p.maxHp - p.hp);
    p.hp += amount;
    this.log(`${label(p)} 回复 ${amount} 点体力。`);
  }
  randomHand(p: Hero) {
    if (!p.hand.length) throw new Error("当前没有可抽取的手牌");
    return need(p.hand[this.random(p.hand.length)]);
  }

  /** 同一次移动先把整批牌放入目的区，再处理失去最后手牌、失去装备等触发。 */
  *move(p: Hero, selected: string[], to: Card[]): Flow<Card[]> {
    const handCount = p.hand.length;
    const lost: Card[] = [];
    const cards = selected.map((id) => {
      if (p.hand.some((c) => c.id === id)) return removeCard(p.hand, id);
      if (p.judgments.some((c) => c.id === id)) {
        delete this.b.converted[id];
        return removeCard(p.judgments, id);
      }
      const c = removeCard(p.equipment, id);
      lost.push(c);
      return c;
    });
    to.push(...cards);
    if (lost.some((c) => c.artId === "C36")) this.heal(p, 1);
    if (handCount > 0 && !p.hand.length && has(p, "连营") && (yield* this.confirm(p, "连营")))
      this.draw(p, 1);
    for (const _ of lost) {
      if (has(p, "枭姬") && (yield* this.confirm(p, "枭姬"))) this.draw(p, 2);
    }
    return cards;
  }
  *discard(p: Hero, selected: string[]): Flow {
    if (!selected.length) return;
    this.log(`${label(p)} 弃置了 ${selected.length} 张牌。`);
    yield* this.move(p, selected, this.b.discard);
  }
  *forceDiscard(p: Hero, count: number, handOnly = false): Flow {
    const cards = handOnly ? p.hand : owned(p);
    const n = Math.min(cards.length, count);
    if (!n || p.dead) return;
    const { action, timedOut } = yield* this.one(
      p,
      "discard",
      `${label(p)} 须弃置 ${n} 张牌。`,
      [
        option("discard", "discard", `弃置 ${n} 张牌`, {
          ids: ids(cards),
          minCards: n,
          maxCards: n,
        }),
      ],
      false,
    );
    if (timedOut) this.log(`${label(p)} 弃牌到期，按原顺序处理。`);
    yield* this.discard(p, action.cards);
  }
  *give(p: Hero, q: Hero, selected: string[]): Flow {
    if (q.dead || p.dead || p === q) return;
    this.log(`${label(p)} 交给 ${label(q)} ${selected.length} 张牌。`);
    yield* this.move(p, selected, q.hand);
  }
  *equip(p: Hero, card: Card): Flow {
    const slot = faceOf(card.artId).subtype;
    const old = equipAt(p, slot);
    if (old) yield* this.discard(p, [old.id]);
    this.log(`${label(p)} 装备了【${faceOf(card.artId).name}】。`);
    yield* this.move(p, [card.id], p.equipment);
  }

  *chooseArea(actor: Hero, victim: Hero, text: string, judgments = false): Flow<Card | null> {
    if (actor.dead || victim.dead) return null;
    const open = [...victim.equipment, ...(judgments ? victim.judgments : [])];
    const options = open.map((c) =>
      option("skill", c.id, faceOf(this.b.converted[c.id] ?? c.artId).name, {
        face: this.b.converted[c.id] ?? c.artId,
      }),
    );
    if (victim.hand.length) options.unshift(option("skill", "hand", "随机手牌"));
    if (!options.length) return null;
    const action = yield* this.ask(actor, text, options, false, [], {
      source: actor.seat,
      target: victim.seat,
      table: open,
    });
    if (!action) return null;
    return action.key === "hand"
      ? this.randomHand(victim)
      : need(open.find((c) => c.id === action.key));
  }

  *judge(p: Hero, reason: string, keep: boolean | "black" = false): Flow<Card> {
    let judged = need(this.take(1)[0]);
    const reveal = () =>
      this.log(
        `${label(p)} 的「${reason}」判定为【${faceOf(judged.artId).name}】${suitText(this.suit(p, judged))}${judged.rank}。`,
      );
    reveal();
    for (const actor of this.living()) {
      const skill = has(actor, "鬼才") ? "鬼才" : has(actor, "鬼道") ? "鬼道" : null;
      if (!skill) continue;
      const pool = skill === "鬼道" ? owned(actor) : actor.hand;
      if (!pool.length) continue;
      const valid = pool.filter((c) => skill === "鬼才" || !this.red(actor, c));
      const a = yield* this.ask(
        actor,
        `${label(actor)} 可为 ${label(p)} 改判。`,
        valid.length ? [option("skill", "replace", skill, { skill, ids: ids(valid) })] : [],
        true,
        [],
        { source: actor.seat, target: p.seat, table: [judged] },
      );
      if (a) {
        const next = singleCard(actor, a.cards);
        yield* this.move(actor, [next.id], this.b.processing);
        if (skill === "鬼道") this.receive(actor, [judged]);
        else this.drop([judged]);
        judged = next;
        reveal();
      }
    }
    if (
      keep === true ||
      (keep === "black" && !this.red(p, judged)) ||
      (has(p, "天妒") && (yield* this.confirm(p, "天妒")))
    )
      this.receive(p, [judged]);
    else this.drop([judged]);
    return judged;
  }
  *compare(p: Hero, q: Hero): Flow<boolean> {
    if (p.dead || q.dead || !p.hand.length || !q.hand.length) return false;
    const selected: Card[] = [];
    for (const actor of [p, q]) {
      const answer = yield* this.ask(
        actor,
        `${label(actor)} 请选择拼点牌。`,
        [option("skill", "compare", "拼点", { ids: ids(actor.hand) })],
        false,
        [],
        { source: p.seat, target: q.seat },
      );
      selected.push(singleCard(actor, need(answer).cards));
    }
    const first = need(selected[0]),
      second = need(selected[1]);
    this.log(`${label(p)} 亮出 ${first.rank} 点，${label(q)} 亮出 ${second.rank} 点。`);
    yield* this.discard(p, [first.id]);
    yield* this.discard(q, [second.id]);
    return first.rank > second.rank;
  }
}

export function suitText(suit: Card["suit"]) {
  return { heart: "红桃", diamond: "方块", club: "梅花", spade: "黑桃" }[suit];
}

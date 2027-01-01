import { faceOf, has, isSlash, label, need } from "./board.js";
import type { Card } from "./deck.js";
import type { FenghuoOption } from "./protocol.js";
import { convert, slashes } from "./responses.js";
import { type Flow, type Hero, option } from "./skill-api.js";
import { activeSkills, useSkill } from "./skills.js";
import { ids, owned, seats, singleCard } from "./table.js";
import { Tricks } from "./tricks.js";

export class Play extends Tricks {
  canPlaySlash(p: Hero, op: FenghuoOption) {
    if (p.flags.天义 === -1 || (op.skill === "激将" && p.flags.failedLord)) return false;
    const weapon = this.weapon(p);
    const crossbow = weapon?.artId === "C22" && !op.ids.includes(weapon.id);
    return crossbow || has(p, "咆哮") || (p.flags.attacks ?? 0) < (p.flags.天义 ? 2 : 1);
  }
  slashOptions(p: Hero, op: FenghuoOption) {
    if (!this.canPlaySlash(p, op)) return null;
    const weapon = this.weapon(p);
    const others = this.living().filter((q) => this.canSlash(p, q, false, op.ids));
    if (!others.length) return null;
    const last =
      weapon?.artId === "C30" &&
      p.hand.length === 1 &&
      op.minCards === 1 &&
      op.ids.includes(need(p.hand[0]).id);
    const limit = 1 + (last ? 2 : 0) + (p.flags.天义 === 1 ? 1 : 0);
    return {
      ...op,
      targets: seats(others),
      minTargets: 1,
      maxTargets: Math.min(limit, others.length),
    };
  }

  trickOptions(p: Hero, op: FenghuoOption): FenghuoOption | null {
    const face = need(op.face);
    const black = op.ids.length > 0 && op.ids.every((id) => !this.red(p, this.card(id)));
    const living = this.living().filter((q) => !this.blocked(q, face, black));
    const others = living.filter((q) => q !== p);
    const target = (pool: Hero[], max = 1) =>
      pool.length
        ? { ...op, targets: seats(pool), minTargets: 1, maxTargets: Math.min(max, pool.length) }
        : null;
    // 断粮的每项转化绑定一张实体。用已装备的进攻马支付时，本次不能再借它减距。
    const nearby = (q: Hero) => has(p, "奇才") || this.distance(p, q, op.ids) <= 1;
    switch (face) {
      case "C07":
      case "C21":
        return living.includes(p) && !this.delayed(p, face) ? op : null;
      case "C08":
      case "C09":
        return target(
          others.filter(
            (q) => (face === "C08" || nearby(q)) && (owned(q).length || q.judgments.length),
          ),
        );
      case "C10":
        return target(others);
      case "C11": {
        const pairs: [number, number][] = [];
        for (const q of others)
          if (this.weapon(q)) {
            for (const victim of this.living())
              if (this.canSlash(q, victim)) pairs.push([q.seat, victim.seat]);
          }
        return pairs.length
          ? { ...op, pairs, targets: [...new Set(pairs.flat())], minTargets: 2, maxTargets: 2 }
          : null;
      }
      case "C12":
        return target(living.filter((q) => q.hand.length > (q === p ? 1 : 0)));
      case "C13":
        return target(living, 2);
      case "C14":
      case "C15":
        return op;
      case "C16":
        return living.some((q) => q.hp < q.maxHp) ? op : null;
      case "C17":
        return op;
      case "C19":
        return target(others.filter((q) => !this.delayed(q, face)));
      case "C20":
        return target(
          others.filter(
            (q) =>
              !this.delayed(q, face) &&
              (nearby(q) || (op.skill === "断粮" && q.hand.length >= p.hand.length)),
          ),
        );
      default:
        return null;
    }
  }

  transformations(p: Hero) {
    const choices: FenghuoOption[] = [];
    for (const c of owned(p)) {
      const hand = p.hand.includes(c);
      const red = this.red(p, c);
      const suit = this.suit(p, c);
      if (has(p, "断粮") && !red && faceOf(c.artId).category !== "锦囊牌")
        choices.push(convert("断粮", "C20", c));
      if (has(p, "奇袭") && !red) choices.push(convert("奇袭", "C08", c));
      if (has(p, "国色") && suit === "diamond") choices.push(convert("国色", "C19", c));
      if (!hand) continue;
      if (has(p, "连环") && suit === "club") choices.push(convert("连环", "C13", c));
      if (has(p, "双雄") && p.flags.双雄 === (red ? -1 : 1))
        choices.push(convert("双雄", "C10", c));
    }
    if (has(p, "乱击")) {
      const groups = new Map<Card["suit"], Card[]>();
      for (const c of p.hand) {
        const suit = this.suit(p, c);
        groups.set(suit, [...(groups.get(suit) ?? []), c]);
      }
      for (const [suit, cards] of groups)
        if (cards.length >= 2)
          choices.push(
            option("skill", `arrows:${suit}`, "乱击 · 万箭齐发", {
              skill: "乱击",
              face: "C15",
              ids: ids(cards),
              minCards: 2,
              maxCards: 2,
            }),
          );
    }
    return choices;
  }
  options() {
    const p = this.turn;
    const choices: FenghuoOption[] = [];
    const basic = [...slashes];
    if (p.hp < p.maxHp) basic.push("C05");
    if (!p.flags.wine) basic.push("C06");
    for (const o of this.basics(p, basic)) {
      if (o.type === "respond") o.type = "play";
      const choice = isSlash(need(o.face)) ? this.slashOptions(p, o) : o;
      if (choice) choices.push(choice);
    }
    const tricks = this.transformations(p);
    for (const c of p.hand) {
      const f = faceOf(c.artId);
      const o = option("play", `card:${c.id}`, f.name, { face: c.artId, ids: [c.id] });
      if (f.category === "装备牌") choices.push(o);
      if (f.category === "锦囊牌" && c.artId !== "C18") tricks.push(o);
    }
    for (const o of tricks) {
      const allowed = this.trickOptions(p, o);
      if (allowed) choices.push(allowed);
      if (o.face === "C13")
        choices.push(
          option("recast", `recast:${o.key}`, "重铸", {
            face: o.face,
            ids: o.ids,
            ...(o.skill ? { skill: o.skill } : {}),
          }),
        );
    }
    return [...choices, ...activeSkills(this), option("end", "end", "结束出牌")];
  }

  *playOne(): Flow {
    const p = this.turn;
    const choices = this.options();
    const { action, timedOut, elapsed } = yield* this.one(
      p,
      "play",
      `${label(p)} 的出牌阶段。`,
      choices,
      false,
    );
    this.b.playMs -= elapsed;
    if (action.type === "end") {
      this.log(`${label(p)} ${timedOut ? "出牌时间已到" : "结束出牌"}。`);
      this.b.phase = "discard";
      return;
    }
    if (action.type === "recast") {
      this.log(`${label(p)} 重铸了铁索连环。`);
      yield* this.discard(p, action.cards);
      this.draw(p, 1);
      return;
    }
    if (action.key.startsWith("hero:")) return yield* useSkill(this, action);
    const choice = need(choices.find((o) => o.key === action.key));
    const f = faceOf(need(choice.face));
    if (f.category === "装备牌") return yield* this.equip(p, singleCard(p, action.cards));
    const use = yield* this.payment(p, choice, action);
    if (!use) {
      if (choice.skill === "激将") p.flags.failedLord = 1;
      return;
    }
    const targets = action.targets.map((i) => this.at(i));
    if (isSlash(use.face)) {
      p.flags.attacks = (p.flags.attacks ?? 0) + 1;
      yield* this.attack(p, targets, use);
    } else if (use.face === "C05") this.heal(p, 1);
    else if (use.face === "C06") {
      p.flags.wine = 1;
      p.flags.drunk = 1;
    } else if (f.subtype === "延时锦囊") {
      this.install(targets[0] ?? p, need(use.cards[0]), use.face);
    } else yield* this.trick(p, use, targets);
    this.finishUse(use);
  }
}

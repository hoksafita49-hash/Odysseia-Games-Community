import { faceOf, has, isSlash, label, need } from "./board.js";
import { Damage } from "./damage.js";
import type { Card } from "./deck.js";
import type { FenghuoAction, FenghuoOption } from "./protocol.js";
import { type Flow, type Hero, option } from "./skill-api.js";
import { ids, owned, seats } from "./table.js";

export const slashes = ["C01", "C02", "C03"];
export type Use = {
  face: string;
  cards: Card[];
  red: boolean | null;
  hidden: boolean;
};

export function virtual(face: string): Use {
  return { face, cards: [], red: null, hidden: false };
}

export function shown(use: Use) {
  return use.hidden ? [] : use.cards;
}
export function convert(skill: string, face: string, card: Card) {
  return option("skill", `${skill}:${face}:${card.id}`, `${skill} · ${faceOf(face).name}`, {
    skill,
    face,
    ids: [card.id],
  });
}

export abstract class Responses extends Damage {
  abstract attack(p: Hero, targets: Hero[], use: Use): Flow;

  /** 使用与打出共用实体和转化条件，响应时不会消耗主动出杀次数。 */
  basics(p: Hero, want: string[], allowLord = true): FenghuoOption[] {
    const options: FenghuoOption[] = [];
    for (const c of p.hand) {
      if (want.includes(c.artId))
        options.push(
          option("respond", `card:${c.id}`, faceOf(c.artId).name, { face: c.artId, ids: [c.id] }),
        );
      if (has(p, "龙胆")) {
        if (isSlash(c.artId) && want.includes("C04")) options.push(convert("龙胆", "C04", c));
        if (c.artId === "C04" && want.includes("C01")) options.push(convert("龙胆", "C01", c));
      }
      if (has(p, "倾国") && !this.red(p, c) && want.includes("C04"))
        options.push(convert("倾国", "C04", c));
      if (has(p, "酒池") && this.suit(p, c) === "spade" && want.includes("C06"))
        options.push(convert("酒池", "C06", c));
      if (this.weapon(p)?.artId === "C31" && c.artId === "C01" && want.includes("C02"))
        options.push(convert("朱雀羽扇", "C02", c));
    }
    for (const c of owned(p)) {
      if (!this.red(p, c)) continue;
      if (has(p, "武圣") && want.includes("C01")) options.push(convert("武圣", "C01", c));
      if (has(p, "急救") && p !== this.turn && want.includes("C05"))
        options.push(convert("急救", "C05", c));
    }
    if (want.includes("C01") && this.weapon(p)?.artId === "C29" && p.hand.length >= 2)
      options.push(
        option("skill", "spear", "丈八蛇矛 · 杀", {
          skill: "丈八蛇矛",
          face: "C01",
          ids: ids(p.hand),
          minCards: 2,
          maxCards: 2,
        }),
      );
    if (allowLord) {
      for (const [skill, face] of [
        ["护驾", "C04"],
        ["激将", "C01"],
      ] as const) {
        if (
          want.includes(face) &&
          has(p, skill) &&
          this.living().some((q) => q !== p && this.faction(q) === this.faction(p))
        )
          options.push(option("skill", `lord:${skill}`, skill, { skill, face }));
      }
    }
    if (has(p, "蛊惑") && !p.flags.蛊惑 && p.hand.length) {
      for (const face of want.filter((f) => faceOf(f).category === "基本牌")) {
        options.push(
          option("skill", `bluff:${face}`, `蛊惑 · ${faceOf(face).name}`, {
            skill: "蛊惑",
            face,
            ids: ids(p.hand),
          }),
        );
      }
    }
    return options;
  }

  *challenge(p: Hero, use: Use): Flow<boolean> {
    p.flags.蛊惑 = 1;
    use.hidden = true;
    const card = need(use.cards[0]);
    const name = faceOf(use.face).name;
    this.log(`${label(p)} 发动蛊惑，声明【${name}】。`);
    for (const q of this.living(p)) {
      if (p === q) continue;
      const a = yield* this.ask(
        q,
        `${label(p)} 声明【${name}】，${label(q)} 可质疑。`,
        [option("skill", "challenge", "质疑", { skill: "蛊惑", face: use.face })],
        true,
        [],
        { source: p.seat, target: q.seat, face: use.face },
      );
      if (!a) continue;
      use.hidden = false;
      this.log(`${label(q)} 质疑，亮出【${faceOf(card.artId).name}】。`);
      if (card.artId !== use.face) {
        this.receive(q, [card]);
        return false;
      }
      yield* this.loseHp(q, 1);
      return true;
    }
    // 无人质疑不能从颜色、防具或牌面反推扣下的实体。
    use.red = null;
    return true;
  }

  *payment(p: Hero, o: FenghuoOption, a: FenghuoAction): Flow<Use | null> {
    const face = need(o.face);
    if (o.skill === "护驾" || o.skill === "激将") {
      this.log(`${label(p)} 发动「${o.skill}」。`);
      for (const q of this.living(p)) {
        if (q === p || this.faction(q) !== this.faction(p)) continue;
        const use = yield* this.answerCard(
          q,
          face === "C04" ? ["C04"] : slashes,
          `${label(q)} 可为 ${label(p)} 代打${face === "C04" ? "闪" : "杀"}。`,
          p,
          p,
          virtual(face),
          false,
          false,
        );
        if (use) return use;
      }
      return null;
    }
    const cards = yield* this.move(p, a.cards, this.b.processing);
    const reds = cards.filter((c) => this.red(p, c)).length;
    const use: Use = {
      face,
      cards,
      red: !cards.length ? null : reds === cards.length ? true : reds === 0 ? false : null,
      hidden: false,
    };
    if (o.skill === "蛊惑" && !(yield* this.challenge(p, use))) return null;
    this.log(`${label(p)} ${o.skill ? `借「${o.skill}」` : ""}打出【${faceOf(face).name}】。`);
    return use;
  }

  finishUse(use: Use) {
    const remaining = use.cards.filter((c) => this.b.processing.some((x) => x.id === c.id));
    if (remaining.length) this.drop(remaining);
  }

  *lightning(p: Hero): Flow {
    if (!has(p, "雷击")) return;
    const targets = seats(this.living().filter((q) => q !== p));
    if (!targets.length) return;
    const a = yield* this.ask(
      p,
      "雷击，可令另一名角色判定。",
      [option("skill", "lightning", "雷击", { skill: "雷击", targets })],
      true,
    );
    if (!a) return;
    const q = this.at(need(a.targets[0]));
    const c = yield* this.judge(q, "雷击");
    const suit = this.suit(q, c);
    if (suit === "club") this.heal(p, 1);
    if (suit === "spade" || suit === "club")
      yield* this.damage(p, q, suit === "spade" ? 2 : 1, { element: "thunder" });
  }

  *answerCard(
    p: Hero,
    want: string[],
    prompt: string,
    source: Hero,
    target: Hero,
    played: Use,
    ignoreArmor = false,
    allowLord = true,
    attackTargets: Hero[] | "fixed" = [],
  ): Flow<(Use & { picked?: number }) | null> {
    let armor = !ignoreArmor && this.armor(p) === "C33" && want.includes("C04");
    while (!p.dead) {
      let options = this.basics(p, want, allowLord);
      if (armor)
        options.push(option("skill", "bagua", "八卦阵判定", { skill: "八卦阵", face: "C04" }));
      if (attackTargets === "fixed") {
        // 追击仍指向原目标。闪后的空城和武圣消耗的装备都可能改变合法性。
        if (!this.canSlash(p, target)) return null;
        options = options.filter((o) => this.canSlash(p, target, false, o.ids));
      } else if (attackTargets.length) {
        for (const o of options) {
          o.targets = seats(attackTargets.filter((q) => this.canSlash(p, q, false, o.ids)));
          o.minTargets = o.maxTargets = 1;
        }
        for (let i = options.length - 1; i >= 0; i--)
          if (!options[i]?.targets.length) options.splice(i, 1);
      }
      const { action } = yield* this.one(
        p,
        want.includes("C05") ? "rescue" : "respond",
        prompt,
        options,
        true,
        { source: source.seat, target: target.seat, face: played.face, table: shown(played) },
      );
      if (action.type === "pass") return null;
      const o = need(options.find((v) => v.key === action.key));
      let use: Use | null;
      if (o.key === "bagua") {
        armor = false;
        const judged = yield* this.judge(p, "八卦阵");
        if (!this.red(p, judged)) continue;
        use = virtual("C04");
        this.log(`${label(p)} 的八卦阵判定为红色，视为打出闪。`);
      } else {
        use = yield* this.payment(p, o, action);
        if (!use) {
          if (o.skill === "护驾" || o.skill === "激将") allowLord = false;
          continue;
        }
      }
      if (use.face === "C04") yield* this.lightning(p);
      if (action.targets[0] !== undefined) return { ...use, picked: action.targets[0] };
      return use;
    }
    return null;
  }

  *saveBy(p: Hero, target: Hero): Flow<boolean> {
    const use = yield* this.answerCard(
      p,
      p === target ? ["C05", "C06"] : ["C05"],
      `${label(target)} 濒死，尚需回复 ${1 - target.hp} 点体力。等待 ${label(p)} 救援。`,
      p,
      target,
      virtual("C05"),
    );
    if (!use) return false;
    const extra =
      target !== p && has(target, "救援") && this.faction(p) === "吴" && use.face === "C05";
    this.heal(target, extra ? 2 : 1);
    this.finishUse(use);
    return true;
  }

  *requestSlash(p: Hero, targets: Hero[], prompt: string): Flow<boolean> {
    const valid = targets.filter((q) => this.canSlash(p, q));
    if (!valid.length || p.dead) return false;
    const use = yield* this.answerCard(
      p,
      slashes,
      prompt,
      p,
      need(valid[0]),
      virtual("C01"),
      false,
      true,
      valid,
    );
    if (!use) return false;
    yield* this.attack(p, [this.at(need(use.picked))], use);
    this.finishUse(use);
    return true;
  }
}

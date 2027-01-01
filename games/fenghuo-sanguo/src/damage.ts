import { faceOf, has, isSlash, label, need, victory } from "./board.js";
import type { Card } from "./deck.js";
import { type Flow, type Hero, option } from "./skill-api.js";
import { EndOfGame, ids, owned, seats, singleCard, Table } from "./table.js";
import { trial } from "./trial.js";

export type Hit = {
  face?: string;
  cards?: Card[];
  element?: "fire" | "thunder";
  ignoreArmor?: boolean;
  redSlash?: boolean;
  propagated?: boolean;
  transferred?: boolean;
};

export abstract class Damage extends Table {
  abstract saveBy(p: Hero, target: Hero): Flow<boolean>;

  *loseHp(p: Hero, count: number): Flow {
    if (p.dead || count <= 0) return;
    p.hp -= count;
    this.log(`${label(p)} 失去 ${count} 点体力。`);
    yield* this.rescue(p, null);
  }
  *loseMaxHp(p: Hero): Flow {
    if (p.dead) return;
    p.maxHp = Math.max(p.maxHp - 1, 0);
    p.hp = Math.min(p.hp, p.maxHp);
    this.log(`${label(p)} 减少 1 点体力上限。`);
    yield* this.rescue(p, null);
  }

  *rescue(p: Hero, killer: Hero | null): Flow {
    if (p.dead || p.hp > 0) return;
    this.log(`${label(p)} 濒死。`);
    if (p.maxHp > 0) {
      if (has(p, "不屈")) {
        const wound = need(this.take(1)[0]);
        this.log(`${label(p)} 的新「创」为 ${wound.rank} 点。`);
        if (p.wounds.some((c) => c.rank === wound.rank)) this.drop([wound]);
        else {
          this.b.processing.splice(this.b.processing.indexOf(wound), 1);
          p.wounds.push(wound);
          this.heal(p, 1 - p.hp);
          return;
        }
      }
      if (has(p, "涅槃") && (yield* this.confirm(p, "涅槃"))) {
        p.spent.push("涅槃");
        yield* this.discard(p, ids([...owned(p), ...p.judgments]));
        p.flipped = false;
        p.chained = false;
        this.draw(p, 3);
        p.hp = Math.min(3, p.maxHp);
        return;
      }
      for (const responder of this.living()) {
        if (has(this.turn, "完杀") && responder !== p && responder !== this.turn) continue;
        while (!responder.dead && !p.dead && p.hp <= 0) {
          if (!(yield* this.saveBy(responder, p))) break;
        }
        // 质疑蛊惑可能嵌套求桃。若内层已经裁决阵亡，外层不再求救或重复结算。
        if (p.dead || p.hp > 0) return;
      }
    }
    p.dead = true;
    p.chained = false;
    const curse = !!p.hero && !p.disabled && p.hero === "H47";
    const roleNames = { R01: "主公", R02: "忠臣", R03: "反贼", R04: "内奸" };
    this.log(`${label(p)} 阵亡，身份是${roleNames[p.role]}。`);
    for (const c of p.judgments) delete this.b.converted[c.id];
    this.b.discard.push(
      ...p.hand.splice(0),
      ...p.equipment.splice(0),
      ...p.judgments.splice(0),
      ...p.wounds.splice(0),
    );
    if (curse && killer && killer !== p && !killer.dead) {
      killer.disabled = true;
      this.log(`断肠生效，${label(killer)} 失去武将技能。`);
    }
    victory(this.b);
    if (this.b.result) throw new EndOfGame();
    if (killer && !killer.dead) {
      if (p.role === "R03") this.draw(killer, trial.rebelReward);
      if (trial.punishLord && killer === this.lord && p.role === "R02")
        yield* this.discard(killer, ids(owned(killer)));
    }
  }

  *fragrance(p: Hero, source: Hero | null, n: number, hit: Hit): Flow<boolean> {
    if (!has(p, "天香") || !p.hand.length || hit.transferred) return false;
    const valid = ids(p.hand.filter((c) => this.suit(p, c) === "heart"));
    const others = seats(this.living().filter((q) => q !== p));
    const choices =
      valid.length && others.length
        ? ["转移伤害并摸牌", "失去体力并获得此牌"].map((text, i) =>
            option("skill", `scent${i}`, text, { skill: "天香", ids: valid, targets: others }),
          )
        : [];
    const a = yield* this.ask(p, `${label(p)} 可发动「天香」。`, choices, true);
    if (!a) return false;
    const q = this.at(need(a.targets[0])),
      card = singleCard(p, a.cards);
    yield* this.move(p, [card.id], this.b.processing);
    if (a.key === "scent0") {
      this.drop([card]);
      yield* this.damage(source, q, n, { ...hit, transferred: true, ignoreArmor: false });
      this.draw(q, Math.min(5, q.maxHp - q.hp));
    } else {
      yield* this.loseHp(q, 1);
      this.receive(q, [card]);
    }
    return true;
  }

  *damage(source: Hero | null, target: Hero, n: number, hit: Hit = {}): Flow {
    if (target.dead || n <= 0) return;
    let amount = n;
    if (!hit.ignoreArmor) {
      if (this.armor(target) === "C35" && hit.element === "fire") amount++;
      if (this.armor(target) === "C36") amount = Math.min(amount, 1);
    }
    if (yield* this.fragrance(target, source, amount, hit)) return;
    const near = !!source && !source.dead && this.distance(source, target) <= 1;
    const chain =
      target.chained && hit.element && !hit.propagated
        ? this.living().filter((p) => p !== target && p.chained)
        : [];
    if (hit.element) target.chained = false;
    const cause = source ? label(source) : "无来源";
    const kind = hit.element === "fire" ? "火焰" : hit.element === "thunder" ? "雷电" : "普通";
    target.hp -= amount;
    this.log(`${cause} 对 ${label(target)} 造成 ${amount} 点${kind}伤害。`);
    yield* this.rescue(target, source);
    if (source && !source.dead) {
      // 天香可免伤，转移和连环也不会指定新的杀目标。伤害距离在损失坐骑前已确定。
      if (!target.dead && hit.face && isSlash(hit.face) && !hit.transferred && !hit.propagated)
        yield* this.bow(source, target);
      for (let i = 0; i < amount && near && has(source, "狂骨"); i++)
        yield* this.benefit(source, "狂骨");
      if (
        source !== this.lord &&
        this.faction(source) === "群" &&
        has(this.lord, "暴虐") &&
        (yield* this.confirm(this.lord, "暴虐"))
      ) {
        const card = yield* this.judge(this.lord, "暴虐");
        if (this.suit(this.lord, card) === "spade") this.heal(this.lord, 1);
      }
    }
    if (!target.dead) yield* this.injured(target, source, amount, hit);
    for (const q of chain) {
      if (!q.dead && q.chained)
        yield* this.damage(source, q, amount, { ...hit, propagated: true, ignoreArmor: false });
    }
  }

  private *bow(source: Hero, target: Hero): Flow {
    if (this.weapon(source)?.artId !== "C32") return;
    const horses = target.equipment.filter((c) => faceOf(c.artId).subtype.endsWith("马"));
    if (!horses.length) return;
    const pick = yield* this.ask(
      source,
      "麒麟弓，可弃掉目标的一匹坐骑。",
      horses.map((c) =>
        option("skill", c.id, faceOf(c.artId).name, { face: c.artId, skill: "麒麟弓" }),
      ),
      true,
      [],
      { target: target.seat, table: horses },
    );
    if (pick) yield* this.discard(target, [pick.key]);
  }

  *benefit(p: Hero, skill: string): Flow {
    const options = [option("skill", "draw", "摸一张牌", { skill })];
    if (p.hp < p.maxHp) options.push(option("skill", "heal", "回复一点体力", { skill }));
    const pick = yield* this.ask(p, `${label(p)} 可发动「${skill}」。`, options, true);
    if (pick?.key === "draw") this.draw(p, 1);
    if (pick?.key === "heal") this.heal(p, 1);
  }

  *injured(p: Hero, source: Hero | null, n: number, hit: Hit): Flow {
    const slash = !!hit.face && isSlash(hit.face);
    if (has(p, "奸雄") && hit.cards?.length) {
      const remain = hit.cards.filter((c) => this.b.processing.some((x) => x.id === c.id));
      if (remain.length && (yield* this.confirm(p, "奸雄"))) this.receive(p, remain);
    }
    if (source && !source.dead && source !== p) {
      if (has(p, "反馈") && owned(source).length && (yield* this.confirm(p, "反馈"))) {
        const c = yield* this.chooseArea(p, source, "反馈，选择要获得的牌。");
        if (c) yield* this.give(source, p, [c.id]);
      }
      if (has(p, "刚烈") && (yield* this.confirm(p, "刚烈"))) {
        const judged = yield* this.judge(p, "刚烈");
        if (this.suit(p, judged) !== "heart") {
          const a =
            source.hand.length < 2
              ? null
              : yield* this.ask(
                  source,
                  "刚烈，弃两张手牌或受到一点伤害。",
                  [
                    option("skill", "shield", "弃两张手牌", {
                      ids: ids(source.hand),
                      minCards: 2,
                      maxCards: 2,
                    }),
                  ],
                  true,
                );
          if (a) yield* this.discard(source, a.cards);
          else yield* this.damage(p, source, 1);
        }
      }
      if (slash && hit.redSlash && has(p, "耀武")) yield* this.benefit(source, "耀武");
      if (
        slash &&
        !hit.propagated &&
        has(source, "烈刃") &&
        source.hand.length &&
        p.hand.length &&
        (yield* this.confirm(source, "烈刃")) &&
        (yield* this.compare(source, p))
      ) {
        const c = yield* this.chooseArea(source, p, "烈刃，选择要获得的牌。");
        if (c) yield* this.give(p, source, [c.id]);
      }
    }
    for (let i = 0; i < n && !p.dead; i++) {
      if (has(p, "遗计") && (yield* this.confirm(p, "遗计"))) {
        const cards = this.take(2);
        while (cards.length) {
          const a = need(
            yield* this.ask(
              p,
              "遗计，选择要交给一人的牌。",
              [
                option("skill", "share", "分配", {
                  skill: "遗计",
                  ids: ids(cards),
                  maxCards: cards.length,
                  targets: seats(this.living()),
                }),
              ],
              false,
              cards,
            ),
          );
          const target = this.at(need(a.targets[0]));
          const chosen = cards.filter((c) => a.cards.includes(c.id));
          this.receive(target, chosen);
          for (const c of chosen) cards.splice(cards.indexOf(c), 1);
        }
      }
      if (has(p, "节命")) {
        const targets = seats(this.living().filter((q) => q.hand.length < Math.min(5, q.maxHp)));
        if (targets.length) {
          const a = yield* this.ask(
            p,
            "节命，可为一人补牌。",
            [option("skill", "fill", "补牌", { skill: "节命", targets })],
            true,
          );
          if (a) {
            const q = this.at(need(a.targets[0]));
            this.draw(q, Math.min(q.maxHp, 5) - q.hand.length);
          }
        }
      }
    }
    const singer = this.living().find((q) => has(q, "悲歌"));
    if (singer && !p.dead && slash && owned(singer).length) {
      const a = yield* this.ask(
        singer,
        "悲歌，可弃一张牌令伤者判定。",
        [option("skill", "song", "悲歌", { skill: "悲歌", ids: ids(owned(singer)) })],
        true,
      );
      if (a) {
        yield* this.discard(singer, a.cards);
        const judged = yield* this.judge(p, "悲歌");
        switch (this.suit(p, judged)) {
          case "heart":
            this.heal(p, 1);
            break;
          case "diamond":
            this.draw(p, 2);
            break;
          case "club":
            if (source && !source.dead) yield* this.forceDiscard(source, 2);
            break;
          case "spade":
            if (source && !source.dead) source.flipped = !source.flipped;
            break;
        }
      }
    }
  }
}

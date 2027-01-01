import { faceOf, has, isSlash, label, need } from "./board.js";
import type { Hit } from "./damage.js";
import { Responses, type Use, virtual } from "./responses.js";
import { type Flow, type Hero, option } from "./skill-api.js";
import { ids, owned, seats, singleCard } from "./table.js";

export class Attack extends Responses {
  *slash(source: Hero, target: Hero): Flow {
    if (this.canSlash(source, target, true)) yield* this.attack(source, [target], virtual("C01"));
  }

  *attack(p: Hero, targets: Hero[], use: Use): Flow {
    const drunk = p.flags.drunk ?? 0;
    p.flags.drunk = 0;
    p.flags.用杀 = 1;
    for (const q of targets) {
      if (q.dead || (has(q, "空城") && !q.hand.length)) continue;
      this.log(`${label(p)} 对 ${label(q)} 使用【${faceOf(use.face).name}】。`);
      yield* this.strike(p, q, use, drunk, targets);
    }
  }

  *redirect(p: Hero, q: Hero, targets: Hero[]): Flow<Hero> {
    if (!has(q, "流离") || !owned(q).length) return q;
    const choices = [];
    for (const c of owned(q)) {
      const pool = this.living().filter(
        (t) => t !== p && !targets.includes(t) && this.canSlash(q, t, false, [c.id]),
      );
      if (pool.length)
        choices.push(
          option("skill", `redirect:${c.id}`, "流离", {
            skill: "流离",
            ids: [c.id],
            targets: seats(pool),
          }),
        );
    }
    const a = yield* this.ask(q, `${label(q)} 可发动流离。`, choices, true);
    if (!a) return q;
    yield* this.discard(q, a.cards);
    const next = this.at(need(a.targets[0]));
    this.log(`${label(q)} 将杀转给 ${label(next)}。`);
    return next;
  }

  *pierce(p: Hero, q: Hero, use: Use): Flow<"normal" | "forced" | "stopped"> {
    if (has(p, "铁骑") && (yield* this.confirm(p, "铁骑"))) {
      const c = yield* this.judge(p, "铁骑");
      if (this.red(p, c)) return "forced";
    }
    if (
      has(p, "烈弓") &&
      this.turn === p &&
      this.phase === "play" &&
      (q.hand.length >= p.hp || q.hand.length <= this.range(p)) &&
      (yield* this.confirm(p, "烈弓"))
    )
      return "forced";
    if (has(p, "鞬出") && owned(q).length && (yield* this.confirm(p, "鞬出"))) {
      const a = need(
        yield* this.ask(
          q,
          "鞬出，选择一张牌弃置。",
          [option("discard", "discard", "弃牌", { ids: ids(owned(q)) })],
          false,
        ),
      );
      const c = singleCard(q, a.cards);
      yield* this.discard(q, a.cards);
      if (faceOf(c.artId).category === "装备牌") return "forced";
      this.receive(
        q,
        use.cards.filter((c) => this.b.processing.some((t) => t.id === c.id)),
      );
      return "stopped";
    }
    return "normal";
  }

  *strike(p: Hero, original: Hero, use: Use, drunk: number, targets: Hero[]): Flow {
    const q = yield* this.redirect(p, original, targets);
    const initial = this.weapon(p)?.artId;
    const armor = initial === "C23" ? null : this.armor(q);
    if ((armor === "C34" && use.red === false) || (armor === "C35" && use.face === "C01")) {
      this.log(`${label(q)} 的防具抵消了杀。`);
      return;
    }
    if (
      initial === "C24" &&
      this.female(p) !== this.female(q) &&
      (yield* this.confirm(p, "雌雄双股剑"))
    ) {
      const choice = q.hand.length
        ? yield* this.ask(
            q,
            "雌雄双股剑，弃一张手牌或让对方摸一张。",
            [option("discard", "sword", "弃一张手牌", { ids: ids(q.hand) })],
            true,
          )
        : null;
      if (choice) yield* this.discard(q, choice.cards);
      else this.draw(p, 1);
    }
    const result = yield* this.pierce(p, q, use);
    if (result === "stopped") return;
    const double =
      has(p, "无双") || (has(q, "肉林") && this.female(p)) || (has(p, "肉林") && this.female(q));
    let required = double ? 2 : 1;
    if (result === "normal") {
      while (required && !q.dead) {
        const answer = yield* this.answerCard(
          q,
          ["C04"],
          `${label(p)} 对 ${label(q)} 使用【${faceOf(use.face).name}】，还需 ${required} 张闪。`,
          p,
          q,
          use,
          initial === "C23",
        );
        if (!answer) break;
        this.finishUse(answer);
        required--;
      }
    }
    if ((p.dead && !required) || q.dead) return;
    // 闪可以触发雷击及濒死处理。后续武器效果只能由此时仍装备的武器提供。
    const weapon = this.weapon(p)?.artId;
    if (!required) {
      this.log(`${label(q)} 闪避了杀。`);
      if (weapon === "C28") {
        const next = yield* this.answerCard(
          p,
          ["C01", "C02", "C03"],
          `青龙偃月刀，可继续向 ${label(q)} 出杀。`,
          p,
          q,
          use,
          false,
          true,
          "fixed",
        );
        if (next) {
          yield* this.attack(p, [q], next);
          this.finishUse(next);
        }
        return;
      }
      if (weapon !== "C27") return;
      const cost = owned(p).filter((c) => c.artId !== "C27");
      if (cost.length < 2) return;
      const forced = yield* this.ask(
        p,
        "贯石斧，可弃两张牌强制命中。",
        [
          option("skill", "axe", "贯石斧", {
            skill: "贯石斧",
            ids: ids(cost),
            minCards: 2,
            maxCards: 2,
          }),
        ],
        true,
      );
      if (!forced) return;
      yield* this.discard(p, forced.cards);
    }
    if (weapon === "C25" && owned(q).length && (yield* this.confirm(p, "寒冰剑"))) {
      for (let i = 0; i < 2; i++) {
        const c = yield* this.chooseArea(p, q, "寒冰剑，选择一张牌弃置。");
        if (c) yield* this.discard(q, [c.id]);
      }
      return;
    }
    if (!isSlash(use.face)) throw new Error("当前牌不能当杀使用");
    const n = 1 + drunk + (p.flags.裸衣 ?? 0) + Number(weapon === "C26" && !q.hand.length);
    const hit: Hit = {
      face: use.face,
      cards: use.cards,
      ignoreArmor: weapon === "C23",
      redSlash: use.red === true,
    };
    if (use.face === "C02") hit.element = "fire";
    if (use.face === "C03") hit.element = "thunder";
    yield* this.damage(p, q, n, hit);
  }
}

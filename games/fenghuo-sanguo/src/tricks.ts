import { Attack } from "./attack.js";
import { faceOf, has, label, need } from "./board.js";
import type { Card } from "./deck.js";
import { shown, slashes, type Use, virtual } from "./responses.js";
import { type Flow, type Hero, option } from "./skill-api.js";
import { ids, removeCard, singleCard } from "./table.js";
import { trial } from "./trial.js";

export class Tricks extends Attack {
  *insight(p: Hero): Flow {
    if (has(p, "集智") && (yield* this.confirm(p, "集智"))) this.draw(p, 1);
  }
  *cancel(p: Hero, q: Hero, use: Use, harvest: readonly Card[] = []): Flow<boolean> {
    let canceled = false;
    let count = 0;
    let source = p;
    let active = use;
    for (;;) {
      const order = this.living();
      const menus = order.map((player) => ({
        seat: player.seat,
        privateCards: [],
        options: [
          ...player.hand
            .filter((c) => c.artId === "C18")
            .map((c) =>
              option("respond", `counter:${c.id}`, "无懈可击", { face: "C18", ids: [c.id] }),
            ),
          option("pass", "pass", "放弃"),
        ],
      }));
      const who = label(q);
      const action = canceled ? "恢复" : "抵消";
      const answers = yield {
        stage: "counter",
        actor: null,
        source: source.seat,
        target: q.seat,
        face: active.face,
        // 五谷的剩余明牌先于本轮锦囊展示。不能直接投影包含暗置实体的处理区。
        table: [...harvest, ...shown(active)],
        prompt: `【${faceOf(use.face).name}】对 ${who} 的效果，可用无懈可击${action}。${count ? `第 ${count + 1} 轮。` : ""}`,
        menus,
        ms: trial.ms.counter,
      };
      const chosen = order
        .map((actor) => answers.find((a) => a.seat === actor.seat))
        .find((a) => a && a.action.type !== "pass");
      if (!chosen) break;
      const actor = this.at(chosen.seat);
      if (active !== use) this.finishUse(active);
      const card = singleCard(actor, chosen.action.cards);
      const counter = yield* this.move(actor, [card.id], this.b.processing);
      active = { face: "C18", cards: counter, red: this.red(actor, card), hidden: false };
      source = actor;
      count++;
      this.log(`${label(actor)} 使用无懈可击。`);
      yield* this.insight(actor);
      canceled = !canceled;
    }
    if (active !== use) this.finishUse(active);
    if (canceled) this.log(`【${faceOf(use.face).name}】对 ${label(q)} 的效果已被抵消。`);
    return canceled;
  }

  blocked(q: Hero, face: string, black: boolean) {
    if (q.dead || (black && has(q, "帷幕"))) return true;
    if (["C09", "C19"].includes(face) && has(q, "谦逊")) return true;
    if (face === "C10" && has(q, "空城") && !q.hand.length) return true;
    if (face === "C14" && (has(q, "祸首") || has(q, "巨象"))) return true;
    return ["C14", "C15"].includes(face) && this.armor(q) === "C35";
  }

  *duel(source: Hero, target: Hero): Flow {
    if (this.blocked(target, "C10", false) || source.dead) return;
    const use = virtual("C10");
    if (!(yield* this.cancel(source, target, use))) yield* this.exchange(source, target, use);
  }
  *exchange(attacker: Hero, defender: Hero, use: Use): Flow {
    let p = attacker,
      q = defender;
    while (!p.dead && !q.dead) {
      for (let n = has(p, "无双") ? 2 : 1; n > 0; n--) {
        const answer = yield* this.answerCard(
          q,
          slashes,
          `决斗，${label(q)} 还需打出 ${n} 张杀。`,
          p,
          q,
          use,
        );
        if (!answer) {
          yield* this.damage(p, q, 1 + (p.flags.裸衣 ?? 0), { face: use.face, cards: use.cards });
          return;
        }
        q.flags.用杀 = 1;
        this.finishUse(answer);
      }
      [p, q] = [q, p];
    }
  }
  *fire(p: Hero, q: Hero, use: Use): Flow {
    if (!q.hand.length || p.dead) return;
    const reveal = need(
      yield* this.ask(
        q,
        "火攻，展示一张手牌。",
        [option("skill", "reveal", "展示", { ids: ids(q.hand) })],
        false,
        [],
        { source: p.seat, target: q.seat, face: "C12" },
      ),
    );
    const card = singleCard(q, reveal.cards);
    this.log(`${label(q)} 展示了【${faceOf(card.artId).name}】。`);
    const valid = p.hand.filter((c) => this.suit(p, c) === this.suit(q, card));
    const a = yield* this.ask(
      p,
      "火攻，可弃一张同花色手牌造成火焰伤害。",
      valid.length ? [option("discard", "ignite", "火攻", { ids: ids(valid) })] : [],
      true,
      [],
      { source: p.seat, target: q.seat, face: "C12", table: [card] },
    );
    if (a) {
      yield* this.discard(p, a.cards);
      yield* this.damage(p, q, 1, { face: use.face, element: "fire", cards: use.cards });
    }
  }
  *trick(p: Hero, use: Use, selected: Hero[]): Flow {
    const { face } = use;
    yield* this.insight(p);
    let order = selected;
    if (face === "C07") order = [p];
    if (face === "C11") order = selected.slice(0, 1);
    if (["C14", "C15"].includes(face)) order = this.living(p).filter((t) => t !== p);
    if (face === "C16") order = this.living(p).filter((t) => t.hp < t.maxHp);
    if (face === "C17") order = this.living(p);
    const harvest = face === "C17" ? this.take(order.length) : [];
    const barbarian = face === "C14" ? this.living().find((q) => has(q, "祸首")) : undefined;
    for (const q of order) {
      if (this.blocked(q, face, use.red === false) || (yield* this.cancel(p, q, use, harvest)))
        continue;
      switch (face) {
        case "C07":
          this.draw(q, 2);
          break;
        case "C08":
        case "C09": {
          const c = yield* this.chooseArea(p, q, `${faceOf(face).name}，选取一张牌。`, true);
          if (!c) break;
          if (face === "C08") yield* this.discard(q, [c.id]);
          else yield* this.give(q, p, [c.id]);
          break;
        }
        case "C10":
          yield* this.exchange(p, q, use);
          break;
        case "C11": {
          const victim = need(selected[1]);
          const weapon = this.weapon(q);
          if (
            weapon &&
            !(yield* this.requestSlash(
              q,
              [victim],
              `借刀杀人，向 ${label(victim)} 出杀或交出武器。`,
            )) &&
            this.weapon(q)?.id === weapon.id
          )
            yield* this.give(q, p, [weapon.id]);
          break;
        }
        case "C12":
          yield* this.fire(p, q, use);
          break;
        case "C13":
          q.chained = !q.chained;
          this.log(`${label(q)} ${q.chained ? "进入" : "解除"}连环状态。`);
          break;
        case "C14":
        case "C15": {
          const answer = yield* this.answerCard(
            q,
            face === "C14" ? slashes : ["C04"],
            `【${faceOf(face).name}】，${label(q)} 请打出${face === "C14" ? "杀" : "闪"}。`,
            p,
            q,
            use,
          );
          if (answer) {
            if (face === "C14") q.flags.用杀 = 1;
            this.finishUse(answer);
          } else yield* this.damage(barbarian ?? p, q, 1, { face, cards: use.cards });
          break;
        }
        case "C16":
          this.heal(q, 1);
          break;
        case "C17": {
          const selectedCard = need(
            yield* this.ask(
              q,
              "五谷丰登，选择一张牌。",
              harvest.map((c) => option("skill", c.id, faceOf(c.artId).name, { face: c.artId })),
              false,
              [],
              { source: p.seat, target: q.seat, face, table: harvest },
            ),
          );
          this.receive(q, [removeCard(harvest, selectedCard.key)]);
          break;
        }
        default:
          throw new Error("未知锦囊效果");
      }
    }
    if (harvest.length) this.drop(harvest);
    if (face === "C14") {
      const receiver = this.living().find((q) => q !== p && has(q, "巨象"));
      const cards = use.cards.filter((c) => this.b.processing.some((x) => x.id === c.id));
      if (receiver && cards.length) this.receive(receiver, cards);
    }
  }

  delayed(p: Hero, face: string) {
    return p.judgments.some((c) => (this.b.converted[c.id] ?? c.artId) === face);
  }
  install(p: Hero, card: Card, face: string) {
    this.log(`【${faceOf(face).name}】进入 ${label(p)} 的判定区。`);
    p.judgments.push(removeCard(this.b.processing, card.id));
    if (card.artId !== face) this.b.converted[card.id] = face;
  }
  *judgments(p: Hero): Flow {
    for (const c of [...p.judgments].reverse()) {
      if (p.dead) return;
      // 先结算的闪电可能让庞统发动涅槃。后续只判定仍在本区的原定实体。
      if (!p.judgments.some((card) => card.id === c.id)) continue;
      const face = this.b.converted[c.id] ?? c.artId;
      yield* this.move(p, [c.id], this.b.processing);
      const use: Use = { face, cards: [c], red: this.red(p, c), hidden: false };
      let pass = face === "C21";
      if (!(yield* this.cancel(p, p, use))) {
        const judge = yield* this.judge(p, faceOf(face).name);
        const suit = this.suit(p, judge);
        if (face === "C19" && suit !== "heart") this.skip.play = true;
        if (face === "C20" && suit !== "club") this.skip.draw = true;
        if (face === "C21" && suit === "spade" && judge.rank >= 2 && judge.rank <= 9) {
          pass = false;
          yield* this.damage(null, p, 3, { element: "thunder", face, cards: [c] });
        }
      }
      const next = pass
        ? this.living(p).find(
            (q) => q !== p && !this.delayed(q, face) && !this.blocked(q, face, !this.red(q, c)),
          )
        : undefined;
      if (next) this.install(next, c, face);
      else this.finishUse(use);
    }
  }
}

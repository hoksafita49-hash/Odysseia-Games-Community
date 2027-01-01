import { heroOf, label, need, settle, shuffle } from "./board.js";
import { roster } from "./catalog.js";
import { Play } from "./play.js";
import type { Answer, Flow, Hero, Request } from "./skill-api.js";
import { option } from "./skill-api.js";
import { phaseSkills } from "./skills.js";
import { trial } from "./trial.js";

export class Match extends Play {
  selection(players: Hero[], lord: boolean): Request {
    return {
      actor: lord ? this.lord.seat : null,
      stage: lord ? "lord" : "choose",
      prompt: lord ? "主公先选一名武将。" : "其他玩家同时选将，全部锁定后亮将。",
      source: null,
      target: null,
      face: null,
      table: [],
      ms: lord ? trial.ms.lord : trial.ms.choose,
      menus: players.map((p) => ({
        seat: p.seat,
        privateCards: [],
        options: p.candidates.map((id) =>
          option("choose", `choose:${id}`, need(roster.find((h) => h.artId === id)).name, {
            hero: id,
          }),
        ),
      })),
    };
  }
  choose(p: Hero, answer: Answer) {
    p.hero = need(p.candidates.find((c) => `choose:${c}` === answer.action.key));
    p.candidates = [];
    p.maxHp = heroOf(p).baseHp + Number(p === this.lord);
    p.hp = p.maxHp;
    this.log(
      `${p.seat + 1} 号位${answer.timedOut ? "选将到期，按候选顺序确定" : "选择了"} ${label(p)}。`,
    );
  }
  *opening(): Flow {
    const [answer] = yield this.selection([this.lord], true);
    this.choose(this.lord, need(answer));
    const available = shuffle(
      roster.filter((h) => h.artId !== this.lord.hero),
      this.random,
    );
    const rest = this.players.filter((p) => p !== this.lord);
    for (const p of rest) p.candidates = available.splice(0, trial.candidates).map((h) => h.artId);
    const answers = yield this.selection(rest, false);
    for (const p of rest) this.choose(p, need(answers.find((a) => a.seat === p.seat)));
    for (const p of this.living()) this.draw(p, trial.opening);
    this.b.round = 1;
    this.b.phase = "prepare";
  }
  advance() {
    const p = this.turn;
    const next = need(this.living(p).find((q) => q !== p));
    if (next === this.lord) this.b.round++;
    if (this.b.round > trial.maxRounds) {
      settle(this.b, null, "达到试局轮数上限，本局中止。");
      return;
    }
    this.b.turn = next.seat;
    this.b.phase = "prepare";
  }

  /** 每个稳定边界只继续一个阶段或一张牌。嵌套效果尚未结清时保留本段输入。 */
  *unit(): Flow {
    if (!this.b.phase) return yield* this.opening();
    const p = this.turn;
    if (p.dead) return this.advance();
    const phase = this.phase;
    if (phase === "prepare") {
      this.b.skip = {};
      this.b.playMs = trial.ms.play;
      for (const q of this.players) q.flags = {};
      if (p.flipped) {
        p.flipped = false;
        this.log(`${label(p)} 翻回正面，跳过此回合。`);
        return this.advance();
      }
      this.log(`第 ${this.b.round} 轮，轮到 ${label(p)}。`);
    }
    if (!this.skip[phase] && !(phase === "play" && p.flags.started)) yield* phaseSkills(this);
    if (p.dead) return this.advance();
    switch (phase) {
      case "prepare":
        this.b.phase = "judge";
        break;
      case "judge":
        if (!this.skip.judge) yield* this.judgments(p);
        this.b.phase = "draw";
        break;
      case "draw":
        if (!this.skip.draw)
          this.draw(p, this.b.round === 1 && p === this.lord ? trial.firstDraw : trial.draw);
        this.b.phase = "play";
        break;
      case "play":
        p.flags.started = 1;
        if (this.skip.play || this.b.playMs <= 0) this.b.phase = "discard";
        else yield* this.playOne();
        break;
      case "discard":
        if (!this.skip.discard && p.hand.length > p.hp)
          yield* this.forceDiscard(p, p.hand.length - p.hp, true);
        this.b.phase = "finish";
        break;
      case "finish":
        this.advance();
        break;
    }
  }
}

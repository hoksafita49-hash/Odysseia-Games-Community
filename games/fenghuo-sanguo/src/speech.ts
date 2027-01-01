import { isSeat } from "@odysseia/game-sdk";
import type { FenghuoState } from "./engine.js";
import { Match } from "./match.js";
import { fenghuoVersion } from "./protocol.js";
import type { Flow, Hero } from "./skill-api.js";

/** 只跟踪当前结算单元中尚未返回的救援调用，含涅槃、蛊惑和死亡奖惩插入的技能。 */
class SpeechProbe extends Match {
  depth = 0;

  override *rescue(p: Hero, killer: Hero | null): Flow {
    this.depth++;
    try {
      yield* super.rescue(p, killer);
    } finally {
      this.depth--;
    }
  }
}

function outsideRescue({ cursor, window }: FenghuoState): boolean {
  if (!cursor || !window) return false;
  // 独立出牌窗是单元入口，尚未执行任何选择。嵌套窗只重放本单元，不遍历整局历史。
  if (window.stage === "play" && !cursor.decisions.length) return true;
  try {
    const { base, decisions, rolls } = structuredClone(cursor);
    let index = 0;
    const probe = new SpeechProbe(base, (bound) => {
      const roll = rolls[index++];
      if (!roll || roll.bound !== bound || !isSeat(roll.value, bound))
        throw new Error("发言检查缺少有效的本段抽值");
      return roll.value;
    });
    const flow = probe.unit();
    let step = flow.next();
    for (const answers of decisions) {
      if (step.done) return false;
      step = flow.next(answers);
    }
    return (
      !step.done &&
      step.value.stage === window.stage &&
      step.value.actor === window.actor &&
      index === rolls.length &&
      probe.depth === 0
    );
  } catch {
    // 无法确认当前结算栈时关闭局中发言，不影响对局。
    return false;
  }
}

/** 仅判已由房间核准的免费身份桌局中发言。席位来自认证连接，等待与赛后由房间另判。 */
export function identitySpeech(state: FenghuoState, seat: number | null): boolean {
  const { board: b, window: w } = state;
  if (
    b.ruleVersion !== fenghuoVersion ||
    (b.seats !== 5 && b.seats !== 8) ||
    !isSeat(seat, b.seats) ||
    b.result !== null ||
    !b.phase ||
    b.round < 1 ||
    !w ||
    w.stage === "lord" ||
    w.stage === "choose" ||
    w.stage === "rescue"
  )
    return false;
  const p = b.players[seat];
  return (
    p?.seat === seat &&
    !p.dead &&
    !p.left &&
    !p.offline &&
    b.players.length === b.seats &&
    b.players.every((q) => q.hero && (q.dead || q.hp > 0)) &&
    outsideRescue(state)
  );
}

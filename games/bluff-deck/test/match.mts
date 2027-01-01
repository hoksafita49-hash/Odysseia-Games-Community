import assert from "node:assert/strict";
import { cpus, release } from "node:os";
import { isDeepStrictEqual } from "node:util";
import { bluffEngine as game, type State } from "@odysseia/bluff-deck";
import type {
  Action,
  GameCommand,
  GameContext,
  GameInput,
  GameView,
  Step,
  Timer,
} from "@odysseia/game-sdk";

type Random = GameContext["random"];
export interface Turn {
  before: State;
  command: GameCommand;
  timer: Timer;
  kind: Action["type"] | "timeout" | "forced" | "leave" | "handoff" | "batched";
  step: Step<State>;
  replay(copy: State): Step<State> | null;
}

// 测试专用。服务端抽取与操作选择各自推进，不让选牌读取洗牌状态。
function generator(seed: number): Random {
  let value = Math.imul(seed, 0x9e3779b1) >>> 0;
  return (max) => {
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
    return Math.floor((value / 4294967296) * max);
  };
}

function choose({ legal, hand }: GameView, pick: Random): Action {
  if (legal.includes("challenge") && (!legal.includes("play") || pick(4) === 0))
    return { type: "challenge" };
  assert.ok(legal.includes("play") && hand.length);
  const pool = hand.map((card) => card.id);
  const count = 1 + pick(Math.min(pool.length, 3));
  const cardIds: string[] = [];
  while (cardIds.length < count) cardIds.push(...pool.splice(pick(pool.length), 1));
  return { type: "play", cardIds };
}

// 每四个种子分别覆盖无离席、旁席退出、行动席退出、被质疑者同刻退出。
function scenario(seed: number, version: number, mine: GameView, action: Action): Turn["kind"] {
  if (version === 2) {
    if (seed % 4 === 1) return "leave";
    if (seed % 4 === 2) return "handoff";
    if (seed % 4 === 3) return "batched";
  }
  if (!mine.legal.includes("play")) return "forced";
  return version % 5 === 0 ? "timeout" : action.type;
}

export function playMatch(
  seed: number,
  turnMs: GameInput["turnMs"],
  interrupt?: (turn: Turn) => State,
) {
  const gameId = `y03-${seed}-${turnMs}`;
  const random = generator(seed);
  const pick = generator(seed ^ 0x5a5a5a5a);
  let state = game.init({ gameId, turnMs, ruleVersion: "Y-0.3" }, { now: 0, random }).state;
  let timeouts = 0;
  // 最多 23 次受罚，每轮至多 19 手和一次质疑，另含一次离席。
  for (let version = 1; version <= 23 * 20 + 2; version++) {
    const result = game.finish(state);
    if (result) return { steps: version - 1, timeouts, result };
    const timer = game.timer(state);
    const seat = game.project(state, null).actor;
    assert.ok(timer && seat !== null, "未终局却无行动席或计时器");
    const mine = game.project(state, seat);
    const choice = choose(mine, pick);
    const kind = scenario(seed, version, mine, choice);
    const action: Action = kind === "batched" ? { type: "challenge" } : choice;
    const command: GameCommand = {
      gameId,
      expectedVersion: version,
      seat,
      actionId: `${gameId}-${version}`,
      action,
    };
    if (kind === "forced" || kind === "timeout") timeouts++;
    const run = (s: State, draw: Random) => {
      const ctx = { now: timer.deadline - 1, random: draw };
      if (kind === "batched") {
        assert.ok(mine.last && mine.legal.includes("challenge"));
        return game.reduce(s, command, { ...ctx, leaving: [mine.last.seat] });
      }
      if (kind === "handoff") return game.leave(s, [seat], { ...ctx, now: timer.deadline - 2 });
      if (kind === "leave") {
        const other = mine.players.find(
          (p) => p.active && p.seat !== seat && p.seat !== mine.last?.seat,
        );
        assert.ok(other);
        return game.leave(s, [other.seat], { ...ctx, now: timer.deadline - 2 });
      }
      if (kind === "forced" || kind === "timeout")
        return game.timeout(s, timer, { ...ctx, now: timer.deadline });
      return game.reduce(s, command, ctx);
    };
    if (!interrupt) {
      const step = run(state, random);
      assert.ok(step, "连续对局拒绝合法操作");
      state = step.state;
      continue;
    }
    // 回放只消费此步已记录的上界与抽值，不从恢复后的状态重新抽牌。
    const tape: [number, number][] = [];
    const step = run(state, (max) => {
      const draw = random(max);
      tape.push([max, draw]);
      return draw;
    });
    assert.ok(step, "中断对局拒绝合法操作");
    state = interrupt({
      before: state,
      command,
      timer,
      kind,
      step,
      replay(copy) {
        let cursor = 0;
        const repeated = run(copy, (max) => {
          const pair = tape[cursor++];
          assert.ok(pair && pair[0] === max, "恢复后随机调用顺序改变");
          return pair[1];
        });
        assert.equal(cursor, tape.length, "恢复后抽取次数减少");
        return repeated;
      },
    });
  }
  throw new Error(`种子 ${seed} 超过对局步数上界`);
}

if (import.meta.main) {
  // 单进程、串行、无网络与存储。只计连续路径及策略开销，不计回放与恢复检查。
  console.log(process.version, process.platform, release(), process.arch, cpus()[0]?.model);
  for (const ms of [20000, 40000] as const) {
    for (let seed = 1; seed <= 16; seed++) playMatch(seed, ms);
    const start = performance.now();
    const games = Array.from({ length: 256 }, (_, i) => playMatch(i + 1, ms));
    const elapsed = performance.now() - start;
    const steps = games.reduce((sum, g) => sum + g.steps, 0);
    const timeouts = games.reduce((sum, g) => sum + g.timeouts, 0);
    console.log(
      `${ms} ms，种子 1～256，${steps} 步，${timeouts} 次超时，总计 ${elapsed.toFixed(2)} ms，平均每局 ${(elapsed / games.length).toFixed(3)} ms`,
    );
    for (const [i, g] of games.entries()) {
      assert.ok(isDeepStrictEqual(g, playMatch(i + 1, ms)), `种子 ${i + 1} 重演不一致`);
    }
    console.log("逐局重演的终局、步数与超时数一致");
  }
}

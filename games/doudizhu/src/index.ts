import type { GameContext, GameEngine, Step, Timer } from "@odysseia/game-sdk";
import { createFreeRoom } from "./free-room.js";
import {
  type Action,
  type Board,
  bySeat,
  type Event,
  type Input,
  type Operation,
  type Seat,
  type Snapshot,
  type State,
  seats,
} from "./model.js";
import { legalPlays } from "./plays.js";
import { factors, type Result } from "./result.js";
import { type Draw, Round, recordingDraw } from "./round.js";

export { beats, type Card, classify, type Kind, type Pattern, rank } from "./cards.js";
export {
  type Action,
  type Command,
  type Input,
  type Seat,
  type Snapshot,
  type State,
  seats,
} from "./model.js";
export type { Result } from "./result.js";

type Context = GameContext<Seat>;
function validTime(now: number) {
  return Number.isSafeInteger(now) && now >= 0 && now <= Number.MAX_SAFE_INTEGER - 40000;
}
function validId(id: string) {
  return typeof id === "string" && !!id.trim();
}
function validBatch(batch: readonly Seat[]) {
  return (
    Array.isArray(batch) &&
    batch.length <= 3 &&
    [...batch].every((s) => seats.includes(s)) &&
    new Set(batch).size === batch.length
  );
}

function init(input: Input, ctx: Context): Step<State, Event> {
  if (
    !input ||
    !validId(input.gameId) ||
    input.ruleVersion !== "D1-R0.3" ||
    !["standard", "relaxed"].includes(input.clock) ||
    !["free", "coin"].includes(input.mode) ||
    !validTime(ctx.now) ||
    ctx.leaving?.length
  )
    throw new Error("开局参数不合法");
  const { gameId, ruleVersion, mode, clock } = input;
  const settings = { gameId, ruleVersion, mode, clock };
  const draws: number[] = [];
  const draw = recordingDraw((n) => ctx.random(n), draws);
  const first = seats[draw(3)];
  if (first === undefined) throw new Error("首叫席无效");
  const board: Board = {
    phase: "call",
    deadline: 0,
    version: 0,
    eventSeq: 0,
    actor: null,
    first,
    deal: 0,
    hands: [[], [], []],
    bottom: [],
    caller: null,
    candidate: null,
    landlord: null,
    choices: [null, null, null],
    pending: [],
    pendingAt: null,
    multipleBatches: false,
    table: null,
    plays: [0, 0, 0],
    history: [],
    result: null,
  };
  const round = new Round(settings, board, ctx.now);
  round.deal(draw);
  return {
    state: { board, journal: { input: settings, start: ctx.now, draws, steps: [] } },
    events: structuredClone(round.events),
  };
}

// 窗口代次仅随公开行动变化。暗选与待处理离席单独增加快照版本。
function timer({ board, journal }: State): Timer | null {
  if (board.phase === "finished" || board.phase === "review") return null;
  return {
    generation: board.version,
    deadline: board.deadline,
    windowId: `${journal.input.gameId}/${board.version}`,
  };
}

function validStepTime(state: State, now: number) {
  const { journal } = state;
  return validTime(now) && now >= (journal.steps.at(-1)?.now ?? journal.start);
}

/** 仅供服务端逐项枚举。不得向客户端发送暗选资格或用候选代替命令校验。 */
export function* legalActions(state: State, seat: Seat, now: number): Generator<Action> {
  const b = state.board;
  if (!seats.includes(seat) || !validStepTime(state, now) || now >= b.deadline) return;
  if (b.phase === "double") {
    if (b.pending.length || b.choices[seat] !== null) return;
  } else if (b.actor !== seat) return;
  if (b.phase === "call" || b.phase === "rob" || b.phase === "double") {
    yield { type: b.phase, yes: false };
    yield { type: b.phase, yes: true };
  } else if (b.phase === "play") {
    if (b.table) yield { type: "pass" };
    for (const cards of legalPlays(b.hands[seat], b.table?.pattern)) yield { type: "play", cards };
  }
}

function advance(state: State, op: Operation, ctx: Context): Step<State, Event> | null {
  const { journal, board } = state;
  const active = timer(state);
  const { now, leaving = [] } = ctx;
  if (!active || !validStepTime(state, now) || !validBatch(leaving)) return null;
  let batch = seats.filter((s) => leaving.includes(s));
  if (op.type === "command") {
    const cmd = op.command;
    if (
      !cmd ||
      now >= active.deadline ||
      cmd.gameId !== journal.input.gameId ||
      !validId(cmd.actionId) ||
      !seats.includes(cmd.seat) ||
      cmd.expectedVersion !== board.version
    )
      return null;
    // 运行时保留原回执。这里也禁止旧动作号在后续回合再次生效。
    if (
      journal.steps.some(
        ({ operation: p }) =>
          p.type === "command" &&
          p.command.seat === cmd.seat &&
          p.command.actionId === cmd.actionId,
      )
    )
      return null;
  } else if (op.type === "timeout") {
    if (
      now < active.deadline ||
      op.timer?.generation !== active.generation ||
      op.timer.deadline !== active.deadline ||
      op.timer.windowId !== active.windowId
    )
      return null;
  } else {
    if (!validBatch(op.seats) || !op.seats.length) return null;
    batch = seats.filter((s) => leaving.includes(s) || op.seats.includes(s));
  }
  const draws: number[] = [];
  const draw = recordingDraw((n) => ctx.random(n), draws);
  const round = new Round(journal.input, structuredClone(board), now);
  if (op.type === "command") {
    if (!round.act(op.command.seat, op.command.action, draw)) return null;
  } else if (now >= active.deadline) round.expire(draw);
  round.depart(batch);
  if (!round.events.length) return null;
  const entry = { operation: structuredClone(op), now, leaving: [...leaving], draws };
  const updated = { ...journal, steps: [...journal.steps, entry] };
  return { state: { board: round.board, journal: updated }, events: structuredClone(round.events) };
}

function project({ board: b, journal: { input } }: State, seat: Seat | null) {
  const self =
    seat !== null &&
    seats.includes(seat) &&
    !b.pending.includes(seat) &&
    b.phase !== "review" &&
    b.phase !== "finished"
      ? { seat, hand: b.hands[seat], choice: b.phase === "double" ? b.choices[seat] : null }
      : null;
  return structuredClone({
    ...input,
    phase: b.phase,
    version: b.version,
    actor: b.actor,
    deadline: b.phase === "finished" || b.phase === "review" ? null : b.deadline,
    deal: b.deal,
    first: b.first,
    candidate: b.phase === "rob" ? b.candidate : null,
    landlord: b.landlord,
    bottom: b.landlord === null ? null : b.bottom,
    counts: bySeat((s) => b.hands[s].length),
    plays: b.plays,
    table: b.table,
    history: b.history,
    multipliers: factors(b),
    self,
  });
}

function snapshot({ board, journal }: State): Snapshot {
  return {
    ruleVersion: journal.input.ruleVersion,
    stateVersion: journal.steps.length + 1,
    eventSeq: board.eventSeq,
    data: structuredClone(journal),
  };
}

// 短局只保存已受理的输入和每步随机抽取值，恢复时重走相同校验，不信任外部传入的手牌或结论。
function replay<T>(draws: number[], run: (random: Draw) => T): T {
  if (!Array.isArray(draws)) throw new Error("缺少随机记录");
  let cursor = 0;
  const value = run(() => draws[cursor++] ?? -1);
  if (cursor !== draws.length) throw new Error("随机记录长度不符");
  return value;
}
function restore(saved: Snapshot): State {
  const { input, start, draws, steps } = saved.data;
  if (
    saved.ruleVersion !== input.ruleVersion ||
    !Array.isArray(steps) ||
    steps.length + 1 !== saved.stateVersion
  )
    throw new Error("快照版本不符");
  let state = replay(draws, (random) => init(input, { now: start, random })).state;
  for (const { operation, now, leaving, draws: values } of steps) {
    if (!["command", "leave", "timeout"].includes(operation.type)) throw new Error("未知回放操作");
    const step = replay(values, (random) => advance(state, operation, { now, leaving, random }));
    if (!step) throw new Error("快照含非法操作");
    state = step.state;
  }
  if (state.board.eventSeq !== saved.eventSeq) throw new Error("事件序号不符");
  return state;
}
export interface DoudizhuSpec {
  seat: Seat;
  action: Action;
  event: Event;
  input: Input;
  view: ReturnType<typeof project>;
  snapshot: Snapshot;
  result: Result;
}
export const doudizhuEngine: GameEngine<State, DoudizhuSpec> = {
  init,
  timer,
  project,
  snapshot,
  restore,
  reduce: (state, command, ctx) => advance(state, { type: "command", command }, ctx),
  leave: (state, seats, ctx) => advance(state, { type: "leave", seats }, ctx),
  timeout: (state, timer, ctx) => advance(state, { type: "timeout", timer }, ctx),
  finish: ({ board }) => structuredClone(board.result),
};

export const doudizhuFreeRoom = createFreeRoom(doudizhuEngine);

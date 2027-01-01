import { isDeepStrictEqual } from "node:util";
import { type GameEngine, isSeat, type Step, type Timer } from "@odysseia/game-sdk";
import { deal } from "./deck.js";
import {
  type Action,
  accepts,
  type Context,
  type Input,
  type Operation,
  type RecordEntry,
  type Seat,
  type Snapshot,
  type State,
  version,
} from "./model.js";
import { Resolution } from "./resolve.js";
import { restore, snapshot, timing } from "./snapshot.js";
import { finish, project } from "./view.js";

export type { Card, Kind } from "./deck.js";
export type {
  Action,
  Context,
  Input,
  RecordEntry,
  Seat,
  Snapshot,
  State,
  Timing,
} from "./model.js";
export { trial, version } from "./model.js";
export { fuseRound, type RoundSnapshot, type RoundState } from "./round.js";
export {
  type RoundAction,
  type RoundInput,
  type RoundKind,
  type RoundView,
  roundKinds,
  roundVersion,
} from "./round-board.js";
export type BombSpec = {
  seat: Seat;
  input: Input;
  action: Action;
  event: RecordEntry;
  view: ReturnType<typeof project>;
  snapshot: Snapshot;
  result: ReturnType<typeof finish>;
};

function validTime(now: number) {
  return Number.isSafeInteger(now) && now >= 0;
}
function matches(current: Timer, timer: Timer) {
  return (
    timer.generation === current.generation &&
    timer.deadline === current.deadline &&
    timer.windowId === current.windowId
  );
}
function record(op: Operation, ctx: Context, seq: number, gameId: string) {
  const event: RecordEntry = {
    gameId,
    seq,
    at: ctx.now,
    op: structuredClone(op),
    leaving: [...(ctx.leaving ?? [])],
    rolls: [],
    effects: [],
  };
  const random = (bound: number) => {
    const value = ctx.random(bound);
    event.rolls.push({ bound, value });
    return value;
  };
  return { event, random };
}
function init(input: Input, ctx: Context): Step<State, RecordEntry> {
  if (
    input.ruleVersion !== version ||
    typeof input.gameId !== "string" ||
    !input.gameId.trim() ||
    !validTime(ctx.now) ||
    ctx.leaving?.length
  )
    throw new Error("开局参数无效");
  const times = timing(input.timing);
  const { event, random } = record({ type: "init", input }, ctx, 1, input.gameId);
  const { hands, deck, first } = deal(input.count, random);
  const state: State = {
    gameId: input.gameId,
    ruleVersion: version,
    timing: times,
    players: hands.map((hand, i) => ({
      seat: i as Seat,
      hand,
      out: null,
      sealed: [],
      peek: [],
      exchange: null,
    })),
    deck,
    spent: [],
    phase: { type: "act" },
    timer: null,
    last: { played: null, drawnBy: null, removed: 0 },
    turn: first as Seat,
    pending: [],
    eliminated: [],
    version: 1,
    now: ctx.now,
  };
  new Resolution(state, random).open({ type: "act" });
  return { state, events: [event] };
}

// 同刻先锁合法输入或裁决到期，再合并离席。重投原命令由版本拒绝，原回执由运行时按局、席、动作号返回。
function step(
  s: State,
  op: Exclude<Operation, { type: "init" }>,
  ctx: Context,
): Step<State, RecordEntry> | null {
  const timer = s.timer;
  if (!timer || !validTime(ctx.now) || ctx.now < s.now) return null;
  if (op.type === "timeout") {
    if (!matches(timer, op.timer) || ctx.now < timer.deadline) return null;
  } else if (ctx.now >= timer.deadline) return null;
  if (op.type === "move" && (!isSeat(op.command.seat, s.players.length) || !accepts(s, op.command)))
    return null;
  const batch = [...(ctx.leaving ?? []), ...(op.type === "leave" ? op.seats : [])];
  if (batch.some((seat) => !isSeat(seat, s.players.length))) return null;
  const pending = s.players
    .filter((p) => !p.out && (batch.includes(p.seat) || s.pending.includes(p.seat)))
    .map((p) => p.seat);
  if (op.type === "leave" && pending.length === s.pending.length) return null;
  const state = structuredClone(s);
  state.pending = pending;
  state.now = op.type === "timeout" ? timer.deadline : ctx.now;
  const { event, random } = record(op, ctx, ++state.version, s.gameId);
  const resolution = new Resolution(state, random);
  switch (op.type) {
    case "move":
      resolution.move(op.command.action);
      break;
    case "timeout":
      resolution.close();
      break;
    case "leave":
      if (state.phase.type === "act") resolution.settle(false, null, true);
      break;
  }
  event.effects = structuredClone(resolution.effects);
  if (event.effects.length) {
    const played = event.effects.find((e) => e.type === "play");
    state.last = {
      played: played ? { seat: played.seat, kind: played.card.kind } : null,
      drawnBy: event.effects.find((e) => e.type === "draw")?.seat ?? null,
      removed: event.effects.filter((e) => e.type === "remove").length,
    };
  }
  return { state, events: [event] };
}

export const bombParty: GameEngine<State, BombSpec> = {
  init,
  reduce: (s, command, ctx) => step(s, { type: "move", command }, ctx),
  timeout: (s, timer, ctx) => step(s, { type: "timeout", timer }, ctx),
  leave: (s, seats, ctx) => step(s, { type: "leave", seats }, ctx),
  timer: (s) => (s.timer ? { ...s.timer } : null),
  project,
  snapshot,
  restore,
  finish,
};

// 只消费服务端已记录的抽值。序号断档、输入过期或抽取范围漂移时拒绝继续恢复。
export function replay(base: Snapshot | null, events: readonly RecordEntry[]): State {
  let s = base ? restore(base) : null;
  for (const e of events) {
    let i = 0;
    const ctx: Context = {
      now: e.at,
      leaving: e.leaving,
      random: (bound) => {
        const roll = e.rolls[i++];
        if (!roll || roll.bound !== bound) throw new Error("回放抽取范围不一致");
        return roll.value;
      },
    };
    if (e.seq !== (s?.version ?? 0) + 1) throw new Error("回放序号不连续");
    const result: Step<State, RecordEntry> | null =
      e.op.type === "init" ? (s ? null : init(e.op.input, ctx)) : s ? step(s, e.op, ctx) : null;
    if (
      !result ||
      result.state.gameId !== e.gameId ||
      i !== e.rolls.length ||
      !isDeepStrictEqual(result.events[0]?.effects, e.effects)
    )
      throw new Error("回放事件无效");
    s = result.state;
  }
  if (!s) throw new Error("缺少开局记录");
  return s;
}

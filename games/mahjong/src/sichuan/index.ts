import type { GameContext, GameEngine, GameSnapshot, Timer } from "@odysseia/game-sdk";
import {
  deal,
  four,
  paceResponses,
  randomIndex,
  type Seat,
  seats,
  shuffleWall,
} from "../core/index.js";
import { freeRoom } from "./free-room.js";
import {
  type Action,
  active,
  type Entry,
  type Input,
  type Operation,
  options,
  type Replay,
  type State,
  type Table,
} from "./model.js";
import { act, checkTable, closeAbandoned, expire, open } from "./play.js";
import { required } from "./rules.js";
import { finish, project } from "./view.js";

export type {
  Action as SichuanAction,
  Input as SichuanInput,
  State as SichuanState,
} from "./model.js";
export * as sichuanRules from "./rules.js";
export type { Dry as SichuanDry, Fact as SichuanFact } from "./settlement.js";
export { settle as settleSichuan } from "./settlement.js";

type Snapshot = GameSnapshot<Replay, Input["ruleVersion"]>;
type Context = GameContext<Seat>;
type Event = {
  type: "start" | "step" | "end";
  seq: number;
  phase: Table["phase"]["kind"];
  entry: Entry | null;
};
export interface SichuanSpec {
  seat: Seat;
  input: Input;
  action: Action;
  event: Event;
  snapshot: Snapshot;
  view: ReturnType<typeof project>;
  result: NonNullable<ReturnType<typeof finish>>;
}
function timer(t: Table): Timer | null {
  return t.phase.kind === "end"
    ? null
    : {
        generation: t.generation,
        deadline: t.deadline,
        windowId: `${t.input.gameId}/${t.generation}`,
      };
}
function capture(ctx: Context, values: number[]) {
  return (limit: number) => {
    const n = ctx.random(limit);
    values.push(n);
    return n;
  };
}
function init(input: Input, ctx: Context) {
  if (
    input?.ruleVersion !== "M2-R0.3" ||
    typeof input.gameId !== "string" ||
    !input.gameId.trim() ||
    !["standard", "relaxed", "control4"].includes(input.timing) ||
    !["free", "coins"].includes(input.mode) ||
    !Number.isSafeInteger(ctx.now) ||
    ctx.now < 0 ||
    ctx.leaving?.length
  )
    throw Error("开局参数错误");
  const config: Input = {
    gameId: input.gameId,
    ruleVersion: input.ruleVersion,
    mode: input.mode,
    timing: input.timing,
  };
  const replay: Replay = {
    paced: config.mode === "free",
    input: config,
    start: ctx.now,
    random: [],
    entries: [],
  };
  const random = capture(ctx, replay.random);
  const dealer = required(seats[randomIndex(random, 4)]);
  const { hands, firstDraw, remaining } = deal(shuffleWall(108, random), dealer);
  const state: State = {
    input: config,
    dealer,
    firstDraw,
    wall: remaining,
    hands: four((s) => ({ concealed: hands[s], melds: [] })),
    phase: { kind: "exchange", choices: {} },
    missing: null,
    exchange: null,
    river: [],
    facts: [],
    batches: [],
    passed: four(() => false),
    left: four(() => false),
    generation: 0,
    version: 1,
    now: ctx.now,
    deadline: 0,
    replay,
  };
  open(state, state.phase);
  checkTable(state);
  const event: Event = { type: "start", seq: 1, phase: "exchange", entry: null };
  return { state, events: [event] };
}

function step(state: State, op: Operation, ctx: Context) {
  const current = timer(state);
  const leaving = ctx.leaving ?? [];
  if (
    !current ||
    !Number.isSafeInteger(ctx.now) ||
    ctx.now < state.now ||
    !leaving.every((s) => seats.includes(s))
  )
    return null;
  const { replay, ...body } = state;
  const t: Table = structuredClone(body);
  t.version++;
  t.now = ctx.now;
  const random: number[] = [];
  if (op.type === "timer") {
    const x = op.timer;
    if (
      !x ||
      x.generation !== current.generation ||
      x.deadline !== current.deadline ||
      x.windowId !== current.windowId ||
      ctx.now < current.deadline
    )
      return null;
    expire(t, capture(ctx, random), leaving);
  } else {
    if (ctx.now >= current.deadline) return null;
    if (op.type === "action") {
      const c = op.command;
      if (
        !c ||
        c.gameId !== t.input.gameId ||
        !seats.includes(c.seat) ||
        typeof c.actionId !== "string" ||
        !c.actionId.trim() ||
        !Number.isSafeInteger(c.expectedVersion) ||
        c.expectedVersion !== state.generation
      )
        return null;
      if (
        replay.entries.some(
          (e) =>
            e.op.type === "action" &&
            e.op.command.seat === c.seat &&
            e.op.command.actionId === c.actionId,
        )
      )
        return null;
      if (!act(t, c.seat, c.action, leaving)) return null;
    } else if (op.type === "leave") {
      if (
        !op.seats.every((s) => seats.includes(s)) ||
        !op.seats.some((s) => active(t).includes(s) && !t.left[s])
      )
        return null;
      for (const s of op.seats) if (active(t).includes(s)) t.left[s] = true;
    } else return null;
  }
  if (t.phase.kind !== "end")
    for (const s of leaving) if (active(state).includes(s)) t.left[s] = true;
  closeAbandoned(t);
  if (replay.paced && t.phase.kind === "response") {
    t.deadline = paceResponses(
      t.phase.window,
      t.now,
      (s) => !t.left[s] && options(t, s).length > 0,
    );
  }
  checkTable(t);
  const entry = structuredClone({ seq: t.version, op, now: t.now, leaving, random });
  const event: Event = {
    type: t.phase.kind === "end" ? "end" : "step",
    seq: t.version,
    phase: t.phase.kind,
    entry: structuredClone(entry),
  };
  return {
    state: { ...t, replay: { ...replay, entries: [...replay.entries, entry] } },
    events: [event],
  };
}

// 快照只保存开局输入和服务端受理日志。逐步重演，拒绝缺序、过期、缺随机数或多余抽取。
function restore(snapshot: Snapshot): State {
  const { data, stateVersion, eventSeq, ruleVersion } = snapshot;
  if (
    ruleVersion !== data.input.ruleVersion ||
    eventSeq !== stateVersion ||
    stateVersion !== data.entries.length + 1
  )
    throw Error("快照版本不一致");
  function replay<T>(values: number[], run: (random: Context["random"]) => T): T {
    let cursor = 0;
    const result = run(() => required(values[cursor++]));
    if (cursor !== values.length) throw Error("随机记录不完整");
    return result;
  }
  let state = replay(data.random, (random) => init(data.input, { now: data.start, random })).state;
  if (data.paced === undefined) delete state.replay.paced;
  else if (data.paced !== state.replay.paced) throw Error("响应计时版本不符");
  for (const entry of data.entries) {
    if (entry.seq !== state.version + 1) throw Error("快照步骤不连续");
    const next = replay(entry.random, (random) =>
      step(state, entry.op, { now: entry.now, leaving: entry.leaving, random }),
    );
    if (!next) throw Error("快照不能重演");
    state = next.state;
  }
  return state;
}

export const sichuanEngine: GameEngine<State, SichuanSpec> = {
  init,
  reduce: (state, command, ctx) => step(state, { type: "action", command }, ctx),
  leave: (state, seats, ctx) => step(state, { type: "leave", seats }, ctx),
  timeout: (state, timer, ctx) => step(state, { type: "timer", timer }, ctx),
  timer,
  project,
  finish,
  snapshot: (state) => ({
    ruleVersion: state.input.ruleVersion,
    stateVersion: state.version,
    eventSeq: state.version,
    data: structuredClone(state.replay),
  }),
  restore,
};

export { isSichuanAction } from "./free-room.js";
export const sichuanFreeRoom = freeRoom(sichuanEngine);

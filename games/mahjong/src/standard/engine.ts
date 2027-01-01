import type { GameCommand, GameContext, GameEngine, GameSnapshot, Timer } from "@odysseia/game-sdk";
import {
  faceOf,
  four,
  paceResponses,
  randomIndex,
  type Seat,
  seats,
  shuffleWall,
} from "../core/index.js";
import type { StandardAction } from "./options.js";
import {
  checkTable,
  config,
  depart,
  expire,
  options,
  play,
  type StandardInput,
  standardVersion,
  start,
  type Table,
} from "./table.js";

type Command = GameCommand<StandardAction, Seat>;
type Context = GameContext<Seat>;
type Intent =
  | { type: "action"; command: Command }
  | { type: "timeout"; timer: Timer }
  | { type: "leave"; seats: readonly Seat[] };
type RecordStep = { now: number; intent: Intent; leaving: readonly Seat[] };
type Seed = {
  paced?: boolean;
  input: StandardInput;
  dealer: Seat;
  wall: number[];
  started: number;
};
type Log = { seed: Seed; steps: RecordStep[] };
export interface StandardState {
  table: Table;
  version: number;
  now: number;
  log: Log;
}
type Snapshot = GameSnapshot<Log, typeof standardVersion>;
type Event =
  { seq: number; type: "start"; seed: Seed } | { seq: number; type: "step"; record: RecordStep };
export interface StandardSpec {
  seat: Seat;
  action: StandardAction;
  event: Event;
  input: StandardInput;
  view: ReturnType<typeof project>;
  snapshot: Snapshot;
  result: NonNullable<ReturnType<typeof finish>>;
}
function validTime(now: number) {
  return Number.isSafeInteger(now) && now >= 0 && now <= Number.MAX_SAFE_INTEGER - 30000;
}
function initial(seed: Seed): StandardState {
  if (!validTime(seed.started)) throw new Error("开局时钟错误");
  const table = start(seed.input, seed.dealer, seed.wall, seed.started);
  return { table, version: 1, now: seed.started, log: { seed: structuredClone(seed), steps: [] } };
}
function timer({ table: t }: StandardState): Timer | null {
  if (t.phase.kind === "end") return null;
  return {
    generation: t.generation,
    deadline: t.deadline,
    windowId: `${t.input.gameId}/${t.generation}`,
  };
}
function advance(state: StandardState, record: RecordStep): StandardState | null {
  const { intent, now, leaving } = record;
  const active = timer(state);
  if (!active || !validTime(now) || now < state.now || !leaving.every((s) => seats.includes(s)))
    return null;
  const t = structuredClone(state.table);
  if (intent.type === "timeout") {
    const wake = intent.timer;
    if (
      now < t.deadline ||
      !wake ||
      wake.deadline !== active.deadline ||
      wake.generation !== active.generation ||
      wake.windowId !== active.windowId
    )
      return null;
    expire(t, now);
  } else {
    if (now >= t.deadline) return null;
    if (intent.type === "action") {
      const c = intent.command;
      // 私密响应只增加服务端记录序号，所有人继续引用开窗时的公开版本。
      if (
        !c ||
        c.gameId !== t.input.gameId ||
        c.expectedVersion !== t.generation ||
        !seats.includes(c.seat) ||
        typeof c.actionId !== "string" ||
        !c.actionId.trim() ||
        state.log.steps.some(
          (x) =>
            x.intent.type === "action" &&
            x.intent.command.seat === c.seat &&
            x.intent.command.actionId === c.actionId,
        )
      )
        return null;
      if (!play(t, c.seat, c.action, now)) return null;
    } else if (intent.type === "leave") {
      if (!intent.seats.every((s) => seats.includes(s)) || !intent.seats.some((s) => !t.left[s]))
        return null;
      depart(t, intent.seats);
    } else return null;
  }
  depart(t, leaving);
  // 摸打中全离可直接封局。已由动作或截止推进的公开窗口不再加号。
  if (t.phase.kind === "end" && t.generation === active.generation) t.generation++;
  if (state.log.seed.paced && t.phase.kind === "response") {
    t.deadline = paceResponses(t.phase.window, now, (s) => options(t, s).length > 0);
  }
  checkTable(t);
  return {
    table: t,
    now,
    version: state.version + 1,
    log: { seed: state.log.seed, steps: [...state.log.steps, structuredClone(record)] },
  };
}
function step(state: StandardState, intent: Intent, ctx: Context) {
  const record = { intent, now: ctx.now, leaving: ctx.leaving ?? [] };
  const next = advance(state, record);
  if (!next) return null;
  const event: Event = { seq: next.version, type: "step", record: structuredClone(record) };
  return { state: next, events: [event] };
}
function finish({ table: t }: StandardState) {
  const p = t.phase;
  if (p.kind !== "end") return null;
  const winners = p.theory?.wins.map((w) => w.seat) ?? [];
  return structuredClone({
    ...config(t.input),
    id: `${t.input.gameId}/终局`,
    dealer: t.dealer,
    game: "standard" as const,
    seats,
    finalVersion: t.generation,
    reason: p.reason,
    winners,
    stats: four((s) => ({
      seat: s,
      left: t.left[s],
      won: winners.includes(s),
      forfeited: t.left[s] && !winners.includes(s),
      games: 1,
    })),
    theory: p.theory ?? {
      unit: "weight" as const,
      numerators: four(() => 0),
      denominator: 1 as const,
      transfers: [],
      wins: [],
    },
  });
}
function project(state: StandardState, viewer: Seat | null) {
  const t = state.table,
    p = t.phase;
  if (viewer !== null && !seats.includes(viewer)) throw new Error("席位错误");
  const phase =
    p.kind === "response"
      ? { kind: p.window.kind, seat: p.window.source, face: faceOf(p.window.tile) }
      : p.kind === "turn"
        ? { kind: p.kind, seat: p.seat }
        : { kind: p.kind };
  return structuredClone({
    ...config(t.input),
    version: t.generation,
    dealer: t.dealer,
    wallCount: t.wall.length,
    phase,
    deadline: p.kind === "end" ? null : p.kind === "response" ? p.window.deadline : t.deadline,
    river: t.river.map((r) => ({ seat: r.seat, face: faceOf(r.tile), takenBy: r.takenBy })),
    players: four((s) => ({
      count: t.hands[s].concealed.length,
      melds: t.hands[s].melds.map((m) =>
        m.kind === "concealedKong"
          ? { kind: m.kind }
          : { kind: m.kind, faces: m.tiles.map(faceOf).sort((a, b) => a - b) },
      ),
    })),
    result: finish(state),
    mine:
      viewer === null || t.left[viewer] || p.kind === "end"
        ? null
        : {
            hand: t.hands[viewer],
            drawn: p.kind === "turn" && p.seat === viewer ? p.drawn : null,
            locked: p.kind === "response" ? (p.window.choices[viewer] ?? null) : null,
            actions: options(t, viewer),
          },
  });
}
// 只保存一次发牌结果与服务端已受理记录。恢复逐条重验，不访问时钟、随机源或外部服务。
function restore(snapshot: Snapshot) {
  const { seed, steps } = snapshot.data;
  if (
    snapshot.ruleVersion !== standardVersion ||
    (seed.paced !== undefined && seed.paced !== (seed.input.mode === "free")) ||
    snapshot.stateVersion !== snapshot.eventSeq ||
    snapshot.eventSeq !== steps.length + 1
  )
    throw new Error("快照版本不符");
  let state = initial(seed);
  for (const record of steps) {
    const next = advance(state, record);
    if (!next) throw new Error("快照记录无法重放");
    state = next;
  }
  return state;
}
export const standardEngine: GameEngine<StandardState, StandardSpec> = {
  init(input, ctx) {
    const validated = config(input);
    if (!validTime(ctx.now) || ctx.leaving?.length) throw new Error("开局时钟或席位错误");
    const dealer = seats[randomIndex((n) => ctx.random(n), 4)];
    if (dealer === undefined) throw new Error("庄家越界");
    const seed = {
      paced: validated.mode === "free",
      input: validated,
      started: ctx.now,
      dealer,
      wall: shuffleWall(136, (n) => ctx.random(n)),
    };
    return { state: initial(seed), events: [{ type: "start", seed, seq: 1 }] };
  },
  reduce: (s, command, ctx) => step(s, { type: "action", command }, ctx),
  timeout: (s, timer, ctx) => step(s, { type: "timeout", timer }, ctx),
  leave: (s, seats, ctx) => step(s, { type: "leave", seats }, ctx),
  timer,
  project,
  finish,
  snapshot: (s) => ({
    data: structuredClone(s.log),
    eventSeq: s.version,
    stateVersion: s.version,
    ruleVersion: standardVersion,
  }),
  restore,
};

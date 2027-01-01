import { isDeepStrictEqual } from "node:util";
import {
  type GameCommand,
  type GameContext,
  type GameEngine,
  type GameSnapshot,
  isSeat,
  type Step,
  type Timer,
} from "@odysseia/game-sdk";
import { type Board, checkCards, createBoard, need, type PickIndex, settle } from "./board.js";
import { Match } from "./match.js";
import {
  type FenghuoAction,
  type FenghuoInput,
  type FenghuoResult,
  type FenghuoView,
  fenghuoVersion,
} from "./protocol.js";
import type { Answer } from "./skill-api.js";
import { EndOfGame } from "./table.js";
import { complete, expire, legal, view, type Window } from "./window.js";

type Context = GameContext<number>;
type Command = GameCommand<FenghuoAction, number>;
type Intent =
  | { type: "init"; input: FenghuoInput }
  | { type: "act"; command: Command }
  | { type: "leave"; seats: readonly number[] }
  | { type: "presence"; seat: number; status: "online" | "offline" }
  | { type: "timeout"; timer: Timer };
type Roll = { bound: number; value: number };
type Entry = { at: number; intent: Intent; leaving: readonly number[]; rolls: Roll[] };
type Cursor = { base: Board; decisions: Answer[][]; rolls: Roll[] };
export type FenghuoState = {
  board: Board;
  window: Window | null;
  cursor: Cursor | null;
  history: readonly Entry[];
};
export type FenghuoSnapshot = GameSnapshot<readonly Entry[], typeof fenghuoVersion>;

function randomSource(ctx: Context, entry: Entry): PickIndex {
  return (bound) => {
    const value = ctx.random(bound);
    if (!isSeat(value, bound)) throw new Error("烽火三国服务端抽值越界");
    entry.rolls.push({ bound, value });
    return value;
  };
}

/** 当前效果尚未收束时，只重放该段已受理的选择与抽值。跨请求不保存生成器或回调。 */
function runUnit(cursor: Cursor, random: PickIndex, at: number) {
  const b = structuredClone(cursor.base);
  const rolls = cursor.rolls.slice();
  let index = 0;
  const flow = new Match(b, (bound) => {
    const r = rolls[index++];
    if (r) {
      if (r.bound !== bound) throw new Error("烽火三国对局抽值范围已变化");
      return r.value;
    }
    const value = random(bound);
    rolls.push({ bound, value });
    return value;
  }).unit();
  try {
    let next = flow.next();
    for (const answers of cursor.decisions) {
      if (next.done) throw new Error("烽火三国选择超出了当前阶段");
      next = flow.next(answers);
    }
    if (index < cursor.rolls.length) throw new Error("烽火三国对局抽值不完整");
    if (!next.done) {
      const window: Window = { ...next.value, opened: at, answers: [] };
      return { board: b, window, cursor: { ...cursor, rolls } };
    }
  } catch (e) {
    if (!(e instanceof EndOfGame) || !b.result) throw e;
  }
  return { board: b, window: null, cursor: null };
}

type Position = Omit<FenghuoState, "history">;
function advance(base: Board, cursor: Cursor | null, at: number, random: PickIndex): Position {
  let state: Position = { board: base, window: null, cursor };
  while (!state.window && !state.board.result) {
    const unit = state.cursor ?? { base: state.board, decisions: [], rolls: [] };
    state = runUnit(unit, random, at);
    state.board.version = base.version;
    for (const p of state.board.players) {
      const current = need(base.players[p.seat]);
      p.offline = current.offline;
      p.left = current.left;
    }
    const result = state.board.result;
    if (result) for (const p of result.players) p.left = need(state.board.players[p.seat]).left;
  }
  checkCards(state.board);
  return state;
}

function timer({ board, window }: FenghuoState): Timer | null {
  return window ? { generation: board.version, deadline: window.opened + window.ms } : null;
}
function validSeats(b: Board, seats: readonly number[]) {
  return (
    Array.isArray(seats) &&
    seats.length <= b.seats &&
    new Set(seats).size === seats.length &&
    Array.from(seats).every((s) => isSeat(s, b.seats) && !b.players[s]?.left)
  );
}
function validCommand(s: FenghuoState, w: Window, c: Command) {
  if (
    c?.gameId !== s.board.gameId ||
    c.expectedVersion !== s.board.version ||
    !isSeat(c.seat, s.board.seats) ||
    typeof c.actionId !== "string" ||
    !c.actionId.trim() ||
    c.actionId.length > 128 ||
    !isDeepStrictEqual(c, {
      gameId: c.gameId,
      seat: c.seat,
      expectedVersion: c.expectedVersion,
      actionId: c.actionId,
      action: c.action,
    })
  )
    return false;
  const p = need(s.board.players[c.seat]);
  return (
    !p.dead &&
    !p.left &&
    !p.offline &&
    legal(w, c.seat, c.action) &&
    !s.history.some(
      ({ intent }) =>
        intent.type === "act" &&
        intent.command.seat === c.seat &&
        intent.command.actionId === c.actionId,
    )
  );
}
function update(
  s: FenghuoState,
  intent: Exclude<Intent, { type: "init" }>,
  entry: Entry,
  random: PickIndex,
): Position | null {
  const current = timer(s);
  if (
    !s.window ||
    !s.cursor ||
    !current ||
    entry.at < need(s.history.at(-1)).at ||
    !validSeats(s.board, entry.leaving) ||
    (intent.type !== "timeout" && entry.at >= current.deadline)
  )
    return null;
  const board = structuredClone(s.board),
    window = structuredClone(s.window);
  let leaving = entry.leaving;
  switch (intent.type) {
    case "act": {
      const c = intent.command;
      if (!validCommand(s, window, c)) return null;
      window.answers.push({
        seat: c.seat,
        action: structuredClone(c.action),
        timedOut: false,
        elapsed: entry.at - window.opened,
      });
      break;
    }
    case "presence": {
      if (!isSeat(intent.seat, board.seats) || !["online", "offline"].includes(intent.status))
        return null;
      const p = need(board.players[intent.seat]);
      if (p.left || p.dead || p.offline === (intent.status === "offline")) return null;
      p.offline = intent.status === "offline";
      break;
    }
    case "leave":
      if (!validSeats(board, intent.seats) || !intent.seats.length) return null;
      leaving = [...new Set([...leaving, ...intent.seats])];
      break;
    case "timeout":
      if (entry.at < current.deadline || !isDeepStrictEqual(current, intent.timer)) return null;
      expire(window);
      break;
    default:
      return null;
  }
  for (const seat of leaving) {
    const p = need(board.players[seat]);
    p.left = true;
    p.offline = true;
  }
  if (board.players.every((p) => p.left || p.dead)) {
    settle(board, null, "存活玩家均已离席，本局中止。");
    board.version++;
    return { board, window: null, cursor: null };
  }
  if (!complete(window)) return { board, window, cursor: s.cursor };
  board.version++;
  const cursor = { ...s.cursor, decisions: [...s.cursor.decisions, window.answers] };
  return advance(board, cursor, entry.at, random);
}

function step(
  s: FenghuoState | null,
  intent: Intent,
  ctx: Context,
): Step<FenghuoState, Entry> | null {
  if (!Number.isSafeInteger(ctx.now) || ctx.now < 0 || ctx.now > Number.MAX_SAFE_INTEGER - 120_000)
    return null;
  const entry: Entry = { at: ctx.now, intent, leaving: ctx.leaving ?? [], rolls: [] };
  const random = randomSource(ctx, entry);
  let position: Position | null;
  if (intent.type === "init") {
    const i = intent.input;
    if (
      s ||
      !i ||
      !Array.isArray(entry.leaving) ||
      entry.leaving.length ||
      typeof i.gameId !== "string" ||
      !i.gameId.trim() ||
      (i.seats !== 5 && i.seats !== 8) ||
      !isDeepStrictEqual(i, { gameId: i.gameId, ruleVersion: fenghuoVersion, seats: i.seats })
    )
      return null;
    position = advance(createBoard(i, random), null, ctx.now, random);
  } else {
    if (!s) return null;
    position = update(s, intent, entry, random);
  }
  if (!position) return null;
  const history = [...(s?.history ?? []), structuredClone(entry)];
  return { state: { ...position, history }, events: [structuredClone(entry)] };
}
function snapshot(s: FenghuoState): FenghuoSnapshot {
  return {
    ruleVersion: fenghuoVersion,
    stateVersion: s.history.length,
    eventSeq: s.history.length,
    data: structuredClone(s.history),
  };
}
function restore(saved: FenghuoSnapshot): FenghuoState {
  if (
    saved?.ruleVersion !== fenghuoVersion ||
    !Array.isArray(saved.data) ||
    !saved.data.length ||
    saved.data.length !== saved.stateVersion ||
    saved.eventSeq !== saved.stateVersion
  )
    throw new Error("烽火三国快照版本或序号无效");
  let state: FenghuoState | null = null;
  for (const e of saved.data) {
    let n = 0;
    const result = step(state, e.intent, {
      now: e.at,
      leaving: e.leaving,
      random(bound) {
        const roll = e.rolls[n++];
        if (!roll || roll.bound !== bound) throw new Error("烽火三国快照抽值不符");
        return roll.value;
      },
    });
    if (!result || !isDeepStrictEqual(result.events[0], e)) throw new Error("烽火三国快照动作无效");
    state = result.state;
  }
  return need(state);
}
type Spec = {
  seat: number;
  action: FenghuoAction;
  input: FenghuoInput;
  view: FenghuoView;
  event: Entry;
  snapshot: FenghuoSnapshot;
  result: FenghuoResult;
};
function presence(s: FenghuoState, seat: number, status: "online" | "offline", ctx: Context) {
  return step(s, { type: "presence", seat, status }, ctx);
}
export const fenghuoEngine = {
  init(input, ctx) {
    const result = step(null, { type: "init", input }, ctx);
    if (!result) throw new Error("烽火三国开局配置无效");
    return result;
  },
  reduce: (s, command, ctx) => step(s, { type: "act", command }, ctx),
  timeout: (s, token, ctx) => step(s, { type: "timeout", timer: token }, ctx),
  leave: (s, seats, ctx) => step(s, { type: "leave", seats }, ctx),
  timer,
  presence,
  snapshot,
  restore,
  project: (s, seat) => view(s.board, s.window, seat),
  finish: (s) => structuredClone(s.board.result),
} satisfies GameEngine<FenghuoState, Spec> & { presence: typeof presence };

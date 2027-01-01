import { isDeepStrictEqual } from "node:util";
import type {
  GameCommand,
  GameContext,
  GameEngine,
  GameSnapshot,
  Step,
  Timer,
} from "@odysseia/game-sdk";
import {
  type Board,
  boardEnd,
  type Color,
  inCheck,
  initialBoard,
  label,
  legal,
  other,
  type Piece,
  play,
  square,
} from "./board.js";
import { classify, type Decision, decide, type Ply, positionKey } from "./rulings.js";
import {
  blocked,
  color,
  completedRounds,
  deadline,
  latest,
  requestOptions,
  validSeat,
  validTime,
} from "./turn.js";

export type Seat = 0 | 1;
type Clocks = Record<Color, number>;
export type Input = { gameId: string; ruleVersion: "X1"; clock: "standard" | "relaxed" };
export type Action =
  | { type: "move"; from: string; to: string }
  | { type: "resign" | "offerDraw" | "requestUndo" }
  | { type: "reply"; requestId: number; accept: boolean };
type Command = GameCommand<Action, Seat>;

type Request = { kind: "draw" | "undo"; by: Color; id: number; expires: number; target: number };
type Outcome = {
  winner: Color | null;
  reason:
    | "checkmate"
    | "stalemate"
    | "insufficient"
    | "resign"
    | "timeout"
    | "agreement"
    | "perpetual"
    | "unchanged"
    | "limit"
    | "void";
};
type RecordMove = Ply & {
  seq: number;
  piece: Piece;
  taken: Piece | null;
  before: Clocks;
  after: Clocks;
  spent: number;
  increment: number;
  ruling: Decision | null;
};

type Operation =
  | { type: "command"; command: Command }
  | { type: "timer"; timer: Timer }
  | { type: "leave" }
  | { type: "void"; proof: Fault };
type Fault = { unrecoverable: true; noCommittedResult: true };
export type Event =
  | { type: "start"; at: number; input: Input; red: Seat; seq: 1 }
  | {
      type: "advance";
      at: number;
      operation: Operation;
      leaving: readonly Seat[];
      seq: number;
      undone: number | null;
      outcome: Outcome | null;
      ruling: Decision | null;
    };
export type State = {
  input: Input;
  red: Seat;
  turn: Color;
  board: Board;
  clocks: Clocks;
  opened: number;
  line: readonly RecordMove[];
  log: readonly Event[];
  version: number;
  undoUsed: Record<Color, boolean>;
  drawAt: Record<Color, number>;
  pending: Request | null;
  outcome: Outcome | null;
};
type Snapshot = GameSnapshot<{ log: readonly Event[] }, "X1">;
type Transition = Step<State, Event>;
export type XiangqiSpec = {
  seat: Seat;
  action: Action;
  input: Input;
  event: Event;
  view: ReturnType<typeof project>;
  result: NonNullable<ReturnType<typeof finish>>;
  snapshot: Snapshot;
};

// X1 内测试桌档位。待答时间和自动提请仍需试玩复核。
const presets = {
  standard: { initial: 600000, increment: 5000 },
  relaxed: { initial: 1200000, increment: 10000 },
};
const replyMs = 10000;
function validId(id: string) {
  return typeof id === "string" && id.trim().length > 0;
}
function seatOf(s: State, side: Color): Seat {
  return side === "red" ? s.red : s.red === 0 ? 1 : 0;
}
function start(input: Input, at: number, draw: () => number): Transition {
  if (
    !input ||
    !validId(input.gameId) ||
    input.ruleVersion !== "X1" ||
    (input.clock !== "standard" && input.clock !== "relaxed") ||
    !validTime(at)
  )
    throw new Error("象棋开局参数无效");
  const red = draw();
  if (!validSeat(red)) throw new Error("分色结果无效");
  const settings: Input = { gameId: input.gameId, ruleVersion: "X1", clock: input.clock };
  const initial = presets[input.clock].initial;
  const event: Event = { type: "start", at, input: settings, red, seq: 1 };
  return {
    state: {
      input: settings,
      red,
      turn: "red",
      board: initialBoard(),
      clocks: { red: initial, black: initial },
      opened: at,
      line: [],
      log: [event],
      version: 1,
      undoUsed: { red: false, black: false },
      drawAt: { red: -1, black: -1 },
      pending: null,
      outcome: null,
    },
    events: [event],
  };
}

function timer(s: State): Timer | null {
  if (blocked(s)) return null;
  const end = deadline(s);
  const request = s.pending && s.pending.expires < end ? s.pending : null;
  return {
    generation: s.version,
    deadline: request?.expires ?? end,
    windowId: JSON.stringify([s.input.gameId, request ? "request" : "clock", s.version]),
  };
}
function remaining(s: State, now: number): Clocks {
  return { ...s.clocks, [s.turn]: Math.max(0, deadline(s) - now) };
}
function stop(s: State, now: number, reason: Outcome["reason"], winner: Color | null) {
  s.clocks = remaining(s, now);
  s.outcome = { reason, winner };
  s.pending = null;
}

function makeMove(s: State, action: Extract<Action, { type: "move" }>, now: number) {
  const move = { from: square(action.from), to: square(action.to) };
  const side = s.turn,
    turn = other(side);
  const next = play(s.board, side, move);
  const piece = s.board[move.from];
  if (!next || !piece) return false;
  const clocks = remaining(s, now);
  const increment = presets[s.input.clock].increment;
  clocks[side] += increment;
  const taken = s.board[move.to] ?? null;
  const end = boardEnd(next, turn);
  const entry: RecordMove = {
    ...move,
    side,
    piece,
    taken,
    capture: !!taken,
    seq: s.version + 1,
    before: s.clocks,
    after: clocks,
    spent: now - s.opened,
    increment,
    key: positionKey(next, turn),
    threat: classify(s.board, next, side, move, s.line.at(-1)),
    ruling: null,
  };
  const pending = latest(s);
  s.line = [...s.line, entry];
  s.turn = turn;
  s.board = next;
  s.opened = now;
  s.clocks = clocks;
  s.pending = null;
  if (end) stop(s, now, end, end === "insufficient" ? null : side);
  else {
    const rule = decide(s.line, pending?.type === "change" ? pending : null);
    entry.ruling = rule;
    if (rule?.type === "loss")
      stop(s, now, rule.article === "23.5.1" ? "perpetual" : "unchanged", other(rule.side));
    if (rule?.type === "draw") stop(s, now, rule.article === "22" ? "limit" : "unchanged", null);
  }
  return true;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validAction(a: unknown): a is Action {
  if (!isRecord(a) || !Object.hasOwn(a, "type")) return false;
  const keys = Object.keys(a);
  switch (a.type) {
    case "move":
      return (
        keys.length === 3 &&
        keys.includes("from") &&
        keys.includes("to") &&
        typeof a.from === "string" &&
        typeof a.to === "string" &&
        /^[a-i][0-9]$/.test(a.from) &&
        /^[a-i][0-9]$/.test(a.to)
      );
    case "reply":
      return (
        keys.length === 3 &&
        keys.includes("requestId") &&
        keys.includes("accept") &&
        Number.isSafeInteger(a.requestId) &&
        typeof a.accept === "boolean"
      );
    case "resign":
    case "offerDraw":
    case "requestUndo":
      return keys.length === 1;
    default:
      return false;
  }
}

function act(s: State, c: Command, now: number) {
  const who = color(s, c.seat),
    a = c.action;
  const last = s.line.at(-1);
  switch (a.type) {
    case "move":
      return who === s.turn && makeMove(s, a, now);
    case "resign":
      stop(s, now, "resign", other(who));
      return true;
    case "offerDraw":
    case "requestUndo": {
      if (!last || !requestOptions(s, c.seat, now).allowed.includes(a.type)) return false;
      const undo = a.type === "requestUndo";
      if (undo) s.undoUsed = { ...s.undoUsed, [who]: true };
      else s.drawAt = { ...s.drawAt, [who]: completedRounds(s) };
      s.pending = {
        kind: undo ? "undo" : "draw",
        by: who,
        id: s.version + 1,
        expires: now + replyMs,
        target: last.seq,
      };
      return true;
    }
    case "reply": {
      const request = s.pending;
      if (!last || !request || requestOptions(s, c.seat, now).replyId !== a.requestId) return false;
      s.pending = null;
      if (!a.accept) return true;
      if (request.kind === "draw") {
        stop(s, now, "agreement", null);
        return true;
      }
      const board = s.board.slice();
      board[last.from] = last.piece;
      board[last.to] = last.taken;
      s.board = board;
      s.line = s.line.slice(0, -1);
      s.clocks = last.before;
      s.opened = now;
      s.turn = last.side;
      return true;
    }
    default:
      return false;
  }
}

function advance(
  prev: State,
  op: Operation,
  at: number,
  leaving: readonly Seat[],
): Transition | null {
  const last = prev.log.at(-1);
  if (
    prev.outcome ||
    !last ||
    !validTime(at) ||
    at < last.at ||
    !Array.isArray(leaving) ||
    leaving.length > 2 ||
    !leaving.every(validSeat) ||
    new Set(leaving).size !== leaving.length
  )
    return null;
  const s = { ...prev };
  if (op.type === "void") {
    if (op.proof?.noCommittedResult !== true || op.proof.unrecoverable !== true || leaving.length)
      return null;
    stop(s, at, "void", null);
  } else {
    const wake = timer(prev);
    if (!wake) return null;
    if (
      op.type === "timer" &&
      (!op.timer ||
        op.timer.generation !== wake.generation ||
        op.timer.deadline !== wake.deadline ||
        op.timer.windowId !== wake.windowId ||
        at < wake.deadline)
    )
      return null;
    if (op.type === "command") {
      const c = op.command;
      if (
        !c ||
        !validAction(c.action) ||
        Object.keys(c).length !== 5 ||
        c.gameId !== s.input.gameId ||
        !validSeat(c.seat) ||
        !validId(c.actionId) ||
        c.expectedVersion !== s.version ||
        s.log.some(
          (e) =>
            e.type === "advance" &&
            e.operation.type === "command" &&
            e.operation.command.seat === c.seat &&
            e.operation.command.actionId === c.actionId,
        )
      )
        return null;
    } else if (op.type !== "timer" && (op.type !== "leave" || !leaving.length)) return null;
    if (at >= deadline(s)) {
      stop(s, deadline(s), "timeout", other(s.turn));
    } else {
      if (s.pending && at >= s.pending.expires) s.pending = null;
      if (op.type === "command" && !act(s, op.command, at)) return null;
      // 同刻离席必须由权威写者按受理顺序传入，不按红黑或席号排序。
      const first = leaving[0];
      if (first !== undefined && !blocked(s)) stop(s, at, "resign", other(color(s, first)));
    }
  }
  s.version++;
  const event: Event = {
    type: "advance",
    at,
    seq: s.version,
    operation: structuredClone(op),
    leaving: [...leaving],
    undone: s.line.length < prev.line.length ? (prev.line.at(-1)?.seq ?? null) : null,
    outcome: s.outcome,
    ruling: latest(s),
  };
  s.log = [...s.log, event];
  return { state: s, events: [event] };
}

// 仅供服务端核实故障证据后调用，不接受玩家提交的作废动作。
export function voidAfterFault(state: State, at: number, proof: Fault) {
  return advance(state, { type: "void", proof }, at, []);
}

function finish(s: State) {
  if (!s.outcome) return null;
  const { winner, reason } = s.outcome;
  const seat = winner === null ? null : seatOf(s, winner);
  const base = {
    gameId: s.input.gameId,
    ruleVersion: s.input.ruleVersion,
    seq: s.version,
    red: s.red,
    winner: seat,
    reason,
    plies: s.line.length,
    clocks: { ...s.clocks },
    ruling: structuredClone(latest(s)),
  };
  if (reason === "void") return { ...base, kind: "void" as const };
  return {
    ...base,
    kind: "weight" as const,
    denominator: "1",
    netNumerators: seat === null ? ["0", "0"] : seat === 0 ? ["1", "-1"] : ["-1", "1"],
  };
}

export function legalMoves(s: State, seat: Seat) {
  if (blocked(s) || !validSeat(seat) || color(s, seat) !== s.turn) return [];
  return Array.from(legal(s.board, s.turn), (m) => ({ from: label(m.from), to: label(m.to) }));
}

function project(s: State, seat: Seat | null) {
  if (seat !== null && !validSeat(seat)) throw new Error("席位无效");
  return structuredClone({
    gameId: s.input.gameId,
    ruleVersion: s.input.ruleVersion,
    red: s.red,
    board: s.board,
    turn: s.turn,
    check: inCheck(s.board, s.turn),
    clocks: s.clocks,
    opened: s.opened,
    deadline: blocked(s) ? null : deadline(s),
    ruling: latest(s),
    result: s.outcome
      ? {
          reason: s.outcome.reason,
          winner: s.outcome.winner === null ? null : seatOf(s, s.outcome.winner),
        }
      : null,
    line: s.line.map((p) => ({
      from: label(p.from),
      to: label(p.to),
      piece: p.piece,
      taken: p.taken,
      spent: p.spent,
      increment: p.increment,
      clocks: p.after,
      ruling: p.ruling,
    })),
    ...(seat === null
      ? {}
      : {
          seat,
          legal: legalMoves(s, seat),
          pending: s.pending,
          undoUsed: s.undoUsed[color(s, seat)],
        }),
  });
}

// 已授权终局复盘按有效手数定位，撤销分支仅留服务端审计。
export function replay(s: State, ply: number) {
  if (
    !s.outcome ||
    s.outcome.reason === "void" ||
    !Number.isInteger(ply) ||
    ply < 0 ||
    ply > s.line.length
  )
    throw new Error("无法复盘该手");
  const board = initialBoard().slice();
  for (const entry of s.line.slice(0, ply)) {
    board[entry.from] = null;
    board[entry.to] = entry.piece;
  }
  const last = s.line[ply - 1];
  const initial = presets[s.input.clock].initial;
  return structuredClone({
    board,
    turn: last ? other(last.side) : "red",
    clocks: last?.after ?? { red: initial, black: initial },
    ruling: last?.ruling ?? null,
  });
}

export function replayEvent(s: State, event: Event): State {
  if (event.type !== "advance") throw new Error("事件类型不符");
  const step = advance(s, event.operation, event.at, event.leaving);
  if (!step || !isDeepStrictEqual(step.events[0], event)) throw new Error("棋谱事件不符");
  return step.state;
}
function restore(snapshot: Snapshot): State {
  const log = snapshot.data.log,
    head = log[0];
  if (
    snapshot.ruleVersion !== "X1" ||
    snapshot.stateVersion !== log.length ||
    snapshot.eventSeq !== log.length ||
    head?.type !== "start"
  )
    throw new Error("快照版本不符");
  let state = start(head.input, head.at, () => head.red).state;
  if (!isDeepStrictEqual(state.log[0], head)) throw new Error("开局事件不符");
  for (const event of log.slice(1)) state = replayEvent(state, event);
  return state;
}

export const xiangqi: GameEngine<State, XiangqiSpec> = {
  init(input, ctx) {
    return start(input, ctx.now, () => ctx.random(2));
  },
  reduce(s, command, ctx) {
    return advance(s, { type: "command", command }, ctx.now, ctx.leaving ?? []);
  },
  timeout(s, timer, ctx) {
    return advance(s, { type: "timer", timer }, ctx.now, ctx.leaving ?? []);
  },
  leave(s, seats, ctx) {
    return advance(s, { type: "leave" }, ctx.now, seats);
  },
  timer,
  project,
  finish,
  restore,
  snapshot(s) {
    return {
      ruleVersion: "X1",
      stateVersion: s.version,
      eventSeq: s.log.length,
      data: structuredClone({ log: s.log }),
    };
  },
};

// 房间单写者提供认证席位和逻辑时间。客户端只能提交原始 act，
// 不能从当前状态补齐旧版本，也不能自行指定席位或离席批次。
export function reduceXiangqiAct(
  state: State,
  room: { mode: string; game: string; roomId: string; seat: number | null },
  request: unknown,
  ctx: GameContext<Seat>,
): Transition | null {
  if (
    room.mode !== "free" ||
    room.game !== "x1" ||
    !validId(room.roomId) ||
    !validSeat(room.seat) ||
    !isRecord(request) ||
    Object.keys(request).length !== 6 ||
    !["type", "roomId", "gameId", "expectedVersion", "actionId", "action"].every((key) =>
      Object.hasOwn(request, key),
    ) ||
    request.type !== "act" ||
    request.roomId !== room.roomId ||
    typeof request.gameId !== "string" ||
    typeof request.expectedVersion !== "number" ||
    typeof request.actionId !== "string" ||
    !validAction(request.action)
  )
    return null;
  const { gameId, expectedVersion, actionId, action } = request;
  return xiangqi.reduce(state, { gameId, expectedVersion, actionId, action, seat: room.seat }, ctx);
}

// 杀法只标注已裁定的将死。移去末着棋子后仍被将军时，不抢报单一杀法。
function namedMate(p: XiangqiSpec["view"]) {
  const last = p.line.at(-1);
  if (!last || p.result?.reason !== "checkmate" || !p.check) return;
  const side = other(p.turn);
  const moved = square(last.to);
  const king = p.board.findIndex((man) => man?.kind === "K" && man.color === p.turn);
  const step = side === "red" ? 9 : -9;
  if (
    p.result.winner !== (side === "red" ? p.red : 1 - p.red) ||
    last.piece.color !== side ||
    last.piece.id !== p.board[moved]?.id ||
    king < 0
  )
    return;
  const withoutLast = p.board.slice();
  withoutLast[moved] = null;
  if (inCheck(withoutLast, p.turn)) return;
  const points = { from: last.from, to: last.to, king: label(king), ply: p.line.length };

  if (last.piece.kind === "H") {
    const inward = 4 - (king % 9);
    const exit = king - step;
    if (Math.floor(king / 9) !== (side === "red" ? 9 : 0) || p.board[exit]) return;

    // 封路子必须不可替代。另有棋子独立封路时保留普通将死。
    const opensExitWithout = (index: number, to = exit) => {
      const board = p.board.slice();
      board[index] = null;
      return play(board, p.turn, { from: king, to }) !== null;
    };

    if (inward === 0) {
      // 卧槽马在宫心旁两格，挂角马在九宫前角。两者都须侧士占门、对翼车独封宫心。
      const offset = moved - exit;
      const stable = Math.abs(offset) === 2;
      const wing = stable ? offset / 2 : offset + step;
      if (Math.abs(wing) !== 1 || p.board[exit + wing]) return;
      const advisor = p.board[king + wing];
      if (advisor?.kind !== "A" || advisor.color !== p.turn) return;
      const direction = -wing;
      let rook = exit + direction;
      while (!p.board[rook] && Math.abs(rook - exit) < 4) rook += direction;
      const helper = p.board[rook];
      if (helper?.kind !== "R" || helper.color !== side || !opensExitWithout(rook)) return;
      const support = { rook: label(rook), exit: label(exit) };
      const gate = king + direction;
      if (stable) {
        const second = p.board[gate];
        if (second?.kind !== "A" || second.color !== p.turn) return;
        return { ...points, kind: "x.stable" as const, ...support };
      }

      // 挂角马的另一侧须是空门。只收对方底线将帅隔空控制该门、去掉照面就能走出的图形。
      const general = gate - 9 * step;
      const leader = p.board[general];
      if (leader?.kind !== "K" || leader.color !== side) return;
      for (let i = gate; i !== general; i -= step) if (p.board[i]) return;
      if (!opensExitWithout(general, gate)) return;
      return {
        ...points,
        kind: "x.corner" as const,
        ...support,
        general: label(general),
        gate: label(gate),
      };
    }

    // 双马饮泉仅收宫角图及其镜像。一马跳将，一马封住纵向出口，将帅牵制中路。
    const guard = king - 2 * step + 2 * inward;
    const helper = p.board[guard];
    if (
      Math.abs(inward) !== 1 ||
      moved !== king - 2 * step - inward ||
      p.board[moved + step] ||
      helper?.kind !== "H" ||
      helper.color !== side
    )
      return;

    const general = p.board.findIndex((man) => man?.kind === "K" && man.color === side);
    if (general < 0 || general % 9 !== 4) return;
    for (let i = king + inward; i !== general; i -= step) if (p.board[i]) return;

    if (!opensExitWithout(guard)) return;
    return { ...points, kind: "x.horses" as const, guard: label(guard), exit: label(exit) };
  }

  if (last.piece.kind !== "C") return;
  if (Math.floor(moved / 9) === Math.floor(king / 9)) {
    // 闷宫杀只收底线居中、末着沉底炮借对方侧士、另士和车堵住其余两门的棋形。
    if (
      king !== square(side === "red" ? "e9" : "e0") ||
      last.from[0] !== last.to[0] ||
      Math.abs(moved - king) < 2
    )
      return;
    const direction = Math.sign(moved - king);
    const screen = king + direction;
    const center = king - step;
    const blocker = king - direction;
    const defender = (at: number, kind: "A" | "R") =>
      p.board[at]?.color === p.turn && p.board[at]?.kind === kind;
    if (!defender(screen, "A") || !defender(center, "A") || !defender(blocker, "R")) return;
    for (let i = screen + direction; i !== moved; i += direction) if (p.board[i]) return;

    // 移去宫心士后，将帅须能走出，作架的士也须能撤离，排除其他攻子已独立封路。
    const open = p.board.slice();
    open[center] = null;
    if (
      !play(open, p.turn, { from: king, to: center }) ||
      !play(open, p.turn, { from: screen, to: center })
    )
      return;
    return {
      ...points,
      kind: "x.smother" as const,
      screen: label(screen),
      center: label(center),
      blocker: label(blocker),
    };
  }

  // 末着炮纵向入线，先核同色唯一炮架，再区分重炮和马后炮。
  if (moved % 9 !== king % 9 || (king - moved) * step <= 0) return;
  let screen: number | undefined;
  for (let i = moved + step; i !== king; i += step) {
    const man = p.board[i];
    if (!man) continue;
    if (screen !== undefined || man.color !== side) return;
    screen = i;
  }
  if (screen === undefined) return;
  const support = p.board[screen];
  if (support?.kind === "C")
    return { ...points, kind: "x.double_cannon" as const, screen: label(screen) };

  // 只收将帅在底线正中、马在正前两格的马后炮。唯一炮架保证马腿畅通。
  if (
    support?.kind !== "H" ||
    king !== square(side === "red" ? "e9" : "e0") ||
    screen !== king - 2 * step
  )
    return;
  // 移去马后两侧空门都须真能走通，排除守子堵门或另有棋子封路的复合杀法。
  const withoutHorse = p.board.slice();
  withoutHorse[screen] = null;
  const gates = [king - 1, king + 1];
  if (!gates.every((to) => !p.board[to] && play(withoutHorse, p.turn, { from: king, to }))) return;
  return {
    ...points,
    kind: "x.horse_screen" as const,
    screen: label(screen),
    gates: gates.map(label),
  };
}

function publicView(p: XiangqiSpec["view"], now: number) {
  const remaining = p.deadline === null ? null : Math.max(0, p.deadline - now);
  const clocks = { ...p.clocks };
  const mate = namedMate(p);
  if (remaining !== null) clocks[p.turn] = remaining;
  return {
    gameId: p.gameId,
    red: p.red,
    turn: p.turn,
    check: p.check,
    clocks,
    seconds: remaining === null ? null : Math.ceil(remaining / 1000),
    busy: remaining === 0,
    board: p.board.map((piece) => piece && { kind: piece.kind, color: piece.color }),
    line: p.line.map(({ from, to }) => ({ from, to })),
    ruling:
      p.ruling?.type === "review" || p.ruling?.type === "change" ? { type: p.ruling.type } : null,
    result: p.result && { winner: p.result.winner, reason: p.result.reason, ...(mate && { mate }) },
  };
}

export type XiangqiFrame = {
  game: "x1";
  epoch: number;
  allowed?: ReturnType<typeof requestOptions>["allowed"];
  view: ReturnType<typeof publicView> & {
    seat?: Seat;
    viewerSeat?: Seat;
    now?: number;
    legal?: { from: string; to: string }[];
    pending?: Omit<Request, "target"> | null;
  };
};

// 受众由宿主按已认证订阅传入。玩家的 stateVersion 由房间外层提供，
// 观众不接收内部版本、申请历史或理论结算，换代和退订由宿主丢弃旧帧。
export function projectXiangqiFrame(
  state: State,
  audience: { game: string; gameId: string; epoch: number; seat: number | null },
  now: number,
): XiangqiFrame | null {
  const { game, gameId, epoch, seat } = audience;
  const last = state.log.at(-1);
  if (
    game !== "x1" ||
    gameId !== state.input.gameId ||
    !Number.isSafeInteger(epoch) ||
    epoch < 0 ||
    (seat !== null && !validSeat(seat)) ||
    !validTime(now) ||
    !last ||
    now < last.at
  )
    return null;

  const p = xiangqi.project(state, seat);
  const view = publicView(p, now);
  const frame = { game: "x1" as const, epoch, view };
  if (seat === null) return frame;
  const { allowed } = requestOptions(state, seat, now);
  const self = { seat, viewerSeat: seat };
  if (!view.seconds) return { ...frame, allowed, view: { ...view, ...self } };
  const pending = p.pending;
  return {
    ...frame,
    allowed,
    view: {
      ...view,
      ...self,
      now,
      legal: (p.legal ?? []).map(({ from, to }) => ({ from, to })),
      pending:
        pending && pending.expires > now
          ? {
              kind: pending.kind,
              by: pending.by,
              id: pending.id,
              expires: pending.expires,
            }
          : null,
    },
  };
}

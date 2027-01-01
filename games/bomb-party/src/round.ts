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
import { pick, type Random } from "./deck.js";
import {
  type Board,
  dealRound,
  legal,
  player,
  projectBoard,
  type RoundAction,
  type RoundInput,
  roundVersion,
} from "./round-board.js";
import { eliminate, play, settleBatch } from "./round-play.js";

type Command = GameCommand<RoundAction, number>;
type Context = GameContext<number>;
type Presence = { type: "presence"; seat: number; status: "offline" | "online"; keepGrace?: true };
type Intent =
  | { type: "init"; input: RoundInput }
  | { type: "act"; command: Command; keepGrace?: true }
  | { type: "leave"; seats: readonly number[] }
  | Presence
  | { type: "timeout"; timer: Timer };
type Entry = {
  intent: Intent;
  at: number;
  leaving: readonly number[];
  rolls: { bound: number; value: number }[];
};
export type RoundState = { board: Board; history: readonly Entry[] };
export type RoundSnapshot = GameSnapshot<readonly Entry[], typeof roundVersion>;

function timer({ board: b, history }: RoundState): Timer | null {
  let deadline = Infinity;
  for (const due of b.deadlines) {
    if (due !== null) deadline = Math.min(deadline, due);
  }
  return deadline === Infinity ? null : { generation: history.length, deadline };
}

function present(b: Board, intent: Presence) {
  const { seat, status } = intent;
  if (!isSeat(seat, b.players.length) || (status !== "offline" && status !== "online"))
    return false;
  const p = player(b, seat);
  if (p.out || p.offline === (status === "offline")) return false;
  const pending = status === "online" && p.grace === "waiting";
  if ("keepGrace" in intent && (!pending || intent.keepGrace !== true)) return false;
  // 旧日志在接回时已核销宽限，须按原截止重放。新接回逐条标记，允许旧局续写。
  if (pending && !intent.keepGrace) p.grace = "used";
  p.offline = status === "offline";
  if (p.offline && p.grace === "unused") {
    const due = b.deadlines[seat];
    if (due != null) {
      b.deadlines[seat] = due + 60_000;
      p.grace = "used";
    } else {
      // 旁席提前接回仍保留宽限，等 setStage 实际延长本人计时再核销。
      p.grace = "waiting";
    }
  }
  return true;
}

function validSeats(b: Board, seats: readonly number[]) {
  return (
    Array.isArray(seats) &&
    new Set(seats).size === seats.length &&
    Array.from(seats).every((i) => isSeat(i, b.players.length) && !player(b, i).out)
  );
}

function interruptedGive(b: Board, action: RoundAction, leaving: Context["leaving"]) {
  if (
    action?.type !== "request-target" ||
    !isSeat(action.target, b.players.length) ||
    !Array.isArray(leaving) ||
    !leaving.includes(b.owner) ||
    leaving.includes(action.target)
  )
    return null;
  const target = player(b, action.target);
  return target.grace === "waiting" ? target : null;
}

function apply(
  s: RoundState,
  intent: Exclude<Intent, { type: "init" }>,
  event: Entry,
  random: Random,
) {
  const b = structuredClone(s.board);
  const current = timer(s);
  if (!current || event.at < b.now || !validSeats(b, event.leaving)) return null;
  if (intent.type !== "timeout" && event.at >= current.deadline) return null;
  b.now = event.at;
  let visible = true;
  switch (intent.type) {
    case "act": {
      const cmd = intent.command;
      if (
        cmd?.gameId !== b.gameId ||
        cmd.expectedVersion !== b.version ||
        typeof cmd.actionId !== "string" ||
        !cmd.actionId.trim() ||
        !isSeat(cmd.seat, b.players.length) ||
        s.history.some(
          ({ intent: i }) =>
            i.type === "act" && i.command.seat === cmd.seat && i.command.actionId === cmd.actionId,
        )
      )
        return null;
      const action = legal(b, cmd.seat).find((a) => isDeepStrictEqual(a, cmd.action));
      if (
        !action ||
        !isDeepStrictEqual(cmd, {
          gameId: b.gameId,
          seat: cmd.seat,
          actionId: cmd.actionId,
          expectedVersion: b.version,
          action,
        })
      )
        return null;
      const waiting = interruptedGive(b, action, event.leaving);
      if ("keepGrace" in intent && (!waiting || intent.keepGrace !== true)) return null;
      play(b, cmd.seat, action, random);
      // 索要者同批退出，给牌窗没有交给目标。先还原宽限，再由离席后的实际行动窗核销。
      // 旧日志没有标记，保留当时已生效的截止。
      if (waiting && intent.keepGrace) waiting.grace = "waiting";
      break;
    }
    case "presence":
      if (!present(b, intent)) return null;
      visible = false;
      break;
    case "leave":
      if (!validSeats(b, intent.seats) || !intent.seats.length) return null;
      for (const seat of intent.seats) eliminate(b, seat, "exit", random);
      break;
    case "timeout": {
      if (event.at < current.deadline || !isDeepStrictEqual(current, intent.timer)) return null;
      const expired = b.stage.type === "give" ? b.stage.target : b.owner;
      eliminate(b, expired, "timeout", random);
      break;
    }
    default:
      return null;
  }
  for (const seat of event.leaving) eliminate(b, seat, "exit", random);
  settleBatch(b);
  if (visible || event.leaving.length) b.version++;
  return b;
}

// 服务端只持久化已接受的操作与抽值。重连从发牌起逐步校验，绝不重抽或相信客户端缓存。
function step(s: RoundState | null, intent: Intent, ctx: Context): Step<RoundState, Entry> | null {
  if (!Number.isSafeInteger(ctx.now) || ctx.now < 0 || ctx.now > Number.MAX_SAFE_INTEGER - 120_000)
    return null;
  const event: Entry = { intent, at: ctx.now, leaving: ctx.leaving ?? [], rolls: [] };
  const random = (bound: number) => {
    const value = pick(bound, (n) => ctx.random(n));
    event.rolls.push({ bound, value });
    return value;
  };
  let board: Board | null;
  if (intent.type === "init") {
    if (s || !Array.isArray(event.leaving) || event.leaving.length) return null;
    const input = intent.input;
    if (
      !input ||
      !isDeepStrictEqual(input, {
        gameId: input.gameId,
        ruleVersion: roundVersion,
        seats: input.seats,
      })
    )
      return null;
    board = dealRound(input, ctx.now, random);
  } else {
    if (!s) return null;
    board = apply(s, intent, event, random);
  }
  if (!board) return null;
  const history = [...(s?.history ?? []), structuredClone(event)];
  return { state: { board, history }, events: [structuredClone(event)] };
}

function snapshot(s: RoundState): RoundSnapshot {
  return {
    ruleVersion: roundVersion,
    stateVersion: s.history.length,
    eventSeq: s.history.length,
    data: structuredClone(s.history),
  };
}

function restore(saved: RoundSnapshot): RoundState {
  if (
    saved?.ruleVersion !== roundVersion ||
    !Array.isArray(saved.data) ||
    !saved.data.length ||
    saved.eventSeq !== saved.data.length ||
    saved.stateVersion !== saved.eventSeq
  )
    throw new Error("工坊快照版本或序号无效");
  let s: RoundState | null = null;
  for (const e of saved.data) {
    let index = 0;
    const result = step(s, e.intent, {
      now: e.at,
      leaving: e.leaving,
      random(bound) {
        const draw = e.rolls[index++];
        if (!draw || draw.bound !== bound) throw new Error("工坊快照抽值不符");
        return draw.value;
      },
    });
    if (!result || !isDeepStrictEqual(result.events[0], e)) throw new Error("工坊快照动作不符");
    s = result.state;
  }
  if (!s) throw new Error("缺少开局");
  return s;
}

function finish({ board: b }: RoundState) {
  if (b.stage.type !== "end") return null;
  const last = b.players.findIndex((p) => !p.out);
  return { gameId: b.gameId, ruleVersion: roundVersion, winner: last < 0 ? null : last };
}

type Spec = {
  seat: number;
  input: RoundInput;
  action: RoundAction;
  event: Entry;
  view: ReturnType<typeof projectBoard>;
  snapshot: RoundSnapshot;
  result: ReturnType<typeof finish>;
};

function presence(s: RoundState, seat: number, status: "offline" | "online", ctx: Context) {
  if (!isSeat(seat, s.board.players.length)) return null;
  const intent: Presence = { type: "presence", seat, status };
  if (status === "online" && player(s.board, seat).grace === "waiting") intent.keepGrace = true;
  return step(s, intent, ctx);
}
export const fuseRound = {
  init(input, ctx) {
    const result = step(null, { type: "init", input }, ctx);
    if (!result) throw new Error("工坊开局输入无效");
    return result;
  },
  reduce(s, command, ctx) {
    const intent: Intent = { type: "act", command };
    if (interruptedGive(s.board, command?.action, ctx.leaving)) intent.keepGrace = true;
    return step(s, intent, ctx);
  },
  leave: (s, seats, ctx) => step(s, { type: "leave", seats }, ctx),
  timeout: (s, timer, ctx) => step(s, { type: "timeout", timer }, ctx),
  presence,
  timer,
  project: ({ board }, seat) => projectBoard(board, seat),
  snapshot,
  restore,
  finish,
} satisfies GameEngine<RoundState, Spec> & { presence: typeof presence };

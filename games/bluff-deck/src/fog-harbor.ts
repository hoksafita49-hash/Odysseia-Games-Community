import type { RoomCommand } from "@odysseia/core/room";
import {
  type Action as CardAction,
  type GameCommand,
  type GameContext,
  type GameEngine,
  type GameSnapshot,
  type Seat,
  type Step,
  seats,
  type Timer,
} from "@odysseia/game-sdk";

export const FOG_VERSION_2 = "fog-harbor-draft-2";
const turnMs = 30_000;
const cutMs = 15_000;
const graceMs = 60_000;
const targets = ["sun", "moon", "star"] as const;
const fuses = [1, 2, 3] as const;
const handSize = 5;

export type FogTarget = (typeof targets)[number];
export type FogRank = FogTarget | "wild";
export type Fuse = (typeof fuses)[number];
export type FogAction = CardAction | { type: "cut"; fuse: Fuse };
export type FogCommand = GameCommand<FogAction, Seat>;

export interface FogInput {
  gameId: string;
  ruleVersion: typeof FOG_VERSION_2;
}

type Phase = "play" | "cut" | "finished";

interface Reveal {
  round: number;
  target: FogTarget;
  seat: Seat;
  challenger: Seat;
  cards: FogRank[];
  penalized: Seat;
  eliminated: boolean | null;
}

export interface FogView {
  phase: Phase;
  round: number;
  target: FogTarget;
  actor: Seat | null;
  players: { seat: Seat; active: boolean; count: number; remainingFuses: number }[];
  last: { seat: Seat; count: number } | null;
  reveal: Reveal | null;
  hand: { id: string; rank: FogRank }[];
  legal: FogAction["type"][];
  /** 存活本人可见剩余颜色编号，能否剪线只看 legal。 */
  fuses: Fuse[];
}

export type FogResult = { reason: "last"; winner: Seat } | { reason: "all-left"; winner: null };

// 浏览器按剩余按钮从 1 编号，宿主负责将 slot 映射到本人的实际引线。
export type FogBrowserAction = CardAction | { type: "cut"; slot: Fuse };
export type FogAct = Extract<RoomCommand<FogBrowserAction>, { type: "act" }>;
export interface FogFrame {
  roomId: string;
  gameId: string;
  ruleVersion: typeof FOG_VERSION_2;
  stateVersion: number;
  self: Seat | null;
  game: Omit<FogView, "fuses"> & { ownFuses?: Fuse[] };
  result: FogResult | null;
  clock: { now: number; deadline: number } | null;
}

interface Player {
  trigger: Fuse;
  remaining: Fuse[];
  hand: number[];
  forfeited?: true;
  grace?: "pending" | "used";
}

type Operation =
  | { command: FogCommand; leaving?: Seat[] }
  | { kind: "leave" | "timeout"; seats: Seat[] }
  | { kind: "disconnect"; seat: Seat };

interface Journal {
  input: FogInput;
  start: number;
  draws: number[];
  steps: (Operation & { now: number; draws: number[] })[];
}

/** 私有状态和可重放快照仅限服务端，客户端只接收 project、finish。 */
export interface FogState {
  gameId: string;
  /** 持久版本逐笔递增。旁席的待用宽限不改变当前动作版。 */
  version: number;
  actionVersion: number;
  now: number;
  phase: Phase;
  round: number;
  target: FogTarget;
  deck: FogRank[];
  players: Record<Seat, Player>;
  deadline: number | null;
  actor: Seat | null;
  last: { seat: Seat; indices: number[] } | null;
  reveal: Reveal | null;
  journal: Journal;
}

export type FogSnapshot = GameSnapshot<Journal, FogInput["ruleVersion"]>;

export interface FogEvent {
  type: "init" | FogAction["type"] | "leave" | "timeout" | "disconnect";
  version: number;
  now: number;
  round: number;
  phase: Phase;
  actor: Seat | null;
}

export interface FogSpec {
  seat: Seat;
  action: FogAction;
  event: FogEvent;
  input: FogInput;
  view: FogView;
  snapshot: FogSnapshot;
  result: FogResult;
}

type Draw = (max: number) => number;

function record(ctx: GameContext, draws: number[]): Draw {
  return (max) => {
    const value = ctx.random(max);
    if (!Number.isInteger(value) || value < 0 || value >= max) throw new Error("随机抽取越界");
    draws.push(value);
    return value;
  };
}

function player(draw: Draw): Player {
  const trigger = fuses[draw(fuses.length)];
  if (trigger === undefined) throw new Error("引线编号无效");
  return { trigger, remaining: [...fuses], hand: [] };
}

function active(p: Player) {
  return !p.forfeited && p.remaining.includes(p.trigger);
}

function alive(s: FogState) {
  return seats.filter((seat) => active(s.players[seat]));
}

// 空手只影响本轮行动资格，不能免除上一手责任，也不影响剪线、重发和独胜判定。
function holders(s: FogState) {
  return alive(s).filter((seat) => s.players[seat].hand.length > 0);
}

// 席号按顺时针递增。从当前席向小号找，跨 0 时回到最大号。
function nextSeat(from: Seat, eligible: Seat[]) {
  const next = eligible.findLast((other) => other < from) ?? eligible.at(-1);
  if (next === undefined) throw new Error("雾港验印缺少下家");
  return next;
}

function deal(s: FogState, first: Seat, draw: Draw) {
  const target = targets[draw(targets.length)];
  if (!target) throw new Error("主题无效");
  s.target = target;
  s.round++;
  s.phase = "play";
  s.actor = first;
  s.last = null;
  // 主题独立抽取，重新洗足二十张。未发给存活席的牌仍在服务端。
  const pool: FogRank[] = [
    ...targets.flatMap((rank) => Array<FogRank>(6).fill(rank)),
    "wild",
    "wild",
  ];
  s.deck = [];
  while (pool.length > 1) s.deck.push(...pool.splice(draw(pool.length), 1));
  s.deck.push(...pool);
  let offset = 0;
  for (const seat of seats) {
    const p = s.players[seat];
    p.hand = active(p) ? Array.from({ length: handSize }, () => offset++) : [];
  }
}

function step(state: FogState, type: FogEvent["type"]): Step<FogState, FogEvent> {
  const { version, now, round, phase, actor } = state;
  return { state, events: [{ type, version, now, round, phase, actor }] };
}

function validTime(value: number) {
  return Number.isSafeInteger(value) && value >= 0;
}

function validId(value: string) {
  return typeof value === "string" && value.trim().length > 0;
}

function init(input: FogInput, ctx: GameContext) {
  if (
    !input ||
    input.ruleVersion !== FOG_VERSION_2 ||
    Object.keys(input).length !== 2 ||
    !Object.hasOwn(input, "ruleVersion") ||
    !Object.hasOwn(input, "gameId") ||
    !validId(input.gameId) ||
    !validTime(ctx.now) ||
    ctx.leaving?.length
  )
    throw new Error("雾港验印开局参数无效");
  const locked = structuredClone(input);
  const draws: number[] = [];
  const draw = record(ctx, draws);
  const first = seats[draw(seats.length)];
  if (first === undefined) throw new Error("雾港验印缺少首家");
  const state: FogState = {
    gameId: locked.gameId,
    version: 1,
    actionVersion: 1,
    now: ctx.now,
    phase: "play",
    round: 0,
    target: targets[0],
    deck: [],
    players: { 0: player(draw), 1: player(draw), 2: player(draw), 3: player(draw) },
    deadline: null,
    actor: first,
    last: null,
    reveal: null,
    journal: { input: locked, start: ctx.now, draws, steps: [] },
  };
  deal(state, first, draw);
  startClock(state);
  return step(state, "init");
}

function legal(s: FogState, seat: Seat | null): FogAction["type"][] {
  if (seat === null || seat !== s.actor) return [];
  if (s.phase === "cut") return ["cut"];
  if (s.phase !== "play") return [];
  if (!s.last) return ["play"];
  if (holders(s).length === 1) return ["challenge"];
  return ["play", "challenge"];
}

function rankAt(s: FogState, i: number) {
  const rank = s.deck[i];
  if (!rank) throw new Error("牌序无效");
  return rank;
}

// 牌号仅取自轮次和本轮发出的位置，不编码牌面或洗牌前的编号。
function cardId(s: FogState, i: number) {
  return `fog-${s.round}-${i}`;
}

function select(s: FogState, seat: Seat, ids: string[]) {
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 3 || new Set(ids).size !== ids.length)
    return null;
  const indices: number[] = [];
  for (const id of ids) {
    const index = s.players[seat].hand.find((i) => cardId(s, i) === id);
    if (index === undefined) return null;
    indices.push(index);
  }
  return indices;
}

function play(s: FogState, seat: Seat, indices: number[]) {
  const p = s.players[seat];
  p.hand = p.hand.filter((i) => !indices.includes(i));
  s.last = { seat, indices };
  s.reveal = null;
  const next = nextSeat(seat, holders(s));
  if (next === seat) throw new Error("缺少持牌下家");
  s.actor = next;
}

function challenge(s: FogState, challenger: Seat) {
  if (!s.last) throw new Error("没有可质疑的上一手");
  const { seat, indices } = s.last;
  const cards = indices.map((i) => rankAt(s, i));
  const penalized = cards.every((rank) => rank === s.target || rank === "wild") ? challenger : seat;
  s.reveal = {
    round: s.round,
    target: s.target,
    seat,
    challenger,
    cards,
    penalized,
    eliminated: null,
  };
  s.last = null;
  s.actor = penalized;
  s.phase = "cut";
}

function cut(s: FogState, seat: Seat, fuse: Fuse) {
  if (!s.reveal || s.reveal.penalized !== seat) throw new Error("缺少受罚席");
  const p = s.players[seat];
  p.remaining = p.remaining.filter((value) => value !== fuse);
  s.reveal.eliminated = !active(p);
  if (!active(p)) p.hand = [];
}

function startClock(s: FogState) {
  if (s.actor === null) {
    s.deadline = null;
    return;
  }
  const p = s.players[s.actor];
  const bonus = p.grace === "pending" ? graceMs : 0;
  if (bonus) p.grace = "used";
  s.deadline = s.now + (s.phase === "cut" ? cutMs : turnMs) + bonus;
  if (!validTime(s.deadline)) throw new Error("雾港验印截止时间无效");
}

function timer(s: FogState): Timer | null {
  return s.deadline === null
    ? null
    : { generation: s.version, deadline: s.deadline, windowId: s.gameId };
}

function validBatch(batch: readonly Seat[]) {
  if (!Array.isArray(batch)) return false;
  return (
    batch.length <= seats.length &&
    new Set(batch).size === batch.length &&
    Array.from(batch).every((seat) => seats.includes(seat))
  );
}

// 先保留已受理的操作，再按房间受理序处理离席。同一刻只判一次终局、至多重发一次。
function settle(s: FogState, batch: readonly Seat[], draw: Draw) {
  for (const seat of batch) {
    const p = s.players[seat];
    if (!active(p)) continue;
    p.forfeited = true;
    p.hand = [];
  }
  const live = alive(s);
  const r = s.phase === "cut" ? s.reveal : null;
  // 只有尚未剪线时才由弃权结清惩罚。同批离席不能覆盖已经剪出的结果。
  if (r?.eliminated === null && !live.includes(r.penalized)) r.eliminated = true;
  if (live.length <= 1) {
    // 待剪时对方离开，已经公开的翻牌保留；胜者无需剪线。
    if (r?.eliminated === null) r.eliminated = false;
    if (s.phase === "play") s.reveal = null;
    s.phase = "finished";
    s.actor = null;
    s.last = null;
    return;
  }
  if (r) {
    if (r.eliminated === null) return;
    const first = live.includes(r.penalized) ? r.penalized : nextSeat(r.penalized, live);
    deal(s, first, draw);
    return;
  }
  if (!batch.length || s.actor === null) return;
  const eligible = holders(s);
  // 退出导致无人能质疑或只能质疑自己时，直接重发，不翻无人质疑的牌。
  if (!eligible.length || (eligible.length === 1 && eligible[0] === s.last?.seat)) {
    s.reveal = null;
    deal(s, nextSeat(s.actor, live), draw);
  } else if (!eligible.includes(s.actor)) {
    s.actor = nextSeat(s.actor, eligible);
  }
}

function commit(s: FogState, op: Operation, now: number, draws: number[]) {
  s.version++;
  if ("command" in op || op.kind !== "disconnect" || op.seat === s.actor) s.actionVersion++;
  s.now = now;
  s.journal.steps.push({ ...op, now, draws });
  return step(s, "command" in op ? op.command.action.type : op.kind);
}

function beforeDeadline(s: FogState, now: number) {
  return validTime(now) && now >= s.now && (s.deadline === null || now < s.deadline);
}

// 首次掉线只给一份宽限。旁席掉线在下一次轮到本人时使用，不改变当前操作人的截止。
export function disconnectFogSeat(state: FogState, seat: Seat, now: number) {
  if (state.deadline === null || !beforeDeadline(state, now) || !seats.includes(seat)) return null;
  const p = state.players[seat];
  if (p.grace || !active(p)) return null;
  const s = structuredClone(state);
  if (seat === state.actor) {
    s.deadline = state.deadline + graceMs;
    if (!validTime(s.deadline)) throw new Error("雾港验印宽限时间无效");
    s.players[seat].grace = "used";
  } else s.players[seat].grace = "pending";
  return commit(s, { kind: "disconnect", seat }, now, []);
}

function forfeit(
  state: FogState,
  batch: readonly Seat[],
  ctx: GameContext,
  kind: "leave" | "timeout",
) {
  if (!validBatch(batch) || !batch.some((seat) => active(state.players[seat]))) return null;
  const s = structuredClone(state);
  const draws: number[] = [];
  settle(s, batch, record(ctx, draws));
  s.now = ctx.now;
  if (s.actor !== state.actor || s.round !== state.round) startClock(s);
  return commit(s, { kind, seats: [...batch] }, ctx.now, draws);
}

function leave(state: FogState, batch: readonly Seat[], ctx: GameContext) {
  if (state.deadline === null || !beforeDeadline(state, ctx.now) || ctx.leaving?.length)
    return null;
  return forfeit(state, batch, ctx, "leave");
}

function timeout(state: FogState, due: Timer, ctx: GameContext) {
  if (
    state.actor === null ||
    state.deadline === null ||
    !validTime(ctx.now) ||
    ctx.now < state.deadline ||
    due?.deadline !== state.deadline ||
    due.generation !== state.version ||
    due.windowId !== state.gameId ||
    !validBatch(ctx.leaving ?? [])
  )
    return null;
  const batch = [state.actor, ...(ctx.leaving ?? []).filter((seat) => seat !== state.actor)];
  return forfeit(state, batch, ctx, "timeout");
}

// 在线按动作版验收。日志沿用 draft-2 的持久版本，回放严格核对原修订号。
function applyCommand(state: FogState, cmd: FogCommand, ctx: GameContext, expectedVersion: number) {
  if (
    !cmd ||
    !beforeDeadline(state, ctx.now) ||
    !validBatch(ctx.leaving ?? []) ||
    cmd.gameId !== state.gameId ||
    cmd.expectedVersion !== expectedVersion ||
    state.actor === null ||
    cmd.seat !== state.actor ||
    !validId(cmd.actionId) ||
    state.journal.steps.some(
      (op) =>
        "command" in op && op.command.seat === cmd.seat && op.command.actionId === cmd.actionId,
    )
  )
    return null;
  const { action, seat } = cmd;
  if (
    !action ||
    !legal(state, seat).includes(action.type) ||
    Object.keys(action).length !== (action.type === "challenge" ? 1 : 2)
  )
    return null;
  const s = structuredClone(state);
  const draws: number[] = [];
  switch (action.type) {
    case "play": {
      const indices = select(state, seat, action.cardIds);
      if (!indices) return null;
      play(s, seat, indices);
      break;
    }
    case "challenge":
      challenge(s, seat);
      break;
    case "cut":
      if (!s.players[seat].remaining.includes(action.fuse)) return null;
      cut(s, seat, action.fuse);
      break;
  }
  s.now = ctx.now;
  settle(s, ctx.leaving ?? [], record(ctx, draws));
  startClock(s);
  const { gameId, actionId } = cmd;
  return commit(
    s,
    {
      command: {
        gameId,
        actionId,
        expectedVersion: state.version,
        seat,
        action: structuredClone(action),
      },
      ...(ctx.leaving?.length ? { leaving: [...ctx.leaving] } : {}),
    },
    ctx.now,
    draws,
  );
}

function project(s: FogState, seat: Seat | null): FogView {
  const p = seat !== null && seats.includes(seat) ? s.players[seat] : null;
  const actions = legal(s, seat);
  const r = s.reveal;
  return {
    phase: s.phase,
    round: s.round,
    target: s.target,
    actor: s.actor,
    players: seats.map((other) => {
      const player = s.players[other];
      return {
        seat: other,
        active: active(player),
        count: player.hand.length,
        remainingFuses: player.remaining.length,
      };
    }),
    last: s.last ? { seat: s.last.seat, count: s.last.indices.length } : null,
    reveal: r
      ? {
          round: r.round,
          target: r.target,
          seat: r.seat,
          challenger: r.challenger,
          cards: [...r.cards],
          penalized: r.penalized,
          eliminated: r.eliminated,
        }
      : null,
    hand: p && active(p) ? p.hand.map((i) => ({ id: cardId(s, i), rank: rankAt(s, i) })) : [],
    legal: actions,
    fuses: p && active(p) ? [...p.remaining] : [],
  };
}

// 只保存服务端已受理的命令、逻辑时间和每步抽值。恢复时重建并校验，不采信外部牌面与胜负。
function replay<T>(draws: number[], run: (random: Draw) => T) {
  if (!Array.isArray(draws)) throw new Error("缺少随机记录");
  let cursor = 0;
  const value = run(() => draws[cursor++] ?? -1);
  if (cursor !== draws.length) throw new Error("随机记录长度不符");
  return value;
}

function restore(saved: FogSnapshot): FogState {
  if (
    saved?.ruleVersion !== FOG_VERSION_2 ||
    saved.data?.input?.ruleVersion !== FOG_VERSION_2 ||
    !Array.isArray(saved.data.steps) ||
    saved.stateVersion !== saved.data.steps.length + 1 ||
    saved.eventSeq !== saved.stateVersion
  )
    throw new Error("雾港验印快照版本无效");
  const { input, start, draws, steps } = saved.data;
  let state = replay(draws, (random) => init(input, { now: start, random })).state;
  for (const op of steps) {
    const result = replay(op.draws, (random) => {
      const ctx = { now: op.now, random };
      if ("command" in op)
        return applyCommand(
          state,
          op.command,
          {
            ...ctx,
            ...(op.leaving ? { leaving: op.leaving } : {}),
          },
          state.version,
        );
      if (op.kind === "disconnect") return disconnectFogSeat(state, op.seat, op.now);
      if (op.kind === "leave") return leave(state, op.seats, ctx);
      const due = timer(state);
      if (
        op.kind !== "timeout" ||
        !due ||
        !Array.isArray(op.seats) ||
        op.seats[0] !== state.actor ||
        !validBatch(op.seats)
      )
        return null;
      return timeout(state, due, { ...ctx, leaving: op.seats.slice(1) });
    });
    if (!result) throw new Error("快照包含非法操作");
    state = result.state;
  }
  return state;
}

export const fogHarborEngine: GameEngine<FogState, FogSpec> = {
  init,
  reduce: (s, cmd, ctx) => applyCommand(s, cmd, ctx, s.actionVersion),
  project,
  snapshot: (s) => ({
    ruleVersion: s.journal.input.ruleVersion,
    stateVersion: s.version,
    eventSeq: s.version,
    data: structuredClone(s.journal),
  }),
  restore,
  finish(s) {
    if (s.phase !== "finished") return null;
    const winner = alive(s)[0];
    return winner === undefined ? { reason: "all-left", winner: null } : { reason: "last", winner };
  },
  timer,
  timeout,
  leave,
};

import type { GameCommand, GameContext, GameSnapshot, Timer } from "@odysseia/game-sdk";
import type { Card, Kind } from "./deck.js";

export const version = "L-0.3";
export type Seat = 0 | 1 | 2 | 3 | 4;
// 由可信开局配置选用。试桌值与宽松预设不代表发布参数。
export const trial = Object.freeze({ act: 12000, counter: 4000, blast: 5000, return: 6000 });
export type Timing = { [K in keyof typeof trial]: number };
export interface Input {
  gameId: string;
  ruleVersion: typeof version;
  count: number;
  timing?: Timing;
}
export type Action =
  | { type: "draw" | "peek" | "shuffle" | "skip" | "counter" | "pass" }
  | { type: "transfer" | "take"; target: Seat }
  | { type: "defuse"; id: number }
  | { type: "return"; depth: number };
export type Command = GameCommand<Action, Seat>;
export type Context = GameContext<Seat>;
export type Phase =
  | { type: "act" }
  | {
      type: "counter";
      tool: "take" | "transfer";
      target: Seat;
      blocks: number;
      locked: "pass" | "counter" | null;
    }
  | { type: "blast"; drawer: Seat; bomb: Card; locked: number | null }
  | { type: "return"; drawer: Seat; bomb: Card; locked: number | null }
  | { type: "end" };
export type Player = {
  seat: Seat;
  hand: Card[];
  sealed: Card[];
  out: "blast" | "left" | null;
  peek: Kind[];
  exchange: { from: Seat; to: Seat; kind: Kind } | null;
};
export interface State {
  gameId: string;
  ruleVersion: typeof version;
  timing: Timing;
  players: Player[];
  deck: Card[];
  spent: Card[];
  turn: Seat;
  phase: Phase;
  timer: Timer | null;
  last: { played: { seat: Seat; kind: Kind } | null; drawnBy: Seat | null; removed: number };
  pending: Seat[];
  eliminated: Seat[][];
  /** 服务端状态版本，每步一条事件，包括私锁与待退。不得用作客户端操作版本。 */
  version: number;
  now: number;
}
export type Snapshot = GameSnapshot<State, typeof version>;
export type Operation =
  | { type: "init"; input: Input }
  | { type: "move"; command: Command }
  | { type: "leave"; seats: readonly Seat[] }
  | { type: "timeout"; timer: Timer };

// 单个权威输入生成一条服务端记录，含该步全部随机结果和按顺序发生的后果。
export type Effect =
  | { type: "draw"; seat: Seat; card: Card }
  | { type: "play"; seat: Seat; card: Card }
  | { type: "exchange"; from: Seat; to: Seat; card: Card }
  | { type: "return"; seat: Seat; depth: number }
  | { type: "remove"; card: Card }
  | { type: "out"; seats: Seat[]; blast: Seat | null };
export type RecordEntry = {
  gameId: string;
  seq: number;
  at: number;
  op: Operation;
  leaving: readonly Seat[];
  rolls: { bound: number; value: number }[];
  effects: Effect[];
};
export function player(s: State, seat: Seat): Player {
  const p = s.players[seat];
  if (!p) throw new Error("席位不存在");
  return p;
}
export function next(s: State): Seat {
  for (let i = 1; i <= s.players.length; i++) {
    const p = s.players[(s.turn + i) % s.players.length];
    if (p && p.out === null) return p.seat;
  }
  throw new Error("没有存活席位");
}
export function actor(s: State): Seat | null {
  const p = s.phase;
  switch (p.type) {
    case "act":
      return s.turn;
    case "counter":
      return p.blocks % 2 === 0 ? p.target : s.turn;
    case "blast":
    case "return":
      return p.drawer;
    case "end":
      return null;
  }
}

// 只向已经获得本人权限的席位返回可用动作。
export function legal(s: State, seat: Seat): Action[] {
  const phase = s.phase;
  if (actor(s) !== seat || s.pending.includes(seat) || phase.type === "end") return [];
  const { hand } = player(s, seat);
  if (phase.type !== "act" && phase.locked !== null) return [];
  switch (phase.type) {
    case "act": {
      const target = next(s);
      const moves: Action[] = [{ type: "draw" }];
      for (const type of new Set(hand.map((c) => c.kind))) {
        if (type === "take" && player(s, target).hand.length === 0) continue;
        if (type === "take" || type === "transfer") moves.push({ type, target });
        if (type === "peek" || type === "shuffle" || type === "skip") moves.push({ type });
      }
      return moves;
    }
    case "counter":
      return hand.some((c) => c.kind === "counter")
        ? [{ type: "counter" }, { type: "pass" }]
        : [{ type: "pass" }];
    case "blast":
      return hand.filter((c) => c.kind === "defuse").map((c) => ({ type: "defuse", id: c.id }));
    case "return":
      return Array.from({ length: s.deck.length + 1 }, (_, i) => ({
        type: "return",
        depth: i + 1,
      }));
  }
}
export function accepts(s: State, command: Command): boolean {
  const a = command.action;
  if (
    command.gameId !== s.gameId ||
    command.expectedVersion !== s.timer?.generation ||
    typeof command.actionId !== "string" ||
    !command.actionId.trim() ||
    !a ||
    typeof a !== "object" ||
    Array.isArray(a)
  )
    return false;
  return legal(s, command.seat).some((move) => {
    const keys = Object.keys(move);
    return (
      Object.keys(a).length === keys.length &&
      keys.every((k) => Object.hasOwn(a, k) && Reflect.get(a, k) === Reflect.get(move, k))
    );
  });
}

import type { GameCommand, GameSnapshot, Timer } from "@odysseia/game-sdk";
import type { Card, Pattern } from "./cards.js";
import type { Result } from "./result.js";

export const seats = [0, 1, 2] as const;
export type Seat = (typeof seats)[number];
export type Three<T> = [T, T, T];
export function bySeat<T>(f: (seat: Seat) => T): Three<T> {
  return [f(0), f(1), f(2)];
}
export type Input = {
  gameId: string;
  ruleVersion: "D1-R0.3";
  clock: "standard" | "relaxed";
  mode: "free" | "coin";
};
export type Action =
  | { type: "call" | "rob" | "double"; yes: boolean }
  | { type: "play"; cards: readonly Card[] }
  | { type: "pass" };
export type Command = GameCommand<Action, Seat>;
export type Phase = "call" | "rob" | "double" | "play" | "finished" | "review";
export type Move = { seat: Seat; cards: readonly Card[]; pattern: Pattern };
export type Fact =
  | { type: "deal"; deal: number; first: Seat }
  | { type: "call" | "rob"; seat: Seat; yes: boolean }
  | { type: "landlord"; seat: Seat; bottom: Card[]; forced: boolean }
  | { type: "reveal"; choices: Three<boolean> }
  | { type: "cancel" }
  | ({ type: "play" } & Move)
  | { type: "pass"; seat: Seat }
  | { type: "spring" | "reverseSpring" }
  | { type: "end"; leaving: Seat[] };
export type RecordItem = Fact & { id: string };
export type Operation =
  | { type: "command"; command: Command }
  | { type: "timeout"; timer: Timer }
  | { type: "leave"; seats: readonly Seat[] };
export type Entry = { now: number; leaving: Seat[]; operation: Operation; draws: number[] };
export type Journal = { input: Input; start: number; draws: number[]; steps: readonly Entry[] };
export type Snapshot = GameSnapshot<Journal, Input["ruleVersion"]>;
export type Event = {
  seq: number;
  fact:
    | RecordItem
    | { type: "lock"; seat: Seat; yes: boolean }
    | { type: "pending"; seats: Seat[] };
};
export interface Board {
  phase: Phase;
  deadline: number;
  version: number;
  eventSeq: number;
  actor: Seat | null;
  first: Seat;
  deal: number;
  hands: Three<Card[]>;
  bottom: Card[];
  caller: Seat | null;
  candidate: Seat | null;
  landlord: Seat | null;
  choices: Three<boolean | null>;
  pending: Seat[];
  pendingAt: number | null;
  multipleBatches: boolean;
  table: Move | null;
  plays: Three<number>;
  history: RecordItem[];
  result: Result | null;
}
export interface State {
  board: Board;
  journal: Journal;
}

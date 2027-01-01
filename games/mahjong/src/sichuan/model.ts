import type { GameCommand, Timer } from "@odysseia/game-sdk";
import {
  type Four,
  faceOf,
  four,
  type Hand,
  nextSeat,
  playableResponses,
  type Response,
  type Seat,
  seats,
  type Tile,
  type Window,
} from "../core/index.js";
import { discards, required, type Score, type Suit, score, suit } from "./rules.js";
import type { Dry, Fact } from "./settlement.js";

export type Input = {
  gameId: string;
  ruleVersion: "M2-R0.3";
  mode: "free" | "coins";
  timing: "standard" | "relaxed" | "control4";
};
export type Action =
  | { kind: "swap"; tiles: readonly Tile[] }
  | { kind: "missing"; suit: Suit }
  | { kind: "discard" | "concealedKong" | "addedKong"; tile: Tile }
  | { kind: "self" }
  | { kind: "respond"; choice: Response };

export type Command = GameCommand<Action, Seat>;
export type Operation =
  | { type: "action"; command: Command }
  | { type: "timer"; timer: Timer }
  | { type: "leave"; seats: readonly Seat[] };
export interface Entry {
  seq: number;
  op: Operation;
  now: number;
  leaving: readonly Seat[];
  random: number[];
}
export interface Replay {
  paced?: boolean;
  input: Input;
  start: number;
  random: number[];
  entries: Entry[];
}
export type Phase =
  | { kind: "exchange"; choices: Partial<Record<Seat, Tile[]>> }
  | { kind: "declare"; choices: Partial<Record<Seat, Suit>> }
  | { kind: "turn"; seat: Seat; drawn: Tile | null; afterKong: boolean }
  | { kind: "response"; window: Window; afterKong: boolean }
  | {
      kind: "end";
      reason: "normal" | "dry" | "abandoned" | "beforeMissing";
      classes: Partial<Record<Seat, Dry>>;
    };

export interface Batch {
  active: Seat[];
  source: Seat;
  tile: Tile;
  kind: "self" | "discard" | "rob";
  wins: Array<{ seat: Seat; score: Score }>;
  event: number;
}
export interface Table {
  input: Input;
  version: number;
  generation: number;
  now: number;
  deadline: number;
  phase: Phase;
  dealer: Seat;
  wall: Tile[];
  hands: Four<Hand>;
  firstDraw: Tile;
  exchange: null | { direction: 1 | 2 | 3; sent: Four<Tile[]>; received: Four<Tile[]> };
  missing: Four<Suit> | null;
  river: Array<{ seat: Seat; tile: Tile; taken: boolean }>;
  passed: Four<boolean>;
  left: Four<boolean>;
  batches: Batch[];
  facts: Fact<Seat>[];
}
export interface State extends Table {
  replay: Replay;
}

export const active = (t: Table) =>
  seats.filter((s) => !t.batches.some((b) => b.wins.some((w) => w.seat === s)));
export const abandoned = (t: Table) => active(t).every((s) => t.left[s]);
export const stepSeat = (s: Seat, n: number): Seat => (n === 0 ? s : stepSeat(nextSeat(s), n - 1));
export function swap(t: Table, choices: Partial<Record<Seat, Tile[]>>, direction: 1 | 2 | 3) {
  const sent = four((s) =>
    t.hands[s].concealed.filter((tile) => required(choices[s]).includes(tile)),
  );
  const received = four((s) => sent[stepSeat(s, 4 - direction)]);
  for (const s of seats) {
    const kept = t.hands[s].concealed.filter((tile) => !sent[s].includes(tile));
    t.hands[s] = { concealed: [...kept, ...received[s]], melds: [] };
  }
  if (sent[t.dealer].includes(t.firstDraw)) t.firstDraw = required(received[t.dealer].at(-1));
  t.exchange = { direction, sent, received };
}

export function win(t: Table, s: Seat) {
  const h = t.hands[s],
    phase = t.phase;
  const missing = required(t.missing?.[s]);
  if (phase.kind === "turn" && phase.seat === s && phase.drawn !== null)
    return score(h, missing, phase.afterKong ? "afterKongSelf" : "self");
  if (phase.kind !== "response" || t.passed[s] || phase.window.source === s) return null;
  const { tile, kind } = phase.window;
  return score(
    { ...h, concealed: [...h.concealed, tile] },
    missing,
    kind === "rob" ? "rob" : phase.afterKong ? "afterKongDiscard" : "discard",
  );
}

export function options(t: Table, s: Seat): Response[] {
  const phase = t.phase;
  if (phase.kind !== "response" || phase.window.source === s || !active(t).includes(s)) return [];
  const choices: Response[] = [{ kind: "pass" }];
  const { tile, kind } = phase.window;
  const hand = t.hands[s].concealed;
  const missing = required(t.missing?.[s]);
  if (hand.some((x) => suit(x) === missing) || suit(tile) === missing)
    return playableResponses(phase.window, choices);
  if (win(t, s)) choices.push({ kind: "win" });
  if (kind === "rob" || !t.wall.length) return playableResponses(phase.window, choices);
  const same = hand.filter((x) => faceOf(x) === faceOf(tile));
  if (same.length === 3) choices.push({ kind: "openKong", tiles: same });
  for (let i = 0; i < same.length; i++)
    for (const b of same.slice(i + 1))
      choices.push({ kind: "pong", tiles: [required(same[i]), b] });
  return playableResponses(phase.window, choices);
}
export function turns(t: Table, s: Seat): Action[] {
  const phase = t.phase;
  if (phase.kind !== "turn" || phase.seat !== s) return [];
  const { concealed, melds } = t.hands[s];
  const missing = required(t.missing?.[s]);
  const moves: Action[] = discards(concealed, missing).map((tile) => ({ kind: "discard", tile }));
  if (phase.drawn === null || concealed.some((x) => suit(x) === missing)) return moves;
  if (win(t, s)) moves.push({ kind: "self" });
  if (!t.wall.length) return moves;
  for (const tile of concealed) {
    const same = (x: Tile) => faceOf(x) === faceOf(tile);
    if (concealed.filter(same).length === 4) moves.push({ kind: "concealedKong", tile });
    if (melds.some((m) => m.kind === "pong" && m.tiles.every(same)))
      moves.push({ kind: "addedKong", tile });
  }
  return moves;
}

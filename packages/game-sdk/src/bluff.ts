/** Y-0.3 试玩候选。固定顺座，服务端独占状态、时钟、随机源和命令回执。 */
export type Seat = 0 | 1 | 2 | 3;
export const seats = [0, 1, 2, 3] as const;
export type Rank = 7 | 8 | 9;
export type Card = { id: string; rank: Rank | "wild" };
export type Action = { type: "play"; cardIds: string[] } | { type: "challenge" };
export interface GameInput {
  gameId: string;
  ruleVersion: "Y-0.3";
  turnMs: 20000 | 40000;
  risk?: readonly number[];
}
export interface Theory {
  winner: Seat | null;
  placements: Seat[][];
  reason: "last" | "all-left";
  denominator: string;
  netNumerators: string[];
}
export interface GameView {
  round: number;
  target: Rank;
  actor: Seat | null;
  players: { seat: Seat; count: number; risk: number; active: boolean }[];
  last: { seat: Seat; count: number } | null;
  reveal: {
    seat: Seat;
    cards: Card["rank"][];
    challenger: Seat;
    penalized: Seat;
    roll: number;
    eliminated: boolean;
  } | null;
  /** 公开或淘汰视图必须为空。 */
  hand: Card[];
  legal: Action["type"][];
}

export interface BluffSpec {
  seat: Seat;
  action: Action;
  event: import("./index.js").GameEvent;
  input: GameInput;
  view: GameView;
  snapshot: unknown;
  result: Theory;
}

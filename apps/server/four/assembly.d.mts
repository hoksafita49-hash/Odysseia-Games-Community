import type { FreeFactory } from "../src/realtime.js";

type Game = "d1" | "x1" | "m1" | "m2";
type Installed = {
  d1: typeof import("@odysseia/doudizhu");
  x1: typeof import("@odysseia/xiangqi");
  m1: typeof import("@odysseia/mahjong");
  m2: typeof import("@odysseia/mahjong");
};

export function assembleFour(options: {
  installed: Installed;
  freePlan(game: Game): {
    game: Game;
    count: 2 | 3 | 4;
    ruleVersion: "D1-R0.3" | "X1" | "M1-R0.3" | "M2-R0.3";
    input(gameId: string): object;
  };
  loadFreeEngine(game: Game): unknown;
}): Promise<{ factory: FreeFactory }>;
export const assembleSix: typeof assembleFour;
export const assembleSeven: typeof assembleFour;

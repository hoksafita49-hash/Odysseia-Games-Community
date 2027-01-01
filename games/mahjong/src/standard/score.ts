import {
  faceOf,
  four,
  type Hand,
  type Seat,
  type Shape,
  seats,
  type Tile,
  winningShapes,
} from "../core/index.js";

export type WinSource = "self" | "discard" | "rob" | "kongDraw" | "kongDiscard";
type Pattern = "普通" | "碰碰胡" | "七对";
export interface StandardScore {
  pattern: Pattern;
  fan: Record<string, number>;
  total: number;
  capped: number;
  weight: number;
}

function evaluate(hand: Hand, shape: Shape, source: WinSource, last: boolean): StandardScore {
  const pattern =
    shape.kind === "sevenPairs"
      ? "七对"
      : shape.groups.every((g) => g.kind === "triplet") && hand.melds.every((m) => m.kind !== "chi")
        ? "碰碰胡"
        : "普通";
  const fan: Record<string, number> = {
    [pattern]: pattern === "七对" ? 2 : pattern === "碰碰胡" ? 1 : 0,
  };
  const faces = [...hand.concealed, ...hand.melds.flatMap((m) => m.tiles)].map(faceOf);
  const suits = new Set(faces.filter((f) => f < 27).map((f) => Math.floor(f / 9)));
  if (suits.size === 0) fan.字一色 = 3;
  else if (suits.size === 1) {
    if (faces.some((f) => f >= 27)) fan.混一色 = 1;
    else fan.清一色 = 2;
  }
  const self = source === "self" || source === "kongDraw";
  if (self) fan.自摸 = 1;
  if (source === "kongDraw") fan.杠上花 = 1;
  if (source === "kongDiscard") fan.杠上炮 = 1;
  if (source === "rob") fan.抢杠 = 1;
  if (last) fan[self ? "海底" : "河底"] = 1;
  const total = Object.values(fan).reduce((a, b) => a + b, 0);
  const capped = Math.min(total, 5);
  return { pattern, fan, total, capped, weight: 2 ** capped };
}
export function scoreStandard(hand: Hand, source: WinSource, last: boolean): StandardScore | null {
  if (last && source === "rob") throw new Error("末张不能补杠");
  const priority: Record<Pattern, number> = { 普通: 0, 碰碰胡: 1, 七对: 2 };
  // 同一牌形同分时，沿用核心按将和面子升序的首个拆法。
  return (
    winningShapes(hand, 136)
      .map((shape) => evaluate(hand, shape, source, last))
      .sort((a, b) => b.total - a.total || priority[b.pattern] - priority[a.pattern])[0] ?? null
  );
}

export interface StandardWin extends StandardScore {
  seat: Seat;
  source: WinSource;
  last: boolean;
  face: number;
}
export function settleStandard(eventId: string, sourceSeat: Seat, tile: Tile, wins: StandardWin[]) {
  const numerators = four(() => 0);
  const transfers: { eventId: string; from: Seat; to: Seat; weight: number }[] = [];
  for (const win of wins) {
    const payers =
      win.source === "self" || win.source === "kongDraw"
        ? seats.filter((s) => s !== win.seat)
        : [sourceSeat];
    for (const from of payers) {
      numerators[from] -= win.weight;
      numerators[win.seat] += win.weight;
      transfers.push({ eventId, from, to: win.seat, weight: win.weight });
    }
  }
  return {
    eventId,
    sourceSeat,
    face: faceOf(tile),
    wins,
    transfers,
    numerators,
    denominator: 1 as const,
    unit: "weight" as const,
  };
}

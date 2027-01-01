import {
  type Face,
  faceOf,
  type Hand,
  type Shape,
  splitFaces,
  type Tile,
  validateTiles,
  validMeld,
} from "../core/index.js";
import type { Dry, Weight } from "./settlement.js";

export const suits = [0, 1, 2] as const;
export type Suit = (typeof suits)[number];
export const suit = (t: Tile) => Math.floor(faceOf(t) / 9);
const rank = (f: Face) => (f % 9) + 1;
const terminal = (f: Face) => [1, 9].includes(rank(f));
const byFace = (a: Tile, b: Tile) => faceOf(a) - faceOf(b);

function smallestSuit(hand: readonly Tile[], minimum: number) {
  const counts = suits.map((s) => ({ s, n: hand.filter((t) => suit(t) === s).length }));
  const choice = counts.filter((c) => c.n >= minimum).sort((a, b) => a.n - b.n)[0];
  if (!choice) throw Error("没有可选花色");
  return choice.s;
}

export const defaultMissing = (hand: readonly Tile[]) => smallestSuit(hand, 0);
export function defaultSwap(hand: readonly Tile[]) {
  const selected = smallestSuit(hand, 3);
  return hand
    .filter((t) => suit(t) === selected)
    .sort(byFace)
    .slice(0, 3);
}
export function discards(hand: readonly Tile[], missing: Suit) {
  const forced = hand.filter((t) => suit(t) === missing);
  return (forced.length ? forced : [...hand]).sort(byFace);
}
export function autoDiscard(hand: readonly Tile[], missing: Suit, drawn: Tile | null) {
  const legal = discards(hand, missing);
  if (drawn !== null && legal.includes(drawn)) return drawn;
  const tile = legal[0];
  if (tile === undefined) throw Error("没有可弃手牌");
  return tile;
}

export type Source = "self" | "discard" | "rob" | "afterKongSelf" | "afterKongDiscard";
export type Score = {
  base: "平胡" | "对对胡" | "七对";
  bonuses: Record<string, number>;
  fan: number;
  weight: Weight;
};
function evaluate(shape: Shape, faces: Face[], fixed: Face[], source: Source): Score {
  const seven = shape.kind === "sevenPairs";
  const triplets = !seven && shape.groups.every((g) => g.kind === "triplet");
  const base = seven ? "七对" : triplets ? "对对胡" : "平胡";
  const bonuses: Record<string, number> = {};
  if (new Set(faces.map((f) => Math.floor(f / 9))).size === 1) bonuses.清一色 = 2;
  const roots = [...new Set(faces)].filter((f) => faces.filter((x) => f === x).length === 4).length;
  if (roots) bonuses.根 = roots;
  if (fixed.length === 4) bonuses.金钩钓 = 1;
  if (triplets && faces.every((f) => [2, 5, 8].includes(rank(f)))) bonuses.将对 = 2;
  if (
    !seven &&
    terminal(shape.pair) &&
    fixed.every(terminal) &&
    shape.groups.every((g) =>
      g.kind === "triplet" ? terminal(g.face) : [1, 7].includes(rank(g.face)),
    )
  )
    bonuses.带幺九 = 2;
  if (source === "self" || source === "afterKongSelf") bonuses.自摸 = 1;
  if (source === "afterKongSelf") bonuses.杠上花 = 1;
  if (source === "afterKongDiscard") bonuses.杠上炮 = 1;
  if (source === "rob") bonuses.抢杠胡 = 1;
  const fan = Object.values(bonuses).reduce((sum, b) => sum + b, seven ? 2 : triplets ? 1 : 0);
  return { base, bonuses, fan, weight: fan >= 3 ? 8 : fan === 2 ? 4 : fan === 1 ? 2 : 1 };
}

// 仅用本人牌面计数。查叫的候选面不占用实体，也不查询牌墙或别家手牌。
function best(hand: Hand, missing: Suit, source: Source, extra?: Face): Score | null {
  if (hand.melds.some((m) => m.kind === "chi" || !validMeld(m))) throw Error("四川副露非法");
  const tiles = [...hand.concealed, ...hand.melds.flatMap((m) => m.tiles)];
  validateTiles(tiles, 108);
  const hidden = hand.concealed.map(faceOf);
  const faces = tiles.map(faceOf);
  if (extra !== undefined) {
    if (faces.filter((f) => f === extra).length === 4) return null;
    hidden.push(extra);
    faces.push(extra);
  }
  if (faces.some((f) => Math.floor(f / 9) === missing)) return null;
  const fixed = hand.melds.map((m) => faceOf(required(m.tiles[0])));
  const priority = { 平胡: 0, 对对胡: 1, 七对: 2 };
  return (
    splitFaces(hidden, fixed.length, 108)
      .map((shape) => evaluate(shape, faces, fixed, source))
      .sort((a, b) => b.fan - a.fan || priority[b.base] - priority[a.base])[0] ?? null
  );
}
export function required<T>(value: T | undefined): T {
  if (value === undefined) throw Error("牌局缺少必要数据");
  return value;
}

export function score(hand: Hand, missing: Suit, source: Source) {
  return best(hand, missing, source);
}
export function classify(hand: Hand, missing: Suit): Dry {
  if (hand.concealed.length !== 13 - 3 * hand.melds.length) throw Error("荒牌手数异常");
  if (hand.concealed.some((t) => suit(t) === missing)) return "pig";
  let max: Weight | undefined;
  for (let f = 0; f < 27; f++) {
    if (Math.floor(f / 9) === missing) continue;
    const w = best(hand, missing, "discard", f)?.weight;
    if (w && (!max || w > max)) max = w;
  }
  return max ?? "cold";
}

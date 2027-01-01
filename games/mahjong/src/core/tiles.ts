export type Seat = 0 | 1 | 2 | 3;
export type Four<T> = [T, T, T, T];
export const seats = [0, 1, 2, 3] as const;
export function four<T>(make: (seat: Seat) => T): Four<T> {
  return [make(0), make(1), make(2), make(3)];
}
export function nextSeat(s: Seat): Seat {
  return seats[(s + 1) % 4] ?? 0;
}
export type Tile = number;
export type Face = number;
export type Size = 108 | 136;
export type Meld = {
  kind: "chi" | "pong" | "openKong" | "concealedKong" | "addedKong";
  tiles: readonly Tile[];
};
export interface Hand {
  concealed: readonly Tile[];
  melds: readonly Meld[];
}

// 万、筒、条各九面，接东南西北中发白。每面四个连续实体，编号从零开始。
export function faceOf(tile: Tile): Face {
  if (!Number.isInteger(tile) || tile < 0 || tile >= 136) throw new Error("实体编号越界");
  return Math.floor(tile / 4);
}
export function createWall(size: Size): Tile[] {
  if (size !== 108 && size !== 136) throw new Error("牌集错误");
  return Array.from({ length: size }, (_, i) => i);
}
export function validateTiles(tiles: readonly Tile[], size: Size) {
  if (new Set(tiles).size !== tiles.length) throw new Error("重复实体");
  for (const t of tiles) if (faceOf(t) >= size / 4) throw new Error("实体不在牌集中");
}
export function draw(wall: readonly Tile[], end: "head" | "tail") {
  const tile = wall.at(end === "head" ? 0 : -1);
  if (tile === undefined) throw new Error("牌墙已空");
  return { tile, remaining: end === "head" ? wall.slice(1) : wall.slice(0, -1) };
}
// 只接收权威端提供的完整排列。庄家的第十四张保留摸牌语义。
export function deal(wall: readonly Tile[], dealer: Seat) {
  const size = wall.length;
  if ((size !== 108 && size !== 136) || !seats.includes(dealer)) throw new Error("开局参数错误");
  validateTiles(wall, size);
  const hands = four<Tile[]>(() => []);
  let pos = 0,
    seat = dealer;
  for (const n of [4, 4, 4, 1])
    for (let i = 0; i < 4; i++) {
      hands[seat].push(...wall.slice(pos, pos + n));
      pos += n;
      seat = nextSeat(seat);
    }
  const { tile: firstDraw, remaining } = draw(wall.slice(pos), "head");
  hands[dealer].push(firstDraw);
  return { hands, firstDraw, remaining };
}
export function randomIndex(random: (maxExclusive: number) => number, limit: number) {
  const n = random(limit);
  if (!Number.isSafeInteger(n) || n < 0 || n >= limit) throw new Error("随机源越界");
  return n;
}
export function shuffleWall(size: Size, random: (maxExclusive: number) => number): Tile[] {
  const wall = createWall(size);
  for (let i = size - 1; i > 0; i--) {
    const j = randomIndex(random, i + 1);
    const a = wall[i],
      b = wall[j];
    if (a === undefined || b === undefined) throw new Error("牌墙损坏");
    wall[i] = b;
    wall[j] = a;
  }
  return wall;
}

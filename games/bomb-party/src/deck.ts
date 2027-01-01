// L-0.3 牌表。实体编号仅在本局使用，牌堆下标 0 为顶。
const counts = {
  peek: [6, 7, 8, 9],
  shuffle: [4, 4, 5, 5],
  transfer: [5, 6, 7, 8],
  counter: [7, 8, 9, 10],
  skip: [5, 6, 7, 8],
  take: [3, 3, 4, 5],
  defuse: [3, 5, 6, 7],
  bomb: [1, 2, 3, 4],
} as const;
export type Kind = keyof typeof counts;
export type Card = { readonly kind: Kind; readonly id: number };
export type Random = (bound: number) => number;

export function pack(n: number): Card[] {
  if (!Number.isInteger(n) || n < 2 || n > 5) throw new RangeError("仅允许两至五人");
  const cards: Card[] = [];
  for (const kind of Object.keys(counts) as Kind[]) {
    const size = counts[kind][n - 2];
    if (size === undefined) throw new Error("缺少人数牌表");
    for (let i = 0; i < size; i++) cards.push({ kind, id: cards.length });
  }
  return cards;
}

export function pick(bound: number, random: Random) {
  const value = random(bound);
  if (!Number.isInteger(value) || value < 0 || value >= bound) throw new RangeError("随机源越界");
  return value;
}
export function shuffle<T extends Card | string>(cards: T[], random: Random) {
  for (let i = cards.length - 1; i > 0; i--) {
    const j = pick(i + 1, random);
    const a = cards[i],
      b = cards[j];
    if (!a || !b) throw new Error("牌堆不完整");
    cards[i] = b;
    cards[j] = a;
  }
}
export function deal(n: number, random: Random) {
  const cards = pack(n);
  const kits = cards.filter((c) => c.kind === "defuse");
  const tools = cards.filter((c) => c.kind !== "defuse" && c.kind !== "bomb");
  shuffle(tools, random);
  const hands = kits.splice(0, n).map((kit) => [kit, ...tools.splice(0, 4)]);
  const deck = [...tools, ...kits, ...cards.filter((c) => c.kind === "bomb")];
  shuffle(deck, random);
  return { hands, deck, first: pick(n, random) };
}

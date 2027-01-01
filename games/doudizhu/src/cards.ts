/** 0～51 依次为 3 至 2，每点四花色，52、53 为小王和大王。 */
export type Card = number;
export function rank(card: Card): number {
  return card < 52 ? 3 + Math.floor(card / 4) : card - 36;
}

export function uniqueCards(cards: readonly Card[]): boolean {
  return (
    Array.isArray(cards) &&
    new Set(cards).size === cards.length &&
    [...cards].every((c) => Number.isInteger(c) && c >= 0 && c < 54)
  );
}

export type Kind =
  | "single"
  | "pair"
  | "triple"
  | "tripleSingle"
  | "triplePair"
  | "straight"
  | "pairs"
  | "plane"
  | "planeSingles"
  | "planePairs"
  | "fourSingles"
  | "fourPairs"
  | "bomb"
  | "rocket";

export interface Pattern {
  kind: Kind;
  high: number;
  groups: number;
  size: number;
}

export function classify(cards: readonly Card[]): Pattern | null {
  if (!Array.isArray(cards) || !cards.length || cards.length > 20 || !uniqueCards(cards))
    return null;
  const counts = new Map<number, number>();
  for (const c of cards) counts.set(rank(c), (counts.get(rank(c)) ?? 0) + 1);
  const points = [...counts.keys()].sort((a, b) => a - b);
  const size = cards.length;
  const make = (kind: Kind, high: number, groups = 1): Pattern => ({ kind, high, groups, size });
  const high = Math.max(...points);
  if (points.length === 1) {
    if (size === 1) return make("single", high);
    if (size === 2) return make("pair", high);
    if (size === 3) return make("triple", high);
    return make("bomb", high);
  }
  if (counts.has(16) && counts.has(17)) return size === 2 ? make("rocket", 17) : null;
  const consecutive = (body: number[]) =>
    Math.max(...body) <= 14 && Math.max(...body) - Math.min(...body) + 1 === body.length;
  const ofCount = (n: number) => points.filter((p) => counts.get(p) === n);
  const pairs = ofCount(2);
  const fours = ofCount(4);
  if (fours.length) {
    if (fours.length !== 1) return null;
    if (size === 6) return make("fourSingles", Math.max(...fours));
    return size === 8 && pairs.length === 2 ? make("fourPairs", Math.max(...fours)) : null;
  }
  // 翼点至多两张，且不能和机身同点。因此全部三张点必须且只能组成一个主体。
  const body = ofCount(3);
  const n = body.length;
  if (n === 1) {
    if (size === 4) return make("tripleSingle", Math.max(...body));
    return size === 5 && pairs.length === 1 ? make("triplePair", Math.max(...body)) : null;
  }
  if (n > 1) {
    if (!consecutive(body)) return null;
    const top = Math.max(...body);
    if (size === 3 * n) return make("plane", top, n);
    if (size === 4 * n) return make("planeSingles", top, n);
    return size === 5 * n && pairs.length === n ? make("planePairs", top, n) : null;
  }
  if (!consecutive(points)) return null;
  if (size >= 5 && !pairs.length) return make("straight", high, size);
  return pairs.length >= 3 && pairs.length === points.length
    ? make("pairs", high, pairs.length)
    : null;
}

export function beats(next: Pattern, table: Pattern): boolean {
  if (table.kind === "rocket") return false;
  if (next.kind === "rocket") return true;
  if (next.kind === "bomb" && table.kind !== "bomb") return true;
  return (
    next.kind === table.kind &&
    next.size === table.size &&
    next.groups === table.groups &&
    next.high > table.high
  );
}

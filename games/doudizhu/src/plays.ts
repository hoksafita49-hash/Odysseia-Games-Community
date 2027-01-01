import { beats, type Card, classify, type Pattern, rank, uniqueCards } from "./cards.js";

type Part = { ids: Card[]; count: number };

// 每个翼点只访问一次。单翼能从同一点取两张，对翼每点只能取一对。
function* wings(
  available: Card[][],
  remaining: number,
  pairs: boolean,
  start = 0,
): Generator<Part[]> {
  if (remaining === 0) {
    yield [];
    return;
  }
  for (let i = start; i < available.length; i++) {
    const ids = available[i];
    if (!ids) continue;
    for (let count = pairs ? 2 : 1; count <= Math.min(2, ids.length, remaining); count++) {
      for (const rest of wings(available, remaining - count, pairs, i + 1)) {
        yield [{ ids, count }, ...rest];
      }
    }
  }
}

function* shapes(byRank: Map<number, Card[]>, table?: Pattern): Generator<Part[]> {
  const small = byRank.get(16);
  const large = byRank.get(17);
  if (small && large)
    yield [
      { ids: small, count: 1 },
      { ids: large, count: 1 },
    ];

  for (const [low, ids] of byRank) {
    if (ids.length === 4) yield [{ ids, count: 4 }];
    if (table?.kind === "bomb") continue;
    for (const width of [1, 2, 3, 4]) {
      const body: Part[] = [];
      for (let high = low; ; high++) {
        const group = byRank.get(high);
        if (!group || group.length < width || (high !== low && (high > 14 || width === 4))) break;
        body.push({ ids: group, count: width });
        const n = body.length;
        const size = n * width;
        if (table && size > table.size) break;
        if (
          width < 4 &&
          (n === 1 || n >= (width === 1 ? 5 : width === 2 ? 3 : 2)) &&
          (!table || size === table.size)
        ) {
          yield body;
        }
        if (width < 3) continue;
        const units = width === 4 ? 2 : n;
        for (const pairs of [false, true]) {
          const extra = units * (pairs ? 2 : 1);
          if (table && size + extra !== table.size) continue;
          const available = [...byRank]
            .filter(([point]) => point < low || point > high)
            .map(([, cards]) => cards);
          for (const tail of wings(available, extra, pairs)) yield [...body, ...tail];
        }
      }
    }
  }
}

// 同点的实体按下标递增选取，每个集合只出现一次。按需展开，避免构造整手牌的幂集。
function* expand(
  parts: Part[],
  picked: Card[] = [],
  index = 0,
  start = 0,
  used = 0,
): Generator<Card[]> {
  const part = parts[index];
  if (!part) {
    yield [...picked];
    return;
  }
  const { ids, count } = part;
  for (let i = start; i <= ids.length - (count - used); i++) {
    const card = ids[i];
    if (card === undefined) continue;
    picked.push(card);
    if (used + 1 === count) yield* expand(parts, picked, index + 1);
    else yield* expand(parts, picked, index, i + 1, used + 1);
    picked.pop();
  }
}

export function* legalPlays(hand: readonly Card[], table?: Pattern): Generator<Card[]> {
  if (table?.kind === "rocket" || !hand.length || hand.length > 20 || !uniqueCards(hand)) return;
  const byRank = new Map<number, Card[]>();
  for (const id of [...hand].sort((a, b) => a - b)) {
    const point = rank(id);
    const group = byRank.get(point);
    if (group) group.push(id);
    else byRank.set(point, [id]);
  }
  for (const parts of shapes(byRank, table)) {
    // 花色不参与牌型与比较。先用一组实体按正式裁决检查，含双王作翼等拒绝路径。
    const pattern = classify(parts.flatMap(({ ids, count }) => ids.slice(0, count)));
    if (pattern && (!table || beats(pattern, table))) yield* expand(parts);
  }
}

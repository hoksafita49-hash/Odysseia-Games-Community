import { type Face, faceOf, type Hand, type Meld, type Size, validateTiles } from "./tiles.js";

export type Group = { kind: "sequence" | "triplet"; face: Face };
export type Shape =
  { kind: "standard"; pair: Face; groups: Group[] } | { kind: "sevenPairs"; pairs: Face[] };

export function isRun(first: Face): boolean {
  return first >= 0 && first < 27 && first % 9 <= 6;
}
export function validMeld(meld: Meld): boolean {
  const faces = meld.tiles.map(faceOf).sort((a, b) => a - b);
  const first = faces[0];
  if (first === undefined) return false;
  if (meld.kind === "chi")
    return faces.length === 3 && isRun(first) && faces[1] === first + 1 && faces[2] === first + 2;
  if (!["pong", "openKong", "addedKong", "concealedKong"].includes(meld.kind)) return false;
  return faces.length === (meld.kind === "pong" ? 3 : 4) && faces.every((f) => f === first);
}

// 形状计算只用牌面。用于听口试算时，调用者应计入本人副露的用量。
export function splitFaces(faces: readonly Face[], meldCount: number, size: Size): Shape[] {
  if (
    !Number.isInteger(meldCount) ||
    meldCount < 0 ||
    meldCount > 4 ||
    faces.length !== 14 - 3 * meldCount
  )
    return [];
  const counts = Array<number>(size / 4).fill(0);
  for (const f of faces) {
    const n = counts[f];
    if (!Number.isInteger(f) || n === undefined || n >= 4) return [];
    counts[f] = n + 1;
  }
  const result: Shape[] = [];
  if (!meldCount && counts.every((n) => n % 2 === 0)) {
    result.push({
      kind: "sevenPairs",
      pairs: counts.flatMap((n, f) => Array<number>(n / 2).fill(f)),
    });
  }
  const groups: Group[] = [];
  // 同一最小面既可作顺又可作刻时，统一让刻在前，避免生成同一拆法的排列。
  function visit(pair: Face) {
    const face = counts.findIndex((n) => n > 0);
    if (face < 0) {
      result.push({ kind: "standard", pair, groups: [...groups] });
      return;
    }
    const n = counts[face] ?? 0;
    const last = groups.at(-1);
    if (n >= 3 && !(last?.face === face && last.kind === "sequence")) {
      groups.push({ kind: "triplet", face });
      counts[face] = n - 3;
      visit(pair);
      counts[face] = n;
      groups.pop();
    }
    const b = counts[face + 1],
      c = counts[face + 2];
    if (isRun(face) && b && c) {
      groups.push({ kind: "sequence", face });
      counts[face] = n - 1;
      counts[face + 1] = b - 1;
      counts[face + 2] = c - 1;
      visit(pair);
      counts[face] = n;
      counts[face + 1] = b;
      counts[face + 2] = c;
      groups.pop();
    }
  }
  counts.forEach((n, pair) => {
    if (n >= 2) {
      counts[pair] = n - 2;
      visit(pair);
      counts[pair] = n;
    }
  });
  return result;
}

// 输入含胡张。实体重复或副露损坏属于状态错误，未成胡则返回空集合。
export function winningShapes(hand: Hand, size: Size): Shape[] {
  validateTiles([...hand.concealed, ...hand.melds.flatMap((m) => m.tiles)], size);
  if (!hand.melds.every(validMeld)) throw new Error("副露非法");
  return splitFaces(hand.concealed.map(faceOf), hand.melds.length, size);
}

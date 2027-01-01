import type { MahjongView } from "./table-views.js";

function seat(n: number) {
  return Number.isInteger(n) && n >= 0 && n < 4;
}

type RiverTile = MahjongView["river"][number];
type PublicClaim = { seat: number; faces: readonly number[]; chi: boolean };

// 一条历史引用只能对应一副牌。多副吃牌可能共用牌面，不能贪心删掉首个匹配。
function linked(claims: PublicClaim[], taken: RiverTile[]) {
  if (claims.length !== taken.length) return false;
  const matched = new Map<PublicClaim, RiverTile>();
  function match(entry: RiverTile, visited: Set<PublicClaim>): boolean {
    for (const claim of claims) {
      if (
        visited.has(claim) ||
        claim.seat === entry.seat ||
        (entry.takenBy != null && claim.seat !== entry.takenBy) ||
        (claim.chi && claim.seat !== (entry.seat + 1) % 4) ||
        !claim.faces.includes(entry.face)
      )
        continue;
      visited.add(claim);
      const previous = matched.get(claim);
      if (!previous || match(previous, visited)) {
        matched.set(claim, entry);
        return true;
      }
    }
    return false;
  }
  return taken.every((entry) => match(entry, new Set()));
}

// 每次只读同一份完整公开投影。移入副露的河牌保留历史引用，不再占用实体。
export function countVisible(view: MahjongView): number[] | null {
  const { river, melds } = view;
  if (!Array.isArray(river) || !Array.isArray(melds) || melds.length !== 4) return null;
  const standard = view.variant === "大众麻将";
  const counts: number[] = Array(standard ? 34 : 27).fill(0);
  function valid(face: number) {
    return Number.isInteger(face) && face >= 0 && face < counts.length;
  }
  function add(face: number) {
    const n = counts[face];
    if (!valid(face) || n === undefined || n >= 4) return false;
    counts[face] = n + 1;
    return true;
  }
  let concealedKongs = 0;
  const claims: PublicClaim[] = [];
  const history: RiverTile[] = [];
  for (const [owner, group] of melds.entries()) {
    if (!Array.isArray(group) || group.length > 4) return null;
    for (const meld of group) {
      if (!meld) return null;
      if (meld.kind === "concealedKong") {
        concealedKongs++;
        continue;
      }
      const { kind, faces } = meld;
      if (!Array.isArray(faces) || !["chi", "pong", "openKong", "addedKong"].includes(kind))
        return null;
      if (faces.length !== (kind === "chi" || kind === "pong" ? 3 : 4)) return null;
      for (const face of faces) if (!add(face)) return null;
      if (kind === "chi") {
        const low = Math.min(...faces);
        if (low >= 27 || low % 9 > 6 || !faces.includes(low + 1) || !faces.includes(low + 2))
          return null;
      } else if (faces.some((face: number) => face !== faces[0])) return null;
      claims.push({ seat: owner, faces, chi: kind === "chi" });
    }
  }
  for (const entry of river) {
    if (!entry || !seat(entry.seat) || !valid(entry.face)) return null;
    const { taken, takenBy, face } = entry;
    // 两种投影各有必填标志。兼容视图若同时携带两项，必须在同一条记录上相符。
    const hasOwner = Object.hasOwn(entry, "takenBy");
    const hasFlag = Object.hasOwn(entry, "taken");
    if (standard ? !hasOwner : !hasFlag) return null;
    if (hasFlag && typeof taken !== "boolean") return null;
    if (
      hasOwner &&
      takenBy !== null &&
      (takenBy === undefined || !seat(takenBy) || takenBy === entry.seat)
    )
      return null;
    if (hasOwner && hasFlag && taken !== (takenBy !== null)) return null;
    if (standard ? takenBy !== null : taken) history.push(entry);
    else if (!add(face)) return null;
  }
  if (!linked(claims, history)) return null;

  // M1 抢杠窗内第四张仍在原手，终局不再提供本人视图。M2 的批次由四川适配层核对。
  if (standard) {
    const { counts: sizes, remaining, stage, offer } = view;
    if ((stage === "response") !== !!offer) return null;
    if (offer?.kind === "discard") {
      const last = river.at(-1);
      if (
        !last ||
        last.taken ||
        last.takenBy != null ||
        last.seat !== offer.source ||
        last.face !== offer.face
      )
        return null;
    } else if (
      offer &&
      (counts[offer.face] !== 3 ||
        !claims.some((m) => !m.chi && m.seat === offer.source && m.faces[0] === offer.face))
    ) {
      return null;
    }
    if (
      !Array.isArray(sizes) ||
      sizes.length !== 4 ||
      !Number.isInteger(remaining) ||
      remaining < 0 ||
      remaining > 83
    )
      return null;
    let total = remaining + 4 * concealedKongs + counts.reduce((sum, n) => sum + n, 0);
    for (const size of sizes) {
      if (!Number.isInteger(size) || size < 0 || size > 14) return null;
      total += size;
    }
    if (total !== 136) return null;
  }
  return counts;
}

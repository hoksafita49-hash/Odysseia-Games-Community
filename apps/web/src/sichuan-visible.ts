import { countVisible } from "./mahjong-visible.js";
import type { MahjongView } from "./table-views.js";

// 只用公开数量校验牌组完整性。本人换牌、摸牌、暗杠与胡牌批次都不增加面码频次。
export function countSichuan(view: MahjongView): number[] | null {
  const { counts, remaining, melds, offer, stage, batches = [] } = view;
  if (
    view.variant !== "四川麻将" ||
    !melds ||
    !Array.isArray(counts) ||
    counts.length !== 4 ||
    !Number.isInteger(remaining) ||
    remaining < 0 ||
    remaining > 55 ||
    !Array.isArray(batches)
  )
    return null;

  const visible = countVisible(view);
  if (!visible) return null;
  let total = remaining + visible.reduce((sum, n) => sum + n, 0);
  for (const n of counts) {
    if (!Number.isInteger(n) || n < 0 || n > 14) return null;
    total += n;
  }
  for (const group of melds) {
    for (const meld of group) {
      if (meld.kind === "chi") return null;
      if (meld.kind === "concealedKong") total += 4;
    }
  }
  if (stage === "exchange" || stage === "declare") {
    if (remaining !== 55 || view.river.length || melds.some((g) => g.length) || batches.length)
      return null;
  }

  // 补杠响应时第四张已离手，尚未并入碰。抢杠成功后该牌只归一个批次，多响仍为一枚。
  if ((stage === "response") !== !!offer) return null;
  if (offer?.kind === "rob") {
    if (
      visible[offer.face] !== 3 ||
      !melds[offer.source]?.some((m) => m.kind === "pong" && m.faces[0] === offer.face)
    )
      return null;
    total++;
  } else if (offer) {
    const last = view.river.at(-1);
    if (
      !last ||
      last.taken ||
      last.takenBy != null ||
      last.seat !== offer.source ||
      last.face !== offer.face
    )
      return null;
  }
  const winners = new Set<number>();
  for (const batch of batches) {
    if (!batch || !Array.isArray(batch.wins) || !batch.wins.length) return null;
    for (const win of batch.wins) {
      const seat = win?.seat;
      if (!Number.isInteger(seat) || seat < 0 || seat > 3 || winners.has(seat)) return null;
      winners.add(seat);
    }
    // 即使当前总数恰好为 108，也不能把缺少来源的胡批次当成普通点炮。
    switch (batch.kind) {
      case "rob":
        total++;
        break;
      case "self":
        if (batch.wins.length !== 1) return null;
        break;
      case "discard":
        break;
      default:
        return null;
    }
  }
  return total === 108 ? visible : null;
}

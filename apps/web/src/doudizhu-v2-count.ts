import type { DView } from "./table-views.js";

export const points = [
  "大王",
  "小王",
  "2",
  "A",
  "K",
  "Q",
  "J",
  "10",
  "9",
  "8",
  "7",
  "6",
  "5",
  "4",
  "3",
];

function valid(cards: readonly number[]) {
  return (
    new Set(cards).size === cards.length &&
    Array.from(cards).every((id) => Number.isInteger(id) && id >= 0 && id < 54)
  );
}

function seat(i: number) {
  return Number.isInteger(i) && i >= 0 && i < 3;
}

// 只保留不含实体、局号或账号的失败原因，供当前面板诊断。每次按同一投影重建。
export function inspectUnplayed(view: DView) {
  const { self, phase, counts, landlord, played, bottom, table } = view;
  if (!self || !seat(self.seat)) return "非本人视角";
  if (phase === "call" || phase === "rob") return "等待定地主";
  if (landlord === null || !seat(landlord) || !bottom || bottom.length !== 3 || !valid(bottom))
    return "底牌归属不完整";
  if (!Array.isArray(played)) return "缺少累计记录";
  if (
    counts.length !== 3 ||
    !Array.from(counts).every(
      (n, i) => Number.isInteger(n) && n >= 0 && n <= (i === landlord ? 20 : 17),
    ) ||
    counts[self.seat] !== self.hand.length ||
    counts.reduce((a, b) => a + b, 0) + played.length !== 54 ||
    ((phase === "double" || phase === "review") && played.length !== 0)
  )
    return "余牌总数不符";

  const removed = [...self.hand, ...played];
  if (!valid(removed)) return "实体重复或越界";
  const landlordCount = counts[landlord];
  if (
    landlordCount === undefined ||
    bottom.filter((id) => played.includes(id)).length > 20 - landlordCount ||
    (table && table.seat !== landlord && table.cards.some((id) => bottom.includes(id))) ||
    bottom.some((id) => !played.includes(id) && self.hand.includes(id) !== (self.seat === landlord))
  )
    return "底牌归属不符";
  // 上一手只用于校验公开事实，不能当作累计或再次扣减。
  if (
    table &&
    (!seat(table.seat) ||
      !table.cards.length ||
      !valid(table.cards) ||
      table.cards.some((id) => !played.includes(id)))
  )
    return "缺少已确认出牌";

  const result = points.map((_, i): number => (i < 2 ? 1 : 4));
  for (const id of removed) {
    const index = id >= 52 ? 53 - id : 14 - Math.floor(id / 4);
    const n = result[index];
    if (!n) return "点数超出牌组";
    result[index] = n - 1;
  }
  return result;
}

export function countUnplayed(view: DView): number[] | null {
  const result = inspectUnplayed(view);
  return typeof result === "string" ? null : result;
}

// D01 终局、S02 付款投影。仅保存合成计价字段。
export const d1 = {
  gameId: "D1",
  ruleVersion: "D1-R0.3",
  mode: "coin",
  amountKind: "weight",
  seatOrder: [0, 1, 2],
  netNumerators: ["24", "-16", "-8"],
  denominator: "1",
  landlord: 0,
  basis: "transfers",
  edges: [
    { from: 1, to: 0, numerator: "16", capped: 16 },
    { from: 2, to: 0, numerator: "8", capped: 8 },
  ],
} as const;
export const m2 = {
  gameId: "S02",
  ruleVersion: "M2-R0.3",
  mode: "coins",
  game: "sichuan",
  amountKind: "coins",
  seats: [0, 1, 2, 3],
  N: [200, 550, -1200, 450],
  d: 1,
  transfers: [
    { from: 1, to: 0, amount: 50, weight: 1 },
    { from: 2, to: 0, amount: 50, weight: 1 },
    { from: 3, to: 0, amount: 50, weight: 1 },
    { from: 1, to: 3, amount: 50, weight: 1 },
    { from: 0, to: 1, amount: 50, weight: 1 },
    { from: 0, to: 2, amount: 50, weight: 1 },
    { from: 0, to: 3, amount: 50, weight: 1 },
    { from: 2, to: 0, amount: 400, weight: 8 },
    { from: 2, to: 1, amount: 400, weight: 8 },
    { from: 2, to: 3, amount: 400, weight: 8 },
    { from: 0, to: 1, amount: 200, weight: 4 },
  ],
} as const;

import { randomInt } from "node:crypto";

// 第三轮内测基线。规则引擎交付的分子已计入玩法单位，不能再乘一次。
export const policy = Object.freeze({
  version: "round-0-3",
  registration: 10000n,
  daily: 200n,
  entry: 100n,
  relief: 300n,
  unit: 50n,
  maxLoss: 1600n,
  landlordReference: 400n,
  fee: 0n,
});
const tiers = [100n, 200n, 300n, 400n, 600n, 800n, 1200n, 1600n] as const;
export type Game = "B1" | "B2" | "D1" | "X1" | "M1" | "M2";
export type Theory = { numerators: readonly bigint[]; denominator: bigint };
export type Priority = { order: readonly number[]; start: number };
export const maxAmount = 9223372036854775807n;
export function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error(reason);
}

function cap(game: Game, n: number) {
  if (game === "B2") {
    check(n >= 2 && n <= 5, "排名人数无效");
    return BigInt(n - 1) * 100n;
  }
  check(["B1", "D1", "X1", "M1", "M2"].includes(game), "玩法无效");
  check(n === (game === "D1" ? 3 : game === "X1" ? 2 : 4), "人数无效");
  return game === "B1" || game === "X1" ? 100n : policy.maxLoss;
}
export function commonRisk(game: Game, available: readonly bigint[]) {
  let limit = cap(game, available.length);
  for (const a of available) {
    check(typeof a === "bigint" && a >= policy.entry && a <= maxAmount, "可用余额不符合入场条件");
    if (a < limit) limit = a;
  }
  const risk = tiers.findLast((t) => t <= limit);
  check(risk, "没有有效风险档");
  return risk;
}

export function drawPriority(n: number): Priority {
  const order = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    const a = order[i],
      b = order[j];
    check(a !== undefined && b !== undefined, "结算序无效");
    order[i] = b;
    order[j] = a;
  }
  return { order, start: randomInt(n) };
}
export function checkPriority({ order, start }: Priority, n: number) {
  check(
    order.length === n &&
      new Set(order).size === n &&
      [...order, start].every((i) => Number.isInteger(i) && i >= 0 && i < n),
    "结算序无效",
  );
}

export function integerSettlement(game: Game, risk: bigint, theory: Theory, priority: Priority) {
  const { numerators, denominator: d } = theory;
  const n = numerators.length;
  check(tiers.some((t) => t === risk) && risk <= cap(game, n), "风险档无效");
  checkPriority(priority, n);
  check(typeof d === "bigint" && d > 0n && d <= maxAmount, "分母无效");
  let sum = 0n,
    positive = 0n;
  const rd = risk * d;
  let q = game === "D1" && risk < policy.landlordReference ? policy.landlordReference * d : rd;
  for (const v of numerators) {
    check(typeof v === "bigint" && v >= -maxAmount && v <= maxAmount, "分子无效");
    sum += v;
    if (v > 0n) positive += v;
    if (-v > q) q = -v;
    if (game === "D1" && v > q) q = v;
  }
  check(sum === 0n, "理论净额不守恒");
  // 只舍入一次总转移量，两侧按绝对额分相同的整数，符号反转时结果也反转。
  const total = (2n * positive * risk + q) / (2n * q);
  const rows = numerators.map((v, i) => {
    const amount = (v < 0n ? -v : v) * risk;
    const rank = (priority.order.indexOf(i) - priority.start + n) % n;
    return { sign: v < 0n ? -1n : 1n, whole: amount / q, rem: amount % q, rank };
  });
  for (const sign of [1n, -1n]) {
    const side = rows.filter((r) => r.sign === sign && r.rem > 0n);
    let left = total;
    for (const row of rows) if (row.sign === sign) left -= row.whole;
    side.sort((a, b) => (a.rem === b.rem ? a.rank - b.rank : a.rem > b.rem ? -1 : 1));
    for (const row of side) {
      if (left === 0n) break;
      row.whole++;
      left--;
    }
    check(left === 0n, "余数不守恒");
  }
  const net = rows.map((row) => row.sign * row.whole);
  check(
    net.every((x) => x >= -risk) && net.reduce((a, b) => a + b, 0n) === 0n,
    "到账不守恒或超出冻结额",
  );
  return { net, total, scale: { numerator: rd, denominator: q } };
}

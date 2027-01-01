import { expect, it } from "vitest";
import { commonRisk, integerSettlement } from "../src/settlement.js";

it("风险只向下取档，99 不准入，101 不冻结零头", () => {
  expect(() => commonRisk("D1", [10000n, 99n, 1200n])).toThrow();
  for (const [balance, risk] of [
    [100n, 100n],
    [101n, 100n],
    [599n, 400n],
    [1100n, 800n],
    [1599n, 1200n],
    [1601n, 1600n],
  ] as const)
    expect(commonRisk("D1", [10000n, balance, 10000n])).toBe(risk);
  expect(commonRisk("B2", [10000n, 10000n, 10000n])).toBe(200n);
});
it("B01 三冠军保留共同分母，按开局序分配余数", () => {
  const result = integerSettlement(
    "B1",
    100n,
    { numerators: [100n, 100n, 100n, -300n], denominator: 3n },
    { order: [1, 2, 3, 0], start: 1 },
  );
  expect(result.net).toEqual([33n, 33n, 34n, -100n]);
});
it("D1 低额参考 400，麻将赢家不另封顶", () => {
  const seats = { order: [0, 1, 2], start: 0 };
  expect(
    integerSettlement("D1", 100n, { numerators: [100n, -50n, -50n], denominator: 1n }, seats).net,
  ).toEqual([25n, -13n, -12n]);
  expect(
    integerSettlement("D1", 100n, { numerators: [1200n, -800n, -400n], denominator: 1n }, seats)
      .net,
  ).toEqual([100n, -67n, -33n]);
  expect(
    integerSettlement(
      "M1",
      1600n,
      { numerators: [4800n, -1600n, -1600n, -1600n], denominator: 1n },
      { order: [0, 1, 2, 3], start: 0 },
    ).net,
  ).toEqual([4800n, -1600n, -1600n, -1600n]);
});

function perms(seats: number[]): number[][] {
  if (!seats.length) return [[]];
  return seats.flatMap((s) => perms(seats.filter((i) => i !== s)).map((p) => [s, ...p]));
}
it("枚举 96 种独立结算序和起点，每位冠军恰好 32 次多得一枚", () => {
  const extras = [0, 0, 0];
  for (const order of perms([0, 1, 2, 3]))
    for (let start = 0; start < 4; start++) {
      const out = integerSettlement(
        "B1",
        100n,
        { numerators: [100n, 100n, 100n, -300n], denominator: 3n },
        { order, start },
      );
      const i = out.net.indexOf(34n);
      extras[i] = (extras[i] ?? 0) + 1;
    }
  expect(extras).toEqual([32, 32, 32]);
});
it("八档同缩放时取反对称，包含零、半整数、超安全整数乘积、无胜者仍付款", () => {
  const priority = { order: [1, 3, 0, 2], start: 2 };
  for (const risk of [100n, 200n, 300n, 400n, 600n, 800n, 1200n, 1600n]) {
    for (const numerators of [
      [0n, 0n, 0n, 0n],
      [1n, -1n, 0n, 0n],
      [800n, 800n, -2400n, 800n],
      [9007199254740993n, -9007199254740993n, 100n, -100n],
    ]) {
      const compute = (input: bigint[]) =>
        integerSettlement("M2", risk, { numerators: input, denominator: 2n }, priority);
      const { net, total } = compute(numerators);
      expect(net.reduce((a, b) => a + b, 0n)).toBe(0n);
      expect(net.every((x) => x >= -risk)).toBe(true);
      const opposite = compute(numerators.map((x) => -x));
      if (opposite.scale.denominator === compute(numerators).scale.denominator) {
        expect(opposite.net).toEqual(net.map((x) => -x));
      } else {
        // 三家各付时赢家可叠加，换成一人付时受个人损失档位保护。
        expect(numerators[2]).toBe(-2400n);
        expect(total).toBe(risk);
        expect(opposite.total).toBe(risk < 400n ? 3n * risk : 1200n);
      }
      if (numerators[0] === 1n) expect(total).toBe(1n);
    }
  }
});
it("拒绝不完整、重复余数席和超出持久化整数范围的输入", () => {
  const theory = { numerators: [-100n, 100n], denominator: 1n };
  for (const order of [[1], [1, 1], [0, 2]])
    expect(() => integerSettlement("X1", 100n, theory, { order, start: 0 })).toThrow();
  const large = 1n << 63n;
  expect(() =>
    integerSettlement(
      "X1",
      100n,
      { numerators: [large, -large], denominator: 1n },
      { order: [0, 1], start: 0 },
    ),
  ).toThrow();
});

it("S05 一人赔三家与三家分别付款的比例不同，冲正只能反向原整数", () => {
  const priority = { order: [0, 1, 2, 3], start: 0 };
  const pay = (numerators: bigint[]) =>
    integerSettlement("M2", 100n, { numerators, denominator: 1n }, priority).net;
  expect(pay([400n, 400n, -1200n, 400n])).toEqual([34n, 33n, -100n, 33n]);
  expect(pay([-400n, -400n, 1200n, -400n])).toEqual([-100n, -100n, 300n, -100n]);
});

import { expect, it } from "vitest";
import { deal, pack, pick } from "../src/deck.js";

it.each([
  [2, 34, 24],
  [3, 41, 26],
  [4, 49, 29],
  [5, 56, 31],
] as const)("按 %i 人牌表独立发牌", (n, total, left) => {
  const { hands, deck, first } = deal(n, (max) => max - 1);
  expect(first).toBe(n - 1);
  expect(hands).toHaveLength(n);
  for (const hand of hands) {
    expect(hand).toHaveLength(5);
    expect(hand.filter((c) => c.kind === "defuse")).toHaveLength(1);
    expect(hand.some((c) => c.kind === "bomb")).toBe(false);
  }
  expect(deck).toHaveLength(left);
  expect(deck.filter((c) => c.kind === "bomb")).toHaveLength(n - 1);
  expect(deck.filter((c) => c.kind === "defuse")).toHaveLength(n === 2 ? 1 : 2);
  expect(new Set([...hands.flat(), ...deck].map((c) => c.id)).size).toBe(total);
  expect(pack(n)).toHaveLength(total);
});
it("拒绝非法人数和越界随机数", () => {
  for (const n of [1, 6, 2.5, NaN]) expect(() => pack(n)).toThrow();
  for (const v of [-1, 0.5, 2, Infinity]) expect(() => pick(2, () => v)).toThrow();
});

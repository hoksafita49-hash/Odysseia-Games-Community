import { createWall, deal, draw, faceOf } from "@odysseia/mahjong";
import { expect, it } from "vitest";

it.each([108, 136] as const)("庄家从第二席起发，%i 枚不重不漏", (size) => {
  const wall = createWall(size);
  const { hands, remaining, firstDraw } = deal(wall, 1);
  expect(hands.map((h) => h.length)).toEqual([13, 14, 13, 13]);
  expect(hands[1].slice(0, 4)).toEqual([0, 1, 2, 3]);
  expect(firstDraw).toBe(52);
  expect(remaining).toHaveLength(size - 53);
  expect(new Set([...hands.flat(), ...remaining]).size).toBe(size);
  expect(draw(remaining, "head").tile).toBe(53);
  expect(draw(remaining, "tail").tile).toBe(size - 1);
  expect(wall).toHaveLength(size);
  expect(faceOf(size - 1)).toBe(size / 4 - 1);
  expect(() => deal(wall.with(1, 0), 0)).toThrow();
  expect(() => draw([], "tail")).toThrow();
});

import { shuffleWall } from "@odysseia/mahjong";

it("洗牌只消耗外部无偏整数，越界拒绝", () => {
  const limits: number[] = [];
  expect(
    shuffleWall(108, (n) => {
      limits.push(n);
      return n - 1;
    }),
  ).toEqual(createWall(108));
  expect(limits).toEqual(Array.from({ length: 107 }, (_, i) => 108 - i));
  expect(new Set(shuffleWall(136, () => 0)).size).toBe(136);
  expect(() => shuffleWall(136, (n) => n)).toThrow();
});

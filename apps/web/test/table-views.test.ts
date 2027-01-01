import { expect, it } from "vitest";
import { exchangeable, faceOf, rank, span, squares, tileName } from "../src/table-views.js";

it("滑选沿用起始选择，划回及取消不会扩大范围", () => {
  const hand = [53, 52, 51, 50, 49, 48];
  expect(span(hand, [], 4, 1)).toEqual([52, 51, 50, 49]);
  expect(span(hand, [51, 50, 49], 2, 3)).toEqual([49]);
  expect(span(hand, [49], 0, 5)).toEqual([49, 53, 52, 51, 50, 48]);
  expect(hand.map(rank)).toEqual(["大王", "小王", "2", "2", "2", "2"]);
});
it("红黑翻面只旋转显示，交点标识保持不变", () => {
  const red = squares(false),
    black = squares(true);
  expect(red).toEqual(black.reverse());
  expect(red[0]).toEqual({ label: "a9", index: 81 });
  expect(new Set(red.map((s) => s.label)).size).toBe(90);
});
it("麻将同门换三张保留实体，满三张可取消，拒绝越界选择", () => {
  const h = [0, 1, 2, 3, 36];
  expect(exchangeable(h, [0, 1], 36)).toBe(false);
  expect(exchangeable(h, [0, 1], 4)).toBe(false);
  expect(exchangeable(h, [0, 1], 2)).toBe(true);
  expect(exchangeable(h, [0, 1, 2], 3)).toBe(false);
  expect(exchangeable(h, [0, 1, 2], 1)).toBe(true);
  expect([0, 35, 36, 48, 52, 72, 108, 135].map((t) => tileName(faceOf(t)))).toEqual([
    "1万",
    "9万",
    "1筒",
    "4筒",
    "5筒",
    "1条",
    "东",
    "白",
  ]);
});

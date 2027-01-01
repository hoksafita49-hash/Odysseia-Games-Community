import { expect, test } from "vitest";
import { boardEnd, initialBoard, legal, play } from "../src/board.js";
import { move, position } from "./fixtures.js";

test("初盘 32 子，红黑各 44 着，二层 1920 个节点", () => {
  const b = initialBoard();
  expect(b.filter(Boolean)).toHaveLength(32);
  expect([...legal(b, "black")]).toHaveLength(44);
  const moves = [...legal(b, "red")];
  expect(moves).toHaveLength(44);
  let count = 0;
  for (const m of moves) {
    const next = play(b, "red", m);
    if (!next) throw new Error("合法着被拒");
    count += [...legal(next, "black")].length;
  }
  expect(count).toBe(1920);
});

test("X1 马腿、象眼、炮架及照面", () => {
  const b = initialBoard();
  expect(play(b, "red", move("b0d1"))).toBeNull();
  expect(play(b, "red", move("c0e2"))).toBeTruthy();
  expect(play(b, "red", move("h2h7"))).toBeNull();
  expect(play(b, "red", move("h2h9"))).toBeTruthy();
  expect(play(position("Ke0 Re4 ke9"), "red", move("e4d4"))).toBeNull();
  expect(b).toEqual(initialBoard());
});

test("X1 无应手分将死和困毙，均先于和棋", () => {
  expect(boardEnd(position("ke9 Kd0 Rd8 Rf8 Pe7"), "black")).toBe("stalemate");
  expect(boardEnd(position("ke9 Kd0 Rd8 Rf8 Pe8"), "black")).toBe("checkmate");
  expect(boardEnd(position("ke9 Kd0 Ec0"), "red")).toBe("insufficient");
});
test.each([
  ["Ke0 ke9 Pe4", "e0d0", true],
  ["Ke0 ke9 Pe4", "e0e1", true],
  ["Kd0 ke9", "d0c0", false],
  ["Kd0 ke9 Af0", "f0e1", true],
  ["Kd0 ke9 Af0", "f0g1", false],
  ["Kd0 ke9 Ec4", "c4e6", false],
  ["Kd0 ke9 Ec0 Pd1", "c0e2", false],
  ["Kd0 ke9 Pb4", "b4a4", false],
  ["Kd0 ke9 Pb5", "b5a5", true],
  ["Kd0 ke9 Pb5", "b5b4", false],
  ["Kd0 ke9 Rd1 rd8", "d1e1", false],
  ["Kd0 ke9 cd8 Pd4", "d0e0", false],
  ["Kd0 ke9 cd8 Rd4", "d4a4", true],
  ["Kd0 ke9 cd8 Rd4", "d4d5", false],
  ["Kd0 ke9 Re5", "e5e9", false],
  ["Ke0 ke9 Ce4 pe5 pe6 pe7", "e4e7", false],
])("局面 %s 走 %s 可行性为 %s", (text, notation, ok) => {
  expect(Boolean(play(position(text), "red", move(notation)))).toBe(ok);
});

test("拒绝错方、空起点、原地、出界和非整数", () => {
  const b = initialBoard();
  for (const m of [
    move("h7e7"),
    move("e5e6"),
    move("c0c0"),
    { from: 0, to: 90 },
    { from: 0, to: 0.5 },
  ])
    expect(play(b, "red", m)).toBeNull();
});

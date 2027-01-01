import assert from "node:assert/strict";
import { type Shape, splitFaces } from "@odysseia/mahjong";
import { expect, it } from "vitest";

// 选万 789、筒 123、东。由面子正向拼手牌，不用待测的最小牌递归或顺子判断。
const faces = [6, 7, 8, 9, 10, 11, 27];
const melds = [...faces.map((f) => [f, f, f]), [6, 7, 8], [9, 10, 11]];

function signature(pair: number, groups: number[][]) {
  return [pair, ...groups.map((g) => g.join("-")).sort()].join("/");
}
function actual(shape: Shape) {
  assert.equal(shape.kind, "standard");
  return signature(
    shape.pair,
    shape.groups.map(({ kind, face: f }) => (kind === "sequence" ? [f, f + 1, f + 2] : [f, f, f])),
  );
}
function buildReference() {
  const index = new Map<string, string[]>();
  // 一副已经固定，暗手剩三副一将。面子可重复，但不交换等价位置。
  for (const p of faces)
    for (const [i, a] of melds.entries()) {
      for (const [j, b] of melds.entries()) {
        if (j < i) continue;
        for (const c of melds.slice(j)) {
          const tiles = [p, p, ...a, ...b, ...c].sort((x, y) => x - y);
          if (tiles.some((t, k) => t === tiles[k + 4])) continue;
          const key = tiles.join(",");
          const list = index.get(key) ?? [];
          list.push(signature(p, [a, b, c]));
          index.set(key, list);
        }
      }
    }
  return index;
}

it("固定一副后，枚举跨花色与字牌的 6055 种暗手，逐项比对全部将与面子", () => {
  const reference = buildReference();
  let checked = 0;
  function visit(prefix: number[], start: number) {
    if (prefix.length === 11) {
      const key = prefix.join(",");
      const expected = reference.get(key) ?? [];
      // 反序输入，比较拆法本身，保留重复结果以检出多算。
      const got = splitFaces(prefix.toReversed(), 1, 136).map(actual).sort();
      assert.deepEqual(got, expected.sort(), key);
      checked++;
      return;
    }
    for (let i = start; i < faces.length; i++) {
      const f = faces[i];
      if (f !== undefined && prefix.at(-4) !== f) visit([...prefix, f], i);
    }
  }
  visit([], 0);
  expect(checked).toBe(6055);
  expect(reference.size).toBe(454);
  expect([...reference.values()].filter((list) => list.length > 1)).toHaveLength(8);
});

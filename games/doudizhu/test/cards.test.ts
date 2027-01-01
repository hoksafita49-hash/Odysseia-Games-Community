import { expect, it } from "vitest";
import { beats, classify } from "../src/cards.js";
import { cards } from "./fixtures.js";

it("逐一验证从 3 到 A 的连续主体、最短长度与最大手牌张数", () => {
  const ranks = "3456789TJQKA2";
  for (let start = 0; start < ranks.length; start++) {
    for (let end = start + 1; end <= ranks.length; end++) {
      const sequence = ranks.slice(start, end);
      for (const [copies, min, kind] of [
        [1, 5, "straight"],
        [2, 3, "pairs"],
        [3, 2, "plane"],
      ] as const) {
        if (sequence.length < min) continue;
        const hand = [...sequence].map((c) => c.repeat(copies)).join("");
        const actual = classify(cards(hand));
        if (sequence.includes("2") || hand.length > 20) expect(actual).toBeNull();
        else
          expect(actual).toEqual({
            kind,
            high: end + 2,
            groups: sequence.length,
            size: hand.length,
          });
      }
    }
  }
});

it.each([
  ["3", "single"],
  ["22", "pair"],
  ["AAA", "triple"],
  ["333X", "tripleSingle"],
  ["33322", "triplePair"],
  ["TJQKA", "straight"],
  ["334455", "pairs"],
  ["333444555666", "plane"],
  ["33344455", "planeSingles"],
  ["3334442X", "planeSingles"],
  ["3334445566", "planePairs"],
  ["777788", "fourSingles"],
  ["77778899", "fourPairs"],
  ["2222", "bomb"],
  ["XY", "rocket"],
  ["3334445556667788", "planeSingles"],
])("识别 %s 为 %s，出牌次序无关", (input, kind) => {
  expect(classify(cards(input).reverse())?.kind).toBe(kind);
});

it.each([
  "",
  "34",
  "3344",
  "3456",
  "JQKA2",
  "KKAA22",
  "AAA222",
  "33334445",
  "333444XY",
  "3334445555",
  "333444666777",
  "333444555777",
  "3333XY",
  "33334444",
  "33334556",
  "33345",
])("拒绝 %s", (input) => {
  expect(classify(cards(input))).toBeNull();
});

it("拒绝不存在和重复的实体", () => {
  for (const input of [[52, 52], [0, 0], [54], [-1], [0.5], [NaN]])
    expect(classify(input)).toBeNull();
});

it.each([
  ["3334445566", "77788899JJ", true],
  ["777788", "9999JJ", true],
  ["777788", "9999JJQQ", false],
  ["3332", "4443", true],
  ["34567", "456789", false],
  ["TJQKA", "TJQKA", false],
  ["34567", "3333", true],
  ["3333", "4444", true],
  ["2222", "XY", true],
  ["XY", "2222", false],
  ["33344455", "44455566", true],
  ["33344455", "444555666789", false],
] as const)("桌面 %s，跟出 %s，应为 %s", (previous, next, expected) => {
  const a = classify(cards(previous)),
    b = classify(cards(next));
  if (!a || !b) throw new Error("判例牌型非法");
  expect(beats(b, a)).toBe(expected);
});

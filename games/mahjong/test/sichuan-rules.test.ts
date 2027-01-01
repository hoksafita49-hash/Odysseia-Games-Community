import type { Hand } from "@odysseia/mahjong";
import { expect, it } from "vitest";
import { sichuanRules } from "../src/sichuan/index.js";

const { autoDiscard, defaultMissing, defaultSwap, score, classify } = sichuanRules;

function hand(w: string, p = "", b = ""): Hand {
  const concealed = [w, p, b].flatMap((digits, s) =>
    [...digits].sort().map((digit, i, a) => (9 * s + Number(digit) - 1) * 4 + i - a.indexOf(digit)),
  );
  return { concealed, melds: [] };
}
it("超时取最少够三张的门，清缺后再摸缺门也必须先打", () => {
  const h = hand("9", "112", "123456789").concealed;
  expect(defaultSwap(h)).toEqual([36, 37, 40]);
  expect(defaultMissing(h)).toBe(0);
  expect(defaultMissing([1, 2])).toBe(1);
  expect(autoDiscard(h, 0, 36)).toBe(32);
  expect(autoDiscard([1, 0, 2, 3], 2, null)).toBe(1);
  expect(autoDiscard([1, 0, 2, 3], 2, 0)).toBe(0);
});
it("龙七对四归二，缺门禁胡，原番保留并封顶", () => {
  const h = hand("11115566", "778899");
  expect(score(h, 2, "discard")).toEqual({ base: "七对", bonuses: { 根: 1 }, fan: 3, weight: 8 });
  expect(score(h, 0, "self")).toBeNull();
  expect(score(h, 2, "afterKongSelf")).toMatchObject({
    fan: 5,
    weight: 8,
    bonuses: { 自摸: 1, 杠上花: 1 },
  });
  expect(score(hand("11223344556677"), 1, "discard")?.base).toBe("七对");
});
it("多拆法按封顶前最高番，带幺九逐副检查", () => {
  expect(score(hand("11122233388899"), 2, "rob")).toMatchObject({
    base: "对对胡",
    fan: 4,
    bonuses: { 清一色: 2, 抢杠胡: 1 },
  });
  expect(score(hand("12378911", "123789"), 2, "afterKongDiscard")?.bonuses).toEqual({
    带幺九: 2,
    杠上炮: 1,
  });
  expect(score(hand("12345677", "111234"), 2, "discard")?.weight).toBe(1);
});
it("四副金钩钓、将对与暗杠根叠加，不重复计根", () => {
  const h: Hand = {
    concealed: [40, 41],
    melds: [
      { kind: "concealedKong", tiles: [4, 5, 6, 7] },
      ...[16, 28, 52].map((t) => ({ kind: "pong" as const, tiles: [t, t + 1, t + 2] })),
    ],
  };
  expect(score(h, 2, "discard")).toEqual({
    base: "对对胡",
    bonuses: { 根: 1, 金钩钓: 1, 将对: 2 },
    fan: 5,
    weight: 8,
  });
});
it("查叫区分花猪、未听、听牌及本人已占四张的假听", () => {
  expect(classify(hand("135789", "135789", "1"), 2)).toBe("pig");
  expect(classify(hand("1245789", "124578"), 2)).toBe("cold");
  expect(classify(hand("1234567", "234678"), 2)).toBe(1);
  expect(classify(hand("11115566", "77889"), 2)).toBe(8);
  expect(
    classify(
      {
        concealed: [3],
        melds: [0, 4, 8, 12].map((t) => ({ kind: "pong", tiles: [t, t + 1, t + 2] })),
      },
      2,
    ),
  ).toBe("cold");
});

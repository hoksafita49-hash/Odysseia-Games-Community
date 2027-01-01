import { scoreStandard, type Tile } from "@odysseia/mahjong";
import { expect, it } from "vitest";

function hand(...faces: number[]) {
  const concealed: Tile[] = [];
  for (const f of faces)
    concealed.push(4 * f + concealed.filter((t) => Math.floor(t / 4) === f).length);
  return { concealed, melds: [] };
}
it("清七对海底自摸保留六番来源，截五番", () => {
  expect(scoreStandard(hand(0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6), "self", true)).toEqual({
    pattern: "七对",
    fan: { 七对: 2, 清一色: 2, 自摸: 1, 海底: 1 },
    total: 6,
    capped: 5,
    weight: 32,
  });
});
it("混一色、字一色、碰碰胡和特殊来源按类别互斥", () => {
  const honors = hand(27, 27, 27, 28, 28, 28, 29, 29, 29, 30, 30, 30, 31, 31);
  expect(scoreStandard(honors, "rob", false)?.fan).toEqual({ 碰碰胡: 1, 字一色: 3, 抢杠: 1 });
  const mixed = hand(0, 1, 2, 3, 4, 5, 6, 7, 8, 27, 27, 27, 31, 31);
  expect(scoreStandard(mixed, "kongDiscard", true)?.fan).toEqual({
    普通: 0,
    混一色: 1,
    杠上炮: 1,
    河底: 1,
  });
  const open = {
    concealed: hand(0, 0, 0, 3, 3, 3, 4, 4, 4, 5, 5).concealed,
    melds: [{ kind: "chi" as const, tiles: [36, 40, 44] }],
  };
  expect(scoreStandard(open, "kongDraw", true)?.fan).toEqual({
    普通: 0,
    自摸: 1,
    杠上花: 1,
    海底: 1,
  });
  expect(scoreStandard(open, "discard", false)?.weight).toBe(1);
});

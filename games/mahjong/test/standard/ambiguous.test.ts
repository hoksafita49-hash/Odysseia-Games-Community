import { scoreStandard, winningShapes } from "@odysseia/mahjong";
import { expect, it } from "vitest";

it("11122233344455 万先能拆顺，仍应选后面的清一色碰碰胡", () => {
  const concealed = [0, 1, 2, 4, 5, 6, 8, 9, 10, 12, 13, 14, 16, 17];
  for (const tiles of [concealed, concealed.toReversed()]) {
    const hand = { concealed: tiles, melds: [] };
    const shapes = winningShapes(hand, 136);
    expect(shapes).toContainEqual({
      kind: "standard",
      pair: 1,
      groups: [
        { kind: "triplet", face: 0 },
        { kind: "sequence", face: 1 },
        { kind: "sequence", face: 2 },
        { kind: "sequence", face: 2 },
      ],
    });
    expect(shapes).toContainEqual({
      kind: "standard",
      pair: 4,
      groups: [0, 1, 2, 3].map((face) => ({ kind: "triplet", face })),
    });
    expect(scoreStandard(hand, "discard", false)).toEqual({
      pattern: "碰碰胡",
      fan: { 碰碰胡: 1, 清一色: 2 },
      total: 3,
      capped: 3,
      weight: 8,
    });
  }
});

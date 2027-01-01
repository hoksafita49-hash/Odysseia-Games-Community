// 对照 standard/fixture 的 discard、double 与 added，以及四川 reviewDeal 的本人和公开字段。
import type { MahjongView, ResponseOption } from "../src/table-views.js";
export function projectionSample(scene: string, busy: boolean): MahjongView | undefined {
  const standard: MahjongView = {
    gameId: "claim",
    stage: "response",
    version: 2,
    seconds: 6,
    actor: null,
    busy,
    variant: "大众麻将",
    remaining: 83,
    counts: [13, 13, 13, 13],
    river: [{ seat: 0, face: 2 }],
    offer: { kind: "discard", source: 0, face: 2 },
    mine: null,
  };
  function claim(concealed: number[], choices: ResponseOption[]): MahjongView {
    return {
      ...standard,
      mine: {
        hand: { concealed },
        actions: [
          { kind: "respond", choice: { kind: "pass" } },
          ...choices.map((choice) => ({ kind: "respond" as const, choice })),
        ],
      },
    };
  }
  switch (scene) {
    case "三种吃法":
      return claim(
        [0, 1, 4, 5, 12, 13, 16, 17, 36, 40, 44, 72, 80],
        [
          [0, 4],
          [0, 5],
          [1, 4],
          [1, 5],
          [4, 12],
          [4, 13],
          [5, 12],
          [5, 13],
          [12, 16],
          [12, 17],
          [13, 16],
          [13, 17],
        ].map((tiles) => ({ kind: "chi", tiles })),
      );
    case "同面吃牌":
      return claim(
        [0, 1, 4, 5, 20, 21, 22, 23, 36, 37, 38, 39, 49],
        [
          [0, 4],
          [0, 5],
          [1, 4],
          [1, 5],
        ].map((tiles) => ({ kind: "chi", tiles })),
      );
    case "同面碰牌":
      return claim(
        [9, 10, 11, 7, 24, 25, 26, 27, 40, 41, 42, 43, 50],
        [
          { kind: "openKong", tiles: [9, 10, 11] },
          ...[
            [9, 10],
            [9, 11],
            [10, 11],
          ].map((tiles) => ({ kind: "pong" as const, tiles })),
        ],
      );
    case "补杠观战":
      return {
        ...standard,
        version: 12,
        remaining: 79,
        counts: [13, 11, 13, 13],
        offer: { kind: "rob", source: 1, face: 2 },
        river: [
          { seat: 0, face: 2, takenBy: 1 },
          { seat: 1, face: 27 },
          { seat: 2, face: 11 },
          { seat: 3, face: 11 },
          { seat: 0, face: 11 },
        ],
        melds: [[], [{ kind: "pong", faces: [2, 2, 2] }], [], []],
      };
    case "一炮双响":
      return {
        ...standard,
        version: 3,
        stage: "end",
        seconds: null,
        offer: null,
        result: { winners: [1, 2] },
      };
    case "定缺":
    case "已定缺":
      return {
        ...standard,
        gameId: "sc",
        stage: "declare",
        variant: "四川麻将",
        seconds: 10,
        offer: null,
        river: [],
        direction: 1,
        remaining: 55,
        counts: [14, 13, 13, 13],
        mine: {
          hand: { concealed: [0, 1, 2, 4, 5, 6, 8, 9, 10, 12, 13, 16, 17, 18] },
          sent: [36, 37, 38],
          received: [16, 17, 18],
          suits: [0, 1, 2],
          locked: scene === "已定缺" ? 0 : null,
        },
      };
    case "血战继续":
      return {
        ...standard,
        gameId: "sc",
        variant: "四川麻将",
        stage: "turn",
        version: 4,
        offer: null,
        direction: 1,
        remaining: 54,
        river: [],
        actor: 1,
        counts: [14, 14, 13, 13],
        missing: [2, 2, 2, 2],
        batches: [{ wins: [{ seat: 0 }] }],
      };
  }
  return undefined;
}

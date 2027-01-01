import type { FenghuoOption, FenghuoRole, FenghuoView } from "@odysseia/fenghuo-sanguo/protocol";
import { fenghuoVersion } from "../src/fenghuo/frame.js";
import { heroes, type PlayingCard, title } from "../src/fenghuo/guide.js";

export function mockOption(
  type: FenghuoOption["type"],
  label: string,
  fields: Partial<FenghuoOption> = {},
): FenghuoOption {
  return {
    type,
    key: label,
    label,
    ids: [],
    targets: [],
    minCards: 0,
    maxCards: 0,
    minTargets: 0,
    maxTargets: 0,
    ...fields,
  };
}
// 仅用于牌桌布局回归。示例花色点数不进引擎，所有测试操作只写入页面内存。
export function mockView(seats: 5 | 8, stress = false): FenghuoView {
  const heroIds =
    seats === 5
      ? ["H17", "H14", "H01", "H39", "H32"]
      : ["H17", "H38", "H14", "H16", "H01", "H39", "H32", "H29"];
  const lord = heroIds.indexOf("H01");
  if (stress) {
    heroIds[lord] = "H48";
    heroIds[1] = "H44";
    heroIds[seats - 1] = "H42";
  }
  const me: FenghuoRole = "R02";
  const hand: PlayingCard[] = [
    { id: "a", artId: "C01", rank: 7, suit: "spade" },
    { id: "b", artId: "C04", rank: 5, suit: "diamond" },
    { id: "c", artId: "C05", rank: 3, suit: "heart" },
    { id: "d", artId: "C12", rank: 2, suit: "heart" },
    { id: "e", artId: "C18", rank: 12, suit: "club" },
    { id: "f", artId: "C22", rank: 1, suit: "club" },
  ];
  if (stress)
    for (let i = 0; i < 15; i++)
      hand.push({
        id: `wide${i}`,
        artId: i % 2 ? "C28" : "C24",
        rank: 1 + (i % 13),
        suit: "spade",
      });
  const actions: FenghuoOption[] = [
    mockOption("play", "杀", {
      face: "C01",
      ids: ["a"],
      minCards: 1,
      maxCards: 1,
      targets: [1, seats - 1],
      minTargets: 1,
      maxTargets: 1,
    }),
    mockOption("skill", "龙胆 · 杀", {
      face: "C01",
      skill: "龙胆",
      ids: ["b"],
      minCards: 1,
      maxCards: 1,
      targets: [1, seats - 1],
      minTargets: 1,
      maxTargets: 1,
    }),
    mockOption("play", "桃", { face: "C05", ids: ["c"], minCards: 1, maxCards: 1 }),
    mockOption("play", "火攻", {
      face: "C12",
      ids: ["d"],
      minCards: 1,
      maxCards: 1,
      targets: [0, 1, 2, 3, 4],
      minTargets: 1,
      maxTargets: 1,
    }),
    mockOption("play", "诸葛连弩", { face: "C22", ids: ["f"], minCards: 1, maxCards: 1 }),
    mockOption("end", "结束回合"),
  ];
  return {
    gameId: "layout",
    ruleVersion: fenghuoVersion,
    seats,
    scene: seats === 5 ? "S01" : "S02",
    lord,
    round: 3,
    turn: 0,
    stage: "play",
    phase: "play",
    actor: 0,
    deadline: 40000,
    baseVersion: 11,
    players: heroIds.map((hero, seat) => {
      const maxHp = (heroes.get(hero)?.baseHp ?? 0) + Number(seat === lord);
      return {
        seat,
        hero,
        role: seat === lord ? "R01" : seat === 0 ? me : null,
        hp: maxHp - Number(seat === lord || hero === "H14" || seat === 0),
        maxHp,
        count: seat === 0 ? hand.length : 4,
        dead: false,
        left: false,
        offline: false,
        chained: hero === "H14",
        flipped: false,
        dying: false,
        range: 1,
        distance: Math.min(seat, seats - seat),
        equipment: [],
        judgments: [],
        marks: [],
      };
    }),
    prompt: "赵云的出牌阶段",
    source: 0,
    target: 0,
    face: null,
    table: [
      { id: "t1", artId: "C01", rank: 9, suit: "club" },
      { id: "t2", artId: "C04", rank: 10, suit: "heart" },
    ],
    remaining: seats === 5 ? 94 : 82,
    discardCount: 44,
    logs: [
      `${title(heroIds[lord] ?? null)}的主公身份已公开。`,
      "关羽进入连环状态。",
      "赵云进入出牌阶段。",
    ],
    self: { seat: 0, role: me, hand, candidates: [], selected: null, privateCards: [], actions },
    result: null,
  };
}

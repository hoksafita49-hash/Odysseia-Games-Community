import type { Card } from "./deck.js";

// 日志只保存洗牌抽值。实体底表变化时必须换版，旧局不能按新牌重演。
export const deckSource = "FH-160-A1" as const;
export const fenghuoVersion = `fenghuo-${deckSource}` as const;
export type FenghuoInput = {
  gameId: string;
  ruleVersion: typeof fenghuoVersion;
  seats: 5 | 8;
};
export type FenghuoRole = "R01" | "R02" | "R03" | "R04";
export type FenghuoWinner = "lord" | "rebel" | "spy";
export type FenghuoResult = FenghuoInput & {
  winner: FenghuoWinner | null;
  reason: string;
  players: {
    seat: number;
    role: FenghuoRole;
    hero: string | null;
    dead: boolean;
    left: boolean;
    won: boolean | null;
  }[];
};

export type FenghuoAction = {
  type: "choose" | "play" | "skill" | "respond" | "pass" | "end" | "discard" | "recast" | "order";
  key: string;
  cards: string[];
  targets: number[];
  /** 仅观星，按 cards 的顺序，前 split 张放回顶端，其余放到底部。 */
  split?: number;
};

/** 同一窗口内 key 唯一。客户端按给定范围选牌、选人，提交时只带动作字段。 */
export type FenghuoOption = Pick<FenghuoAction, "type" | "key"> & {
  label: string;
  hero?: string;
  face?: string;
  skill?: string;
  ids: string[];
  minCards: number;
  maxCards: number;
  targets: number[];
  minTargets: number;
  maxTargets: number;
  /** 借刀等两目标有关联的效果，只能选择其中一个有序对。 */
  pairs?: [number, number][];
};

export type FenghuoPlayer = {
  seat: number;
  role: FenghuoRole | null;
  hero: string | null;
  hp: number;
  maxHp: number;
  count: number;
  dead: boolean;
  left: boolean;
  offline: boolean;
  chained: boolean;
  flipped: boolean;
  dying: boolean;
  range: number;
  distance: number | null;
  equipment: Card[];
  judgments: Card[];
  marks: string[];
};

export type FenghuoPhase = "prepare" | "judge" | "draw" | "play" | "discard" | "finish";
export type FenghuoStage =
  "lord" | "choose" | "play" | "respond" | "counter" | "rescue" | "discard" | "skill" | "end";

export type FenghuoView = FenghuoInput & {
  scene: "S01" | "S02" | "S03" | "S04" | "S05";
  lord: number;
  round: number;
  turn: number | null;
  stage: FenghuoStage;
  phase: FenghuoPhase | null;
  actor: number | null;
  deadline: number | null;
  baseVersion: number | null;
  players: FenghuoPlayer[];
  prompt: string;
  source: number | null;
  target: number | null;
  face: string | null;
  table: Card[];
  remaining: number;
  discardCount: number;
  logs: string[];
  self: {
    seat: number;
    role: FenghuoRole;
    hand: Card[];
    candidates: string[];
    selected: string | null;
    privateCards: Card[];
    actions: FenghuoOption[];
  } | null;
  result: FenghuoResult | null;
};

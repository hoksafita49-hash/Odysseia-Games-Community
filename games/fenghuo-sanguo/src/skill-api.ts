import type { Card } from "./deck.js";
import type {
  FenghuoAction,
  FenghuoOption,
  FenghuoPhase,
  FenghuoRole,
  FenghuoStage,
} from "./protocol.js";

export type Hero = {
  seat: number;
  role: FenghuoRole;
  hero: string | null;
  hp: number;
  maxHp: number;
  dead: boolean;
  left: boolean;
  offline: boolean;
  chained: boolean;
  flipped: boolean;
  disabled: boolean;
  hand: Card[];
  equipment: Card[];
  judgments: Card[];
  wounds: Card[];
  candidates: string[];
  /** 每一自然回合清空所有人的 flags。裸衣=1、天义=1/-1、双雄=1(红)/-1(黑，指判定牌)、用杀=1。 */
  flags: Record<string, number>;
  /** 每局生效的限定技，发动后在此加入技能名。 */
  spent: string[];
};

export type Request = {
  stage: Exclude<FenghuoStage, "end">;
  prompt: string;
  actor: number | null;
  source: number | null;
  target: number | null;
  face: string | null;
  table: Card[];
  menus: { seat: number; options: FenghuoOption[]; privateCards: Card[] }[];
  ms: number;
};
export type Answer = { seat: number; action: FenghuoAction; timedOut: boolean; elapsed: number };
export type Flow<T = void> = Generator<Request, T, Answer[]>;

/** option 默认无须选牌、选人。提供 ids/targets 时各默认选一。 */
export function option(
  type: FenghuoOption["type"],
  key: string,
  label: string,
  fields: Partial<Omit<FenghuoOption, "type" | "key" | "label">> = {},
): FenghuoOption {
  const c = fields.ids?.length ? 1 : 0;
  const t = fields.targets?.length ? 1 : 0;
  return {
    type,
    key,
    label,
    ids: [],
    targets: [],
    minCards: c,
    maxCards: c,
    minTargets: t,
    maxTargets: t,
    ...fields,
  };
}

export interface SkillApi {
  /** 只通过 API 跨区移牌。英雄的 flags、spent、flipped、chained 可直接读写。 */
  players: Hero[];
  turn: Hero;
  phase: FenghuoPhase;
  lord: Hero;
  skip: Partial<Record<FenghuoPhase, boolean>>;
  living(from?: Hero): Hero[];
  at(seat: number): Hero;
  has(p: Hero, skill: string): boolean;
  female(p: Hero): boolean;
  faction(p: Hero): string;
  card(id: string): Card;
  suit(p: Hero, card: Card): Card["suit"];
  red(p: Hero, card: Card): boolean;
  weapon(p: Hero): Card | undefined;
  range(p: Hero): number;
  distance(p: Hero, target: Hero): number;
  canSlash(p: Hero, target: Hero, ignoreDistance?: boolean): boolean;
  log(message: string): void;
  /** 可选时自动加放弃，超时返回 null。强制时超时按第一项及其最少选项。 */
  ask(
    p: Hero,
    prompt: string,
    options: FenghuoOption[],
    optional: boolean,
    privateCards?: Card[],
  ): Flow<FenghuoAction | null>;
  confirm(p: Hero, skill: string): Flow<boolean>;
  draw(p: Hero, count: number): void;
  heal(p: Hero, count: number): void;
  loseHp(p: Hero, count: number): Flow;
  loseMaxHp(p: Hero): Flow;
  damage(source: Hero | null, target: Hero, count: number): Flow;
  discard(p: Hero, ids: string[]): Flow;
  forceDiscard(p: Hero, count: number, handOnly?: boolean): Flow;
  give(p: Hero, target: Hero, ids: string[]): Flow;
  randomHand(p: Hero): Card;
  equip(p: Hero, card: Card): Flow;
  /** 从牌堆顶抽出，进入临时区，后续按需要 receive / putBack / drop。 */
  take(count: number): Card[];
  receive(p: Hero, cards: Card[]): void;
  putBack(top: Card[], bottom: Card[]): void;
  drop(cards: Card[]): void;
  /** 判定后自动处理判定牌，keep=true 时给本人。 */
  judge(p: Hero, reason: string, keep?: boolean | "black"): Flow<Card>;
  duel(source: Hero, target: Hero): Flow;
  slash(source: Hero, target: Hero): Flow;
  /** 在限定目标中要求其使用实体或转化杀，未出返回 false。 */
  requestSlash(p: Hero, targets: Hero[], prompt: string): Flow<boolean>;
  /** 发起方与目标依次私选手牌，公开后双方弃牌，严格大于才赢。 */
  compare(source: Hero, target: Hero): Flow<boolean>;
}

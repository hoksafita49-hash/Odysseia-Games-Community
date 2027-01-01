import { isSeat } from "@odysseia/game-sdk";
import { cardFaces, roster } from "./catalog.js";
import { type Card, deck } from "./deck.js";
import type {
  FenghuoInput,
  FenghuoPhase,
  FenghuoResult,
  FenghuoRole,
  FenghuoView,
  FenghuoWinner,
} from "./protocol.js";
import type { Hero } from "./skill-api.js";
import { trial } from "./trial.js";

export type PickIndex = (bound: number) => number;

export type Board = FenghuoInput & {
  players: Hero[];
  lord: number;
  scene: FenghuoView["scene"];
  version: number;
  turn: number;
  round: number;
  phase: FenghuoPhase | null;
  skip: Partial<Record<FenghuoPhase, boolean>>;
  playMs: number;
  pile: Card[];
  processing: Card[];
  discard: Card[];
  /** 转化延时牌的效果独立于实体，离开判定区即清除。 */
  converted: Record<string, string>;
  logs: string[];
  result: FenghuoResult | null;
};

export function need<T>(value: T | null | undefined): T {
  if (value == null) throw new Error("烽火三国对局状态不完整");
  return value;
}

const heroes = new Map<string, (typeof roster)[number]>(roster.map((h) => [h.artId, h]));
const faces = new Map<string, (typeof cardFaces)[number]>(cardFaces.map((c) => [c.artId, c]));
const physical = new Map<string, Card>(deck.map((c) => [c.id, c]));
export const heroOf = (p: Hero) => need(heroes.get(need(p.hero)));
export const faceOf = (id: string) => need(faces.get(id));
export const physicalCard = (id: string) => need(physical.get(id));
export const isSlash = (face: string) => ["C01", "C02", "C03"].includes(face);
export const isRed = (suit: Card["suit"]) => suit === "diamond" || suit === "heart";
export const label = (p: Hero) => (p.hero ? heroOf(p).name : `${p.seat + 1} 号位`);

export function has(p: Hero, skill: string): boolean {
  return (
    !p.dead &&
    !p.disabled &&
    !!p.hero &&
    !p.spent.includes(skill) &&
    heroOf(p).skills.some((s) => s.name === skill && (!s.lordOnly || p.role === "R01"))
  );
}

export function equipAt(p: Hero, slot: string): Card | undefined {
  return p.equipment.find((c) => faceOf(c.artId).subtype === slot);
}

export function attackRange(p: Hero): number {
  const weapon = equipAt(p, "武器");
  if (!weapon) return 1;
  const face = faceOf(weapon.artId);
  return "range" in face ? face.range : 1;
}

export function distance(b: Board, p: Hero, q: Hero, cost: readonly string[] = []) {
  const horse = equipAt(p, "进攻马");
  if (p.seat === q.seat) return 0;
  const active = b.players.filter((x) => !x.dead);
  const delta = Math.abs(active.indexOf(p) - active.indexOf(q));
  return Math.max(
    1,
    Math.min(delta, active.length - delta) -
      Number(has(p, "马术")) -
      Number(!!horse && !cost.includes(horse.id)) +
      Number(!!equipAt(q, "防御马")),
  );
}

export function shuffle<T>(values: readonly T[], random: PickIndex): T[] {
  const cards = values.slice();
  for (let i = cards.length - 1; i > 0; i--) {
    const j = random(i + 1);
    const last = need(cards[i]);
    cards[i] = need(cards[j]);
    cards[j] = last;
  }
  return cards;
}

export function createBoard(input: FenghuoInput, random: PickIndex): Board {
  const roles: FenghuoRole[] = ["R01", "R02", "R03", "R03", "R04"];
  if (input.seats === 8) roles.push("R02", "R03", "R03");
  const players: Hero[] = shuffle(roles, random).map((role, seat) => ({
    seat,
    role,
    hero: null,
    hp: 0,
    maxHp: 0,
    dead: false,
    left: false,
    offline: false,
    chained: false,
    flipped: false,
    disabled: false,
    hand: [],
    equipment: [],
    judgments: [],
    wounds: [],
    candidates: [],
    flags: {},
    spent: [],
  }));
  const lord = need(players.find((p) => p.role === "R01"));
  const scenes = ["S01", "S02", "S03", "S04", "S05"] as const;
  const scene = need(scenes[random(scenes.length)]);
  const extras = shuffle(
    roster.filter((h) => !trial.lordPool.some((k) => k === h.artId)),
    random,
  );
  lord.candidates = [...trial.lordPool, ...extras.slice(0, trial.lordExtra).map((h) => h.artId)];
  return {
    ...input,
    players,
    lord: lord.seat,
    scene,
    turn: lord.seat,
    round: 0,
    phase: null,
    version: 1,
    skip: {},
    playMs: 0,
    pile: shuffle(deck, random).map((c) => ({ ...c })),
    processing: [],
    discard: [],
    converted: {},
    logs: ["身份已分配，请主公先选将。"],
    result: null,
  };
}

export function note(b: Board, text: string) {
  b.logs.push(text);
  if (b.logs.length > 40) b.logs.shift();
}

export function settle(b: Board, winner: FenghuoWinner | null, reason: string) {
  if (b.result) return;
  const camp = (role: FenghuoRole) => (role === "R04" ? "spy" : role === "R03" ? "rebel" : "lord");
  b.result = {
    gameId: b.gameId,
    ruleVersion: b.ruleVersion,
    seats: b.seats,
    winner,
    reason,
    players: b.players.map(({ seat, role, hero, dead, left }) => ({
      seat,
      role,
      hero,
      dead,
      left,
      won: winner === null ? null : camp(role) === winner,
    })),
  };
  note(b, reason);
  b.discard.push(...b.processing.splice(0));
}

export function victory(b: Board) {
  const living = b.players.filter((p) => !p.dead);
  if (!living.length) settle(b, null, "无人存活，本局中止。");
  else if (need(b.players[b.lord]).dead) {
    if (living.length === 1 && living[0]?.role === "R04")
      settle(b, "spy", "主公阵亡，仅内奸存活。");
    else settle(b, "rebel", "主公阵亡，反贼获胜。");
  } else if (living.every((p) => p.role === "R01" || p.role === "R02")) {
    settle(b, "lord", "反贼与内奸全部阵亡，主公与忠臣获胜。");
  }
}

/** 每个处理中的虚拟牌只引用 ID，实体仍在其唯一所属区域。 */
export function checkCards(b: Board) {
  const all = [...b.pile, ...b.processing, ...b.discard];
  for (const p of b.players) {
    if (
      !isSeat(p.seat, b.seats) ||
      new Set(p.equipment.map((c) => faceOf(c.artId).subtype)).size !== p.equipment.length
    )
      throw new Error("烽火三国席位或装备重复");
    all.push(...p.hand, ...p.equipment, ...p.judgments, ...p.wounds);
  }
  if (
    all.length !== 160 ||
    new Set(all.map((c) => c.id)).size !== 160 ||
    all.some((c) => {
      const original = physical.get(c.id);
      return (
        !original ||
        original.artId !== c.artId ||
        original.rank !== c.rank ||
        original.suit !== c.suit
      );
    })
  )
    throw new Error("烽火三国实体牌有缺失、重复或变更");
}

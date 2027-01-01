// 展示层只取各自投影中需要的字段。动作意图交给上层核验，组件不推导服务端裁决。
export interface WindowInfo {
  gameId: string;
  seconds: number | null;
  busy: boolean;
  seats?: readonly { name: string; avatar?: string; offline?: boolean }[];
  viewerSeat?: number;
  // 仅限上游脱敏的本机偏好命名空间。
  preferenceKey?: string;
  duration?: number;
}
export type Bid = "call" | "rob" | "double";
export type DAction =
  { type: Bid; yes: boolean } | { type: "play"; cards: number[] } | { type: "pass" };
export type DSeatAction = "call" | "noCall" | "rob" | "noRob" | "double" | "noDouble" | "pass";
export const d1Actions: Record<DSeatAction, string> = {
  call: "叫地主",
  noCall: "不叫",
  rob: "抢地主",
  noRob: "不抢",
  double: "加倍",
  noDouble: "不加倍",
  pass: "不要",
};
export type DView = WindowInfo & {
  // 只含已公开的本席动作。加倍决定要等全桌揭晓。
  seatActions?: readonly (DSeatAction | null)[];
  // 与本版手牌同时投影的全桌已出实体。缺失时不能由上一手补全。
  played?: readonly number[];
  // 仅本局新版本确认的单次动效，初始帧、恢复和补帧不提供。
  effect?: "deal" | "bomb" | "rocket" | "plane" | "spring";
  version: number;
  phase: Bid | "play" | "finished" | "review";
  actor: number | null;
  landlord: number | null;
  bottom: number[] | null;
  counts: number[];
  table: { seat: number; cards: readonly number[] } | null;
  multipliers: { farmer: number; raw: number; capped: number }[];
  self: null | { seat: number; hand: number[]; choice: boolean | null };
};
export function rank(c: number) {
  if (c === 53) return "大王";
  if (c === 52) return "小王";
  return ["3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A", "2"][Math.floor(c / 4)];
}
export function span(hand: number[], chosen: number[], start: number, end: number) {
  const row = hand.slice(Math.min(start, end), Math.max(start, end) + 1);
  return chosen.includes(hand[start] ?? -1)
    ? chosen.filter((c) => !row.includes(c))
    : [...new Set([...chosen, ...row])];
}
export type Color = "red" | "black";
export type ChessAction =
  | { type: "move"; from: string; to: string }
  | { type: "reply"; requestId: number; accept: boolean }
  | { type: "resign" | "offerDraw" | "requestUndo" };
export type ChessView = WindowInfo & {
  red: number;
  seat?: number;
  turn: Color;
  check: boolean;
  clocks: Record<Color, number>;
  board: readonly ({ kind: "K" | "A" | "E" | "H" | "R" | "C" | "P"; color: Color } | null)[];
  legal?: { from: string; to: string }[];
  pending?: { kind: "draw" | "undo"; id: number; by: Color; expires: number } | null;
  // 同一逻辑时钟。缺少当前时间时不开放申请答复。
  now?: number;
  ruling?: { type: "review" | "change" } | null;
  result: { winner: number | null; reason?: string } | null;
  line: readonly { from: string; to: string }[];
};
export function squares(black: boolean) {
  return Array.from({ length: 90 }, (_, i) => {
    const index = black
      ? Math.floor(i / 9) * 9 + 8 - (i % 9)
      : (9 - Math.floor(i / 9)) * 9 + (i % 9);
    return { index, label: String.fromCharCode(97 + (index % 9)) + Math.floor(index / 9) };
  });
}
export type ResponseOption =
  { kind: "pass" | "win" } | { kind: "pong" | "chi" | "openKong"; tiles: readonly number[] };
export type TileMove =
  | { kind: "respond"; choice: ResponseOption }
  | { kind: "discard" | "addedKong" | "concealedKong"; tile: number }
  | { kind: "self" };
export type Suit = 0 | 1 | 2;
export type MAction =
  TileMove | { kind: "swap"; tiles: number[] } | { kind: "missing"; suit: Suit };
export type MahjongView = WindowInfo & {
  version: number;
  variant: "大众麻将" | "四川麻将";
  dealer?: number;
  stage: "turn" | "exchange" | "declare" | "response" | "end";
  actor: number | null;
  remaining: number;
  counts: number[];
  river: { seat: number; face: number; takenBy?: number | null; taken?: boolean }[];
  melds?: readonly (readonly (
    | { kind: "concealedKong" }
    | { kind: "chi" | "pong" | "openKong" | "addedKong"; faces: readonly number[] }
  )[])[];
  result?: { winners: readonly number[] } | null;
  missing?: readonly Suit[] | null;
  direction?: 1 | 2 | 3 | null;
  batches?: readonly {
    kind?: "self" | "discard" | "rob";
    wins: readonly { seat: number }[];
  }[];
  offer: { kind: "discard" | "rob"; face: number; source: number } | null;
  mine: null | {
    hand: { concealed: number[] };
    locked?: ResponseOption | number[] | Suit | null;
    drawn?: number | null;
    actions?: TileMove[];
    responses?: ResponseOption[];
    suits?: readonly Suit[];
    sent?: readonly number[];
    received?: readonly number[];
    passed?: boolean;
  };
};
export const suits = ["万", "筒", "条"] as const;
export const faceOf = (tile: number) => Math.floor(tile / 4);
export const suitOf = (tile: number) => Math.floor(faceOf(tile) / 9);
// 两款投影分别下发 actions 和 responses。兼容旧局只给“过”的空窗，不据此催促操作。
export function mahjongResponses({ stage, variant, mine }: MahjongView) {
  if (stage !== "response" || !mine || mine.locked != null) return [];
  const moves: TileMove[] = mine.responses
    ? mine.responses.map((choice) => ({ kind: "respond", choice }))
    : (mine.actions ?? []);
  const claims = moves.filter((a) => {
    if (a.kind !== "respond") return false;
    const c = a.choice;
    if (c.kind === "chi" && variant === "四川麻将") return false;
    if (!("tiles" in c)) return true;
    return (
      c.tiles.length === (c.kind === "openKong" ? 3 : 2) &&
      new Set(c.tiles).size === c.tiles.length &&
      c.tiles.every((t) => mine.hand.concealed.includes(t))
    );
  });
  return claims.some((a) => a.kind === "respond" && a.choice.kind !== "pass") ? claims : [];
}
export function tileName(face: number) {
  if (face >= 27) return "东南西北中发白"[face - 27] ?? "";
  return String((face % 9) + 1) + suits[Math.floor(face / 9)];
}
export function exchangeable(hand: number[], selected: number[], id: number) {
  return (
    hand.includes(id) &&
    (selected.includes(id) ||
      (selected.length < 3 && selected.every((x) => suitOf(x) === suitOf(id))))
  );
}

// 只比较决定意图的字段。相同牌面可有多个实体，不能按按钮文字或下标匹配。
export function optionKey(a: MAction): string {
  if (a.kind === "missing") return `missing:${a.suit}`;
  if ("tile" in a) return `${a.kind}:${a.tile}`;
  if (a.kind === "respond") {
    const c = a.choice;
    return "tiles" in c ? `${c.kind}:${c.tiles.join(",")}` : c.kind;
  }
  if (a.kind === "swap") return `swap:${a.tiles.join(",")}`;
  return a.kind;
}

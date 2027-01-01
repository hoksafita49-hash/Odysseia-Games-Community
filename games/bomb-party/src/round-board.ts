import { isSeat } from "@odysseia/game-sdk";
import { pick, type Random, shuffle } from "./deck.js";

export const roundVersion = "fuse-round-1";
export const roundKinds = Object.freeze([
  "bomb",
  "defuse",
  "peek",
  "predict",
  "shuffle",
  "bottom",
  "skip",
  "reverse",
  "delegate",
  "request",
  "swap",
] as const);
export type RoundKind = (typeof roundKinds)[number];
export type RoundAction =
  | { type: "draw" }
  | { type: "peek" | "predict" | "bottom" | "shuffle" | "skip" | "reverse"; id: number }
  | { type: "swap"; id: number }
  | { type: "swap-target"; id: number; target: number }
  | { type: "request"; id: number }
  | { type: "request-target"; id: number; target: number }
  | { type: "give"; id: number }
  | { type: "delegate"; id: number }
  | { type: "delegate-target"; id: number; target: number }
  | { type: "reinsert"; position: number }
  | { type: "defuse"; id: number };

export type RoundInput = { gameId: string; ruleVersion: typeof roundVersion; seats: number };
type Card = { id: number; kind: RoundKind };
export type Out = "blast" | "timeout" | "exit";
type Player = {
  hand: Card[];
  offline: boolean;
  grace: "unused" | "waiting" | "used";
  out: Out | null;
};
export type Stage =
  | { type: "turn" | "end" | "defuse" | "reinsert" }
  | { type: "request-target" | "swap-target" | "delegate-target"; id: number }
  | { type: "give"; target: number; id: number };

export type Board = {
  gameId: string;
  players: Player[];
  deck: RoundKind[];
  discard?: RoundKind;
  spent: RoundKind[];
  nextId: number;
  owner: number;
  direction: 1 | -1;
  pressure: number;
  resumeFrom: number | null;
  prediction: { depth: number | null } | null;
  peek: RoundKind[] | null;
  stage: Stage;
  turnBudget: number;
  publicDeadline: number;
  deadlines: (number | null)[];
  version: number;
  now: number;
};

export function player(b: Board, seat: number) {
  const p = b.players[seat];
  if (!p) throw new Error("无效席位");
  return p;
}

export function living(b: Board) {
  return b.players.filter((p) => !p.out).length;
}

export function nextSeat(b: Board, from = b.owner) {
  let s = from;
  do {
    s = (s + b.direction + b.players.length) % b.players.length;
  } while (player(b, s).out);
  return s;
}

export function setStage(b: Board, stage: Stage) {
  if (b.stage.type === "turn" && stage.type !== "turn") {
    const due = b.deadlines[b.owner];
    if (due != null) {
      b.publicDeadline = due;
      b.turnBudget = due - b.now;
    }
  }
  b.stage = stage;
  b.deadlines.fill(null);
  if (stage.type === "end") return;
  const nominal = b.now + (stage.type === "turn" ? b.turnBudget : 15_000);
  const seat = stage.type === "give" ? stage.target : b.owner;

  const p = player(b, seat);
  const extend = p.grace === "waiting";
  b.deadlines[seat] = nominal + (extend ? 60_000 : 0);
  if (extend) p.grace = "used";
}

export function startTurn(b: Board) {
  b.peek = null;
  b.prediction = null;
  b.turnBudget = 30_000;
  setStage(b, { type: "turn" });
}

// 原稿未给牌量。普通九种各 N，透视再加一，拆除多两张。只在此处声明可替换试算。
export function trialCounts(n: number): Record<RoundKind, number> {
  if (!Number.isInteger(n) || n < 2 || n > 5) throw new Error("工坊仅支持二至五席");
  return {
    peek: n + 1,
    predict: n,
    shuffle: n,
    bottom: n,
    skip: n,
    reverse: n,
    delegate: n,
    request: n,
    swap: n,
    defuse: n + 2,
    bomb: n - 1,
  };
}

export function dealRound(input: RoundInput, now: number, random: Random): Board {
  const n = input?.seats;
  if (
    input?.ruleVersion !== roundVersion ||
    typeof input.gameId !== "string" ||
    !input.gameId.trim() ||
    !Number.isInteger(n) ||
    n < 2 ||
    n > 5
  )
    throw new Error("工坊须有有效局号和二至五席");
  const counts = trialCounts(n);
  const deck: RoundKind[] = [];
  for (const kind of roundKinds) {
    if (kind === "bomb" || kind === "defuse") continue;
    for (let i = 0; i < counts[kind]; i++) deck.push(kind);
  }
  shuffle(deck, random);
  let nextId = 0;
  const players = Array.from({ length: n }, (): Player => {
    const cards: RoundKind[] = ["defuse", ...deck.splice(0, 7)];
    return {
      hand: cards.map((kind) => ({ kind, id: nextId++ })),
      offline: false,
      grace: "unused",
      out: null,
    };
  });
  for (let i = n; i < counts.defuse; i++) deck.push("defuse");
  for (let i = 0; i < counts.bomb; i++) deck.push("bomb");
  shuffle(deck, random);
  const board: Board = {
    gameId: input.gameId,
    players,
    deck,
    spent: [],
    nextId,
    owner: pick(n, random),
    direction: 1,
    pressure: 0,
    resumeFrom: null,
    prediction: null,
    peek: null,
    stage: { type: "turn" },
    deadlines: players.map(() => null),
    turnBudget: 0,
    publicDeadline: 0,
    version: 1,
    now,
  };
  startTurn(board);
  return board;
}

export function targets(b: Board, requireHand: boolean) {
  return b.players.flatMap((p, i) =>
    i !== b.owner && !p.out && (!requireHand || p.hand.length) ? [i] : [],
  );
}

export function legal(b: Board, seat: number): RoundAction[] {
  if (!isSeat(seat, b.players.length) || b.deadlines[seat] == null) return [];
  const hand = player(b, seat).hand;
  const stage = b.stage;
  switch (stage.type) {
    case "end":
      return [];
    case "give":
      return hand.map(({ id }) => ({ type: "give", id }));
    case "request-target":
    case "delegate-target":
    case "swap-target":
      return targets(b, stage.type === "request-target").map((target) => ({
        type: stage.type,
        id: stage.id,
        target,
      }));
    case "defuse":
      return hand.filter((c) => c.kind === "defuse").map(({ id }) => ({ type: "defuse", id }));
    case "reinsert":
      // 本人可选每个间隙。位置从 1 开始，空堆也保留唯一合法位置。
      return Array.from({ length: b.deck.length + 1 }, (_, i) => ({
        type: "reinsert",
        position: i + 1,
      }));
  }
  const actions: RoundAction[] = [{ type: "draw" }];
  const canRequest = targets(b, true).length > 0;
  for (const { id, kind } of hand) {
    if (kind === "defuse" || kind === "bomb" || (kind === "request" && !canRequest)) continue;
    actions.push({ type: kind, id });
  }
  return actions;
}

export function projectBoard(b: Board, seat: number | null) {
  const { stage, owner } = b;
  const ended = stage.type === "end";
  const me = !ended && isSeat(seat, b.players.length) && !player(b, seat).out ? seat : null;
  const request =
    stage.type === "give" && (me === owner || me === stage.target)
      ? { from: owner, target: stage.target }
      : null;
  const actor = ended ? null : (request?.target ?? owner);
  // 选人未成交时，非参与席保留上一公开窗。隐藏动作不能经版本或截止时刻提前透露。
  const hidden = me === owner || request ? 0 : stage.type === "give" ? 2 : "id" in stage ? 1 : 0;
  const deadline = actor === null ? null : hidden ? b.publicDeadline : (b.deadlines[actor] ?? null);
  const held = Number(stage.type === "reinsert" || stage.type === "defuse");
  return {
    gameId: b.gameId,
    ruleVersion: roundVersion,
    phase: ended ? "end" : "act",
    stage: hidden ? "turn" : stage.type,
    baseVersion: ended ? null : b.version - hidden,
    actor,
    deadline,
    direction: b.direction,
    remaining: b.deck.length,
    bombs: ended ? 0 : living(b) - 1 - held,
    ...(b.discard ? { discard: b.discard } : {}),
    players: b.players.map((p, i) => ({
      seat: i,
      count: p.hand.length,
      out: p.out,
      offline: p.offline,
    })),
    ...(!ended
      ? {
          turn: {
            seat: owner,
            kind: b.pressure ? ("extra" as const) : ("normal" as const),
            extraBySeat: b.players.map((_, i) => (i === owner ? b.pressure : 0)),
          },
        }
      : {}),
    self:
      me === null
        ? null
        : {
            seat: me,
            hand: player(b, me).hand.map((c) => ({ ...c })),
            actions: legal(b, me),
            peek: me === owner && b.peek ? [...b.peek] : null,
            prediction: me === owner && b.prediction ? { ...b.prediction } : null,
            ...(request ? { request } : {}),
          },
  } as const;
}
export type RoundView = ReturnType<typeof projectBoard>;

import type { RoomCommand } from "@odysseia/core/room";
import {
  type Audience,
  type Face,
  type FogAction,
  type FogFrame,
  type FogIntent,
  intent,
  type Received,
  receiver,
  type Seat,
  type Theme,
  wires,
} from "./projection.js";

// 和引擎的 FogFrame 结构对齐，Web 不引入服务端引擎、会话或整桌状态。
interface Room {
  readonly roomId: string;
  readonly gameId: string;
  readonly ruleVersion: "fog-harbor-draft-2";
  readonly clock: FogFrame["clock"];
  readonly stateVersion: number;
  readonly self: Seat | null;
  readonly game: {
    readonly phase: "play" | "cut" | "finished";
    readonly round: number;
    readonly target: Theme;
    readonly actor: Seat | null;
    readonly players: readonly {
      readonly seat: Seat;
      readonly count: number;
      readonly active: boolean;
      readonly remainingFuses: number;
    }[];
    readonly last: FogFrame["last"];
    readonly reveal: {
      readonly round: number;
      readonly target: Theme;
      readonly seat: Seat;
      readonly challenger: Seat;
      readonly cards: readonly Face[];
      readonly penalized: Seat;
      readonly eliminated: boolean | null;
    } | null;
    readonly hand: readonly { readonly id: string; readonly rank: Face }[];
    readonly legal: readonly FogAction["type"][];
    readonly ownFuses?: readonly (1 | 2 | 3)[];
  };
  readonly result:
    | { readonly reason: "last"; readonly winner: Seat }
    | { readonly reason: "all-left"; readonly winner: null }
    | null;
}

export interface FogDelivery {
  // 由宿主在建立受众绑定时捕获，禁止在旧回包抵达后补写当前代次。
  readonly epoch: number;
  readonly room: Room;
  readonly members?: readonly {
    readonly seat: Seat;
    readonly displayName: string;
    readonly online: boolean;
  }[];
}

const slots = [1, 2, 3] as const;
const wireByFuse = { 1: 0, 2: 1, 3: 2 } as const;
type BrowserAction =
  Exclude<FogAction, { type: "cut" }> | { type: "cut"; slot: (typeof slots)[number] };
export type FogAct = Extract<RoomCommand<BrowserAction>, { type: "act" }>;

function exact(value: object, ...keys: string[]) {
  return Object.keys(value).length === keys.length && keys.every((k) => Object.hasOwn(value, k));
}

function project(a: Audience, d: FogDelivery): FogFrame | null {
  const { epoch, room, members } = d;
  const { roomId, gameId, stateVersion, self, game: g, result } = room;
  const hasFuses = Object.hasOwn(g, "ownFuses");
  if (
    epoch !== a.epoch ||
    roomId !== a.roomId ||
    gameId !== a.gameId ||
    self !== a.seat ||
    !exact(
      room,
      "roomId",
      "gameId",
      "ruleVersion",
      "stateVersion",
      "self",
      "game",
      "result",
      "clock",
    ) ||
    room.ruleVersion !== "fog-harbor-draft-2" ||
    (g.phase === "finished"
      ? room.clock !== null
      : !room.clock || !exact(room.clock, "now", "deadline")) ||
    stateVersion < 1 ||
    !exact(
      g,
      "phase",
      "round",
      "target",
      "actor",
      "players",
      "last",
      "reveal",
      "hand",
      "legal",
      ...(hasFuses ? ["ownFuses"] : []),
    ) ||
    !["play", "cut", "finished"].includes(g.phase) ||
    g.round < 1 ||
    !Array.isArray(g.players) ||
    !Array.isArray(g.hand) ||
    !Array.isArray(g.legal) ||
    !g.players.every(
      (p) =>
        exact(p, "seat", "count", "active", "remainingFuses") &&
        Number.isInteger(p.remainingFuses) &&
        (p.active ? p.remainingFuses > 0 : p.count === 0),
    ) ||
    !g.hand.every((c) => exact(c, "id", "rank") && c.id.length <= 64) ||
    (g.last !== null && !exact(g.last, "seat", "count")) ||
    (members &&
      (new Set(members.map((m) => m.seat)).size !== members.length ||
        !members.every(
          (m) =>
            exact(m, "seat", "displayName", "online") &&
            typeof m.online === "boolean" &&
            typeof m.displayName === "string" &&
            g.players.some((p) => p.seat === m.seat),
        )))
  )
    return null;

  const { phase, round, target, actor, last, reveal: r, hand, legal } = g;
  const me = g.players.find((p) => p.seat === self);
  const owner = self !== null && me?.active;
  // 补位者仍有席号，但只能看上一局的公开结果，不能按旧胜席的张数补手牌。
  const resultOnly = phase === "finished" && hand.length === 0 && me && me.count > 0;
  const active = g.players.filter((p) => p.active);
  const moving = phase === "play" || phase === "cut";
  if (
    (moving ? !active.some((p) => p.seat === actor) : actor !== null) ||
    (!owner && hand.length !== 0) ||
    (legal.length > 0 && (!owner || self !== actor)) ||
    new Set(legal).size !== legal.length ||
    !legal.every((k) =>
      phase === "cut"
        ? k === "cut"
        : phase === "play" && (k === "play" || (k === "challenge" && !!last && last.seat !== self)),
    ) ||
    (phase === "finished"
      ? !result ||
        !exact(result, "reason", "winner") ||
        (result.winner === null
          ? result.reason !== "all-left" || active.length !== 0
          : result.reason !== "last" || active.length !== 1 || active[0]?.seat !== result.winner)
      : result !== null)
  )
    return null;

  if (r !== null) {
    const penalized = g.players.find((p) => p.seat === r.penalized);
    if (
      !exact(r, "round", "target", "seat", "challenger", "cards", "penalized", "eliminated") ||
      !Array.isArray(r.cards) ||
      last !== null ||
      r.round < 1 ||
      r.round !== (phase === "play" ? round - 1 : round) ||
      (phase !== "play" && r.target !== target) ||
      !penalized ||
      (phase === "cut"
        ? r.eliminated !== null || r.penalized !== actor
        : typeof r.eliminated !== "boolean" ||
          // 安全剪线后可同批退出或次轮离席。此时至少已剪一根，触发线仍在。
          (r.eliminated
            ? penalized.active
            : !penalized.active && ![1, 2].includes(penalized.remainingFuses)))
    )
      return null;
  } else if (phase === "cut") return null;

  // 剩余线号仅本人可见。颜色随原编号保留，提交槽取当前列表中的相对位置。
  if (
    (legal.includes("cut") && !hasFuses) ||
    (hasFuses &&
      (!owner ||
        resultOnly ||
        !Array.isArray(g.ownFuses) ||
        g.ownFuses.length !== me?.remainingFuses ||
        new Set(g.ownFuses).size !== g.ownFuses.length ||
        !g.ownFuses.every((n) => slots.includes(n))))
  )
    return null;
  const ownWires = hasFuses ? g.ownFuses?.map((n) => wireByFuse[n]) : undefined;
  const choices = legal.includes("cut") && ownWires ? ownWires : [];

  return {
    epoch,
    roomId,
    gameId,
    stateVersion,
    viewerSeat: self,
    phase,
    round,
    target,
    actor,
    players: g.players.map(({ seat, active, count, remainingFuses }) => {
      const profile = members?.find((m) => m.seat === seat);
      return {
        seat,
        active,
        count,
        ...(seat === self && ownWires
          ? { cut: wires.filter((w) => !ownWires.includes(w)) }
          : { remainingFuses }),
        displayName: profile?.displayName ?? "",
        online: profile?.online ?? (seat === self ? true : null),
      };
    }),
    last: last && { seat: last.seat, count: last.count },
    reveal: r && {
      id: JSON.stringify([epoch, gameId, r.round]),
      round: r.round,
      target: r.target,
      seat: r.seat,
      challenger: r.challenger,
      cards: [...r.cards],
      penalized: r.penalized,
      outcome: r.eliminated === null ? null : { wire: null, eliminated: r.eliminated },
    },
    mine:
      owner && me && self !== null && !resultOnly
        ? {
            seat: self,
            hand: hand.map(({ id, rank }) => ({ id, rank })),
            legal: legal.filter((k) => k !== "cut"),
            choices,
          }
        : null,
    winner: result?.winner ?? null,
    clock: room.clock,
  };
}

export function fogTable() {
  const accept = receiver();
  let current: Received | null = null;
  function sync(a: Audience, delivery: FogDelivery | null): FogFrame | null {
    current = null;
    // 先交受众代次，换席时即使收到坏包也不能回到旧订阅。
    accept(a, null, 0);
    if (!delivery) return null;
    try {
      current = accept(a, project(a, delivery), 0);
      return current?.frame ?? null;
    } catch {
      return null;
    }
  }
  function act(input: FogIntent, actionId: string): FogAct | null {
    if (
      !current ||
      !input?.action ||
      (input.action.type === "play" && !Array.isArray(input.action.cardIds)) ||
      typeof actionId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(actionId)
    )
      return null;
    const { epoch, roomId, gameId, stateVersion: expectedVersion } = current.frame;
    if (
      input.epoch !== epoch ||
      input.roomId !== roomId ||
      input.gameId !== gameId ||
      input.expectedVersion !== expectedVersion
    )
      return null;
    const validated = intent(current, current.key, input.action, 0);
    if (!validated) return null;
    const move = validated.action;
    if (move.type !== "cut")
      return { type: "act", roomId, gameId, expectedVersion, actionId, action: move };
    const slot = slots[current.frame.mine?.choices.indexOf(move.wire) ?? -1];
    if (!slot) return null;
    return {
      type: "act",
      roomId,
      gameId,
      expectedVersion,
      actionId,
      action: { type: "cut", slot },
    };
  }
  return { sync, act };
}

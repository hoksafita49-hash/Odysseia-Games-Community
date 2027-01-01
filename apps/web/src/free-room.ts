import type { MemberView, RoomCommand, RoomSeat } from "@odysseia/core/room";
import type { InjectionKey, Ref } from "vue";
import type { useRoom } from "./live.js";
import {
  type PartyFrame,
  type PartyIntent,
  type PartyResult,
  validPartyFrame,
  validPartyResult,
} from "./party/frame.js";
import {
  frozenWinner,
  type TableFrame,
  type TableIntent,
  tableKey,
  underReview,
} from "./table-frame.js";

export const tables = {
  d1: { name: "斗地主", size: 3 },
  x1: { name: "中国象棋", size: 2 },
  m1: { name: "大众麻将", size: 4 },
  m2: { name: "四川麻将", size: 4 },
  fuse: { name: "炸弹猫", size: 5 },
  fog: { name: "骗子酒馆", size: 4 },
} as const;
type Game = keyof typeof tables;
type FreeSeat = RoomSeat | 4;
type FreeMember = Omit<MemberView, "seat"> & { seat: FreeSeat; reserved?: true };
export type PartyComponent = typeof import("./party/PartyTable.vue")["default"];
export const partyTableKey: InjectionKey<PartyComponent> = Symbol("派对牌桌");
export type OutcomeComponent = typeof import("./party/PartyOutcome.vue")["default"];
export const partyOutcomeKey: InjectionKey<OutcomeComponent> = Symbol("派对终局");

export function isParty(frame: TableFrame | PartyFrame): frame is PartyFrame {
  return frame.game === "fuse" || frame.game === "fog";
}
export type Offer = {
  game: Game;
  mode: "free";
  preset: string;
  label: string;
};
export type FreeRoom = {
  epoch: number;
  version: number;
  mode: "free";
  game: Game;
  roomId: string;
  host: FreeSeat;
  self: FreeSeat;
  members: readonly FreeMember[];
  readyEpoch: number;
  /** 仅等待和终局准备阶段公开。旧房型没有此字段，默认关闭。 */
  socialEnabled?: true;
  timing: string;
} & (
  | { phase: "waiting"; gameId: null; locator: string | null }
  | { phase: "playing"; gameId: string; stateVersion: number; frame: TableFrame | PartyFrame }
  | {
      phase: "finished";
      gameId: string;
      summary: string;
      change?: { game: Game; approved: readonly FreeSeat[] };
      partyResult?: PartyResult;
      doudizhuBomb?: { seat: number; version: number };
      doudizhuRocket?: { seat: number; version: number };
      mahjongWin?:
        | { kind: "self"; version: number; seats: readonly [number] }
        | { kind: "rob"; version: number; seats: readonly number[] }
        | { kind: "discard"; source: number; version: number; seats: readonly number[] };
    }
);

type Act = Extract<RoomCommand<TableIntent["action"] | PartyIntent["action"]>, { type: "act" }>;
export type FreeRequest =
  | { type: "create"; mode: "free"; game: Game; preset: string; actionId: string }
  | {
      type: "change";
      actionId: string;
      roomId: string;
      gameId: string;
      readyEpoch: number;
      game: Game;
      accept: boolean;
    }
  | Act
  | (Extract<RoomCommand, { type: "ready" | "again" }> & { socialEnabled?: true })
  | Extract<RoomCommand, { type: "leave" }>;

// 由已认证的统一房间通道提供。沿用其同步、接管、邀请和单写队列，不另开连接。
// 先更新 epoch 并清空旧房，再接收本代整帧。只有明确拒绝才能调用 reject。
// 超时进入 uncertain，禁止补发；新玩法建房意图不得交给旧版 create 序列化器。
export type FreeSession = ReturnType<typeof useRoom> & {
  epoch: Readonly<Ref<number>>;
  offers: Readonly<Ref<readonly Offer[]>>;
  room: Readonly<Ref<FreeRoom | null>>;
  sendFree(request: FreeRequest, reject?: () => void): void;
};
export const invitationIntentKey: InjectionKey<() => string | undefined> = Symbol("邀请查座");
export const freeSessionKey: InjectionKey<
  (recheck: () => void, originalOnly: boolean) => FreeSession
> = Symbol("免费私人房通道");

export function available(offers: readonly Offer[], game: string) {
  return offers.filter(
    (o) =>
      o.mode === "free" &&
      Object.hasOwn(tables, o.game) &&
      o.game === game &&
      o.preset.trim() &&
      o.label.trim(),
  );
}

// 只列本次同步开放的其他游戏。容量不足的游戏可解释原因，但不提交提议。
export function changeGames(offers: readonly Offer[], current: Game) {
  const games = new Set<Game>();
  for (const { game, mode, preset, label } of offers) {
    if (
      game !== current &&
      Object.hasOwn(tables, game) &&
      mode === "free" &&
      preset === "standard" &&
      label === "标准"
    )
      games.add(game);
  }
  return [...games];
}

export function minimumPlayers(game: Game) {
  return game === "fuse" ? 2 : tables[game].size;
}

export function createFree(
  offers: readonly Offer[],
  choice: Offer,
): Extract<FreeRequest, { type: "create" }> | null {
  if (!available(offers, choice.game).includes(choice)) return null;
  return {
    type: "create",
    actionId: crypto.randomUUID(),
    mode: "free",
    game: choice.game,
    preset: choice.preset,
  };
}

export function audience(room: Extract<FreeRoom, { phase: "playing" }>) {
  if (room.game === "fuse" || room.game === "fog") throw Error("派对游戏使用独立的本人帧");
  return { game: room.game, seat: room.self, epoch: room.epoch, gameId: room.gameId };
}

export function matchesRoom(room: FreeRoom, epoch: number) {
  if (
    room.mode !== "free" ||
    !Number.isSafeInteger(room.version) ||
    room.version < 1 ||
    !Object.hasOwn(tables, room.game) ||
    !Number.isSafeInteger(epoch) ||
    epoch < 0 ||
    room.epoch !== epoch ||
    ("socialEnabled" in room && (room.socialEnabled !== true || room.phase === "playing")) ||
    !room.roomId.trim()
  )
    return false;
  const size = tables[room.game].size;
  const seats = new Set(room.members.map((p) => p.seat));
  if (
    !seats.has(room.self) ||
    !seats.has(room.host) ||
    seats.size !== room.members.length ||
    room.members.some((p) => !Number.isInteger(p.seat) || p.seat < 0 || p.seat >= size) ||
    room.members.some(
      (p) =>
        "reserved" in p &&
        (p.reserved !== true ||
          room.phase !== "waiting" ||
          p.seat === room.self ||
          p.online !== false ||
          p.ready !== false ||
          p.reconnectUntil !== null),
    ) ||
    !Number.isSafeInteger(room.readyEpoch) ||
    room.readyEpoch < 1
  )
    return false;
  if ("change" in room) {
    if (room.phase !== "finished" || !room.change) return false;
    const { game, approved } = room.change;
    if (
      !Object.hasOwn(tables, game) ||
      game === room.game ||
      tables[game].size < seats.size ||
      !Array.isArray(approved) ||
      !approved.includes(room.host) ||
      approved.length >= seats.size ||
      new Set(approved).size !== approved.length ||
      approved.some((seat) => !seats.has(seat))
    )
      return false;
  }
  if (room.phase === "waiting") return room.gameId === null;
  if (room.phase === "finished") {
    if (!room.gameId.trim()) return false;
    const result = room.partyResult;
    if (room.game !== "fuse" && room.game !== "fog") return !result;
    return !!result && validPartyResult(result, room.game, size);
  }
  if (room.phase !== "playing" || !room.frame || room.game !== room.frame.game) return false;
  const f = room.frame;
  if (isParty(f)) {
    return (
      validPartyFrame(f, room.roomId, room.gameId, room.self, epoch, room.stateVersion) &&
      room.members.every((p) => p.seat < f.seats.length)
    );
  }
  return (
    Number.isSafeInteger(room.stateVersion) &&
    room.stateVersion >= 0 &&
    tableKey(audience(room), f) !== null &&
    (f.game === "x1" || f.view.version === room.stateVersion)
  );
}

export function changeFree(
  room: FreeRoom,
  epoch: number,
  offers: readonly Offer[],
  game: Game,
  accept: boolean,
): Extract<FreeRequest, { type: "change" }> | null {
  if (
    room.phase !== "finished" ||
    !matchesRoom(room, epoch) ||
    !room.members.some((p) => p.seat === room.self && p.online) ||
    !changeGames(offers, room.game).includes(game) ||
    room.members.length > tables[game].size
  )
    return null;
  const { change, self } = room;
  if (change) {
    if (change.game !== game || (accept && change.approved.includes(self))) return null;
    // 最后一人同意时服务端需要全员在线。离线席的既有同意仍由服务端保留。
    if (
      accept &&
      change.approved.length + 1 === room.members.length &&
      room.members.some((p) => !p.online)
    )
      return null;
  } else if (self !== room.host || !accept) return null;
  return {
    type: "change",
    actionId: crypto.randomUUID(),
    roomId: room.roomId,
    gameId: room.gameId,
    readyEpoch: room.readyEpoch,
    game,
    accept,
  };
}

export function playFree(
  room: FreeRoom,
  epoch: number,
  intent: TableIntent | PartyIntent,
): Act | null {
  if (
    room.phase !== "playing" ||
    !matchesRoom(room, epoch) ||
    !room.members.some((m) => m.seat === room.self && m.online) ||
    intent.gameId !== room.gameId
  )
    return null;
  const { frame } = room;
  if (isParty(frame)) {
    if (
      "game" in intent ||
      intent.expectedVersion !== room.stateVersion ||
      frame.clock.deadline === null
    )
      return null;
  } else if (
    !("game" in intent) ||
    intent.game !== room.game ||
    frame.view.busy ||
    frozenWinner(frame) ||
    underReview(frame) ||
    (intent.game !== "x1" && intent.expectedVersion !== room.stateVersion)
  )
    return null;
  return {
    type: "act",
    actionId: crypto.randomUUID(),
    roomId: room.roomId,
    gameId: room.gameId,
    expectedVersion: room.stateVersion,
    action: intent.action,
  };
}

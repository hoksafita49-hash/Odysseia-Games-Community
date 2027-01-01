import type { RoomCommand, RoomView } from "@odysseia/core/room";
import type { Action, GameView, Theory } from "@odysseia/game-sdk";
import { parseLocator } from "./gateway.js";

export type Room = RoomView<GameView, Theory>;
export type Table = Room & { game: GameView };
export type Scene =
  | { kind: "lobby" }
  | { kind: "room"; room: Room }
  | { kind: "game"; table: Table }
  | {
      kind: "result";
      winner: string | null;
      won: boolean;
      rounds: number;
      confirmed: boolean;
      confirmedCount: number;
      vacancies: number;
      selfOnline: boolean;
      readyEpoch: number;
      reveal: string;
    };
export type Intent =
  | { kind: "create"; seconds: 20 | 40 }
  | { kind: "join"; link: string }
  | { kind: "ready"; value: boolean; readyEpoch: number }
  | { kind: "again"; readyEpoch: number }
  | { kind: "act"; action: Action; turn: string }
  | { kind: "leave" | "refresh" };

export function invitationUrl(link: string, origin: string) {
  try {
    const u = new URL(link);
    if (
      u.origin === origin &&
      u.pathname === "/invite" &&
      !u.search &&
      !u.username &&
      !u.password &&
      parseLocator(u.hash)
    )
      return `/invite${u.hash}`;
  } catch {
    /* 统一提示 */
  }
  return null;
}
export function shareLink(room: Room) {
  if (
    room.phase !== "waiting" ||
    room.members.length >= 4 ||
    room.host !== room.self ||
    !room.locator
  )
    return null;
  const url = `${location.origin}/invite#locator=${room.locator}`;
  return invitationUrl(url, location.origin) ? url : null;
}
export function turnOf(r: Room) {
  return JSON.stringify([r.roomId, r.gameId, r.stateVersion, r.self]);
}
export function nameAt(room: Room, seat: number) {
  return room.members.find((p) => p.seat === seat)?.displayName ?? `${seat + 1} 号位`;
}
export function leaveHint(scene: Scene) {
  if (scene.kind === "room") return "离开后将让出座位。";
  if (scene.kind === "game") {
    const { self, members, game } = scene.table;
    if (members.some((m) => m.seat === self)) {
      const active = game.players.find((p) => p.seat === self)?.active;
      if (active === false) return "你已出局，离开后将停止观战。";
      if (active === true) return "仍在对局时退出视为弃权。";
    }
  }
  return "暂时无法确认你的在局状态，请核对后再离开。";
}
export function verdict(r: Room) {
  const v = r.game?.reveal;
  if (!v) return "";
  return (
    nameAt(r, v.seat) +
    " 翻出 " +
    v.cards.map((face) => (face === "wild" ? "★" : face)).join(" ") +
    " · " +
    nameAt(r, v.penalized) +
    (v.eliminated ? " 受罚出局" : " 受罚幸存") +
    "（抽值 " +
    v.roll +
    "）"
  );
}
export function present(r: Room | null): Scene {
  if (!r) return { kind: "lobby" };
  if (r.phase === "waiting") return { kind: "room", room: r };
  if (r.phase === "finished" && r.result) {
    const { winner } = r.result;
    const mine = r.members.find((m) => m.seat === r.self);
    return {
      kind: "result",
      won: winner === r.self,
      winner: winner === null ? null : nameAt(r, winner),
      rounds: r.game?.round ?? 0,
      reveal: verdict(r),
      readyEpoch: r.readyEpoch,
      confirmed: mine?.ready === true,
      confirmedCount: r.members.filter((m) => m.online && m.ready).length,
      vacancies: 4 - r.members.length,
      selfOnline: mine?.online === true,
    };
  }
  if (r.phase !== "playing" || !r.game) throw new Error("房间进度不可用");
  const active = r.game.players.some((p) => p.seat === r.self && p.active);
  // 在交给视图前再次收窄，淘汰席不展示手牌或操作。
  return {
    kind: "game",
    table: {
      ...r,
      game: {
        ...r.game,
        hand: active ? r.game.hand : [],
        legal: active && r.game.actor === r.self ? r.game.legal : [],
      },
    },
  };
}
export function command(intent: Intent, r: Room | null): RoomCommand<Action> | null {
  if (intent.kind === "refresh") return { type: "sync" };
  const actionId = crypto.randomUUID();
  if (intent.kind === "create" && !r)
    return { type: "create", actionId, turnMs: intent.seconds === 20 ? 20000 : 40000 };
  if (!r) return null;
  const base = { roomId: r.roomId, gameId: r.gameId, actionId };
  if (intent.kind === "leave") return { ...base, type: "leave" };
  if (intent.kind === "again" || intent.kind === "ready") {
    // 取按钮确认时的轮次。名单更换后即使房间号相同也不能代玩家重新确认。
    const { readyEpoch } = intent;
    if (!Number.isSafeInteger(readyEpoch) || readyEpoch <= 0 || readyEpoch !== r.readyEpoch)
      return null;
    if (intent.kind === "again" && r.phase === "finished")
      return { ...base, type: "again", readyEpoch };
    if (intent.kind === "ready" && r.phase === "waiting")
      return { ...base, type: "ready", ready: intent.value, gameId: null, readyEpoch };
    return null;
  }
  if (
    intent.kind !== "act" ||
    r.phase !== "playing" ||
    !r.gameId ||
    !r.game ||
    turnOf(r) !== intent.turn
  )
    return null;
  const g = r.game;
  const action = intent.action;
  if (
    g.actor !== r.self ||
    !g.players.some((p) => p.seat === r.self && p.active) ||
    !g.legal.includes(action.type)
  )
    return null;
  if (action.type === "play") {
    const ids = action.cardIds;
    if (
      !ids.length ||
      ids.length > 3 ||
      new Set(ids).size !== ids.length ||
      ids.some((id) => !g.hand.some((c) => c.id === id))
    )
      return null;
  }
  return { ...base, type: "act", gameId: r.gameId, expectedVersion: r.stateVersion, action };
}

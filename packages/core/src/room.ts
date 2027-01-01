/** 私人房 v1。只传投影，绝不传账户、会话、快照、随机记录。 */
export type RoomSeat = 0 | 1 | 2 | 3;
export interface MemberView {
  seat: RoomSeat;
  displayName: string;
  ready: boolean;
  online: boolean;
  reconnectUntil: number | null;
}
export interface RoomView<View = unknown, Result = unknown> {
  roomId: string;
  version: number;
  /** 仅用当前名单的轮次确认准备或再来，换人后不得自动重放。 */
  readyEpoch: number;
  phase: "waiting" | "playing" | "finished";
  host: RoomSeat;
  self: RoomSeat;
  members: MemberView[];
  /** 仅等待中房主可见，前端拼 /invite#locator=... */
  locator: string | null;
  turnMs: 20000 | 40000;
  serverTime: number;
  deadline: number | null;
  gameId: string | null;
  stateVersion: number;
  eventSeq: number;
  game: View | null;
  result: Result | null;
}
export type RoomCommand<A = unknown> =
  | { type: "sync" }
  | { type: "create"; actionId: string; turnMs: 20000 | 40000 }
  | {
      type: "ready";
      readyEpoch: number;
      actionId: string;
      roomId: string;
      ready: boolean;
      gameId: string | null;
    }
  | { type: "again"; readyEpoch: number; actionId: string; roomId: string; gameId: string | null }
  | { type: "leave"; actionId: string; roomId: string; gameId: string | null }
  | {
      type: "act";
      actionId: string;
      roomId: string;
      gameId: string;
      expectedVersion: number;
      action: A;
    };
export type RoomReply<V = unknown, R = unknown> =
  | { ok: true; room: RoomView<V, R> | null }
  | {
      ok: false;
      code:
        | "ROOM_UNAVAILABLE"
        | "BAD_COMMAND"
        | "STALE"
        | "UNAUTHORIZED"
        | "AUTH_UNAVAILABLE"
        | "UNAVAILABLE"
        | "SESSION_CHANGED";
    }
  // 仅本人建房、准备或再开核验受限时附整秒等待。普通操作限速与旁席拒绝不带秒数。
  | { ok: false; code: "RATE_LIMITED"; retryAfterSeconds?: number };
export const roomEvents = { command: "room:command", state: "room:state" } as const;

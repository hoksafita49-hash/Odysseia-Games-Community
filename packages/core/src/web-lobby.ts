/** 网页大厅只传本人可见的摘要。玩家键、邀请键及观战键仅在其对应范围内可用。 */
export type WebLobbyGame = "x1" | "d1" | "m1" | "m2" | "fuse" | "fog" | "fh5" | "fh8";
export type WebLobbyMode = "friends" | "public" | "mixed";
export type WebInviteVia = "web" | "channel" | "dm";

export interface WebLobbyRoom {
  roomId: string;
  game: WebLobbyGame;
  owner: string;
  avatar?: string;
  mode: WebLobbyMode;
  members: number;
  capacity: number;
  publicSlots: number;
}
export interface WebLobbySeat extends WebLobbyRoom {
  host: boolean;
  locked: boolean;
  reserved: boolean;
  watchable: boolean;
  enabled: boolean;
  phase: "waiting" | "playing" | "finished";
  revision: number;
  recruitUntil?: number;
  seats: {
    id: string;
    name: string;
    self: boolean;
    host: boolean;
    status: "reserved" | "online" | "ready" | "offline";
  }[];
}
export interface WebLobbyPlayer {
  id: string;
  name: string;
  retryAt?: number;
}
/** 同区可见范围内的在线人数、等待桌数、在局桌数、可加入桌数、可观战桌数。 */
export interface WebLobbyCounts {
  online: number;
  waiting: number;
  playing: number;
  available: number;
  watching: number;
}
export interface WebLobbyState {
  scope: string;
  /** 本会话、本区及当前资格版本的匿名标记，换桌仍可核对在途操作。 */
  receiptScope?: string;
  /** 所有时刻均为服务端绝对毫秒。 */
  now: number;
  counts: WebLobbyCounts;
  games: ({ game: WebLobbyGame; capacity: number } & WebLobbyCounts)[];
  rooms: WebLobbyRoom[];
  page: number;
  pages: number;
  spectating: {
    roomId: string;
    game: WebLobbyGame;
    count: number;
    watchId: string;
    owner?: string;
    avatar?: string;
  }[];
  seat: WebLobbySeat | null;
  via: WebInviteVia[];
  canRecruit: boolean;
  inbox: {
    inviteId: string;
    inviter: string;
    game: string;
    mode: WebLobbyMode;
    members: number;
    capacity: number;
    expiresAt: number;
  }[];
  slots?: number;
  results?: { query: string; players: WebLobbyPlayer[] };
  outgoing?: (WebLobbyPlayer & {
    inviteId: string;
    status: "pending" | "accepted" | "declined" | "cancelled" | "expired" | "failed";
    expiresAt: number;
    canCancel?: boolean;
    canReinvite?: boolean;
  })[];
  switchFrom?: string;
  playing?: boolean;
}
export type WebLobbyAction =
  | { type: "create"; game: WebLobbyGame; mode: "friends" | "public"; recruit?: boolean }
  | { type: "join"; roomId: string; game: WebLobbyGame; switchFrom?: string }
  | { type: "quick"; game: WebLobbyGame }
  | { type: "watch"; roomId: string; game: WebLobbyGame; watchId: string }
  | { type: "invite"; roomId: string; targetIds: string[]; via: WebInviteVia }
  | { type: "cancel"; roomId: string; inviteId: string }
  | { type: "accept"; inviteId: string; switchFrom?: string }
  | { type: "decline"; inviteId: string }
  | { type: "transfer" | "kick"; roomId: string; targetId: string }
  | { type: "social"; roomId: string; enabled: boolean }
  | {
      type:
        | "enter"
        | "publishRoom"
        | "recruit"
        | "stopPublic"
        | "withdraw"
        | "lock"
        | "unlock"
        | "openWatch"
        | "closeWatch"
        | "leave"
        | "disband";
      roomId: string;
    };

export type WebLobbyRequest =
  | { type: "state"; game?: WebLobbyGame; page?: number }
  | { type: "search"; query: string }
  | { type: "receipt"; actionId: string }
  | (WebLobbyAction & { actionId: string });

export type WebLobbyReceipt = {
  actionId: string;
  status: "pending" | "confirmed" | "rejected" | "missing" | "delivery-pending" | "delivery-failed";
  /** 只有本桌本批投递仍有效时附当前公开句柄。 */
  scope?: string;
  invites?: string[];
};

export type WebLobbyCode =
  | "BAD_COMMAND"
  | "UNAUTHORIZED"
  | "UNAVAILABLE"
  | "PAUSED"
  | "NO_ROOM"
  | "NOT_HOST"
  | "FULL"
  | "EXPIRED"
  | "COOLDOWN"
  | "OCCUPIED"
  | "CONFIRM_SWITCH"
  | "WRONG_AREA"
  | "FORBIDDEN"
  | "DELIVERY_FAILED"
  | "STALE"
  | "RATE_LIMITED";
export type WebLobbyReply =
  | { ok: true; state: WebLobbyState }
  | { ok: true; receipt: WebLobbyReceipt; state?: never }
  | {
      ok: false;
      code: WebLobbyCode;
      state?: WebLobbyState;
      switchFrom?: string;
      roomId?: string;
      game?: WebLobbyGame;
    };

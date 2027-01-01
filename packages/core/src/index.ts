/** 浏览器和 Bot 只依赖这一入口。会话载体由接入层处理，不放入业务响应。 */
export const version = 1;
export type Destination = "home" | "invite";
export type LoginRequest = {
  version: typeof version;
  destination: Destination;
};
export type UserView = { displayName: string; avatarUrl: string | null };
export type AuthErrorCode =
  | "CANCELLED"
  | "UNAUTHORIZED"
  | "ROLE_REQUIRED"
  | "BANNED"
  | "SESSION_EXPIRED"
  | "AUTH_UNAVAILABLE"
  | "RATE_LIMITED";
export type ErrorCode =
  AuthErrorCode | "ROOM_UNAVAILABLE" | "NOT_FOUND" | "BAD_REQUEST" | "NOT_READY" | "INTERNAL";
type Envelope = { version: typeof version; requestId: string };
export type Failure = Envelope & {
  ok: false;
  error: { code: ErrorCode; status: number; message: string };
};
export type LoginSuccess = Envelope & {
  ok: true;
  user: UserView;
  returnTo: "/" | "/invite";
};
export type LoginResult = LoginSuccess | Failure;
export type SessionResult = LoginResult;

/** SDK 提供的启动线索。不得直接作为身份、准入服、房间或席位。 */
export type ActivityLaunchHints = {
  instanceId: string;
  guildId: string | null;
  channelId: string | null;
};

/** 仅供本次服务端换码。禁止写入 URL、持久缓存、日志或业务响应。 */
export type ActivityCodeRequest = {
  version: typeof version;
  code: string;
  context: ActivityLaunchHints;
};

/** Web v1。邀请定位值不等于入房资格，URL 片段由前端读取后立即清除。 */
export const webPaths = {
  session: "/api/v1/session",
  bootstrap: "/api/v1/auth/bootstrap",
  restore: "/api/v1/invitations/restore",
  locate: "/api/v1/invitations/locate",
  begin: "/api/v1/auth/discord/begin",
  callback: "/api/v1/auth/discord/callback",
  logout: "/api/v1/auth/logout",
} as const;
export type InviteLocator = { version: typeof version; locator: string };
export type WebSuccess = Envelope & { ok: true };
/** 仅为 true 时，邀请入口可用一次带 CSRF 的 POST restore 取代先读本人再恢复。 */
export type BootstrapResult =
  (WebSuccess & { csrfToken: string; restoreWithSession?: true }) | Failure;
export type LocateResult = (WebSuccess & { invitationRef: string }) | Failure;
export type BeginResult = (WebSuccess & { authorizationUrl: string }) | Failure;
export type LogoutResult = WebSuccess | Failure;

import {
  type ActivityCodeRequest,
  type AuthErrorCode,
  type Destination,
  type ErrorCode,
  type Failure,
  type LoginRequest,
  type LoginResult,
  type UserView,
  version,
} from "./index.js";

/** 仅来自服务端核验。服、组、用户 ID 不经过 JS 数值。 */
export interface DiscordIdentity extends UserView {
  discordId: string;
  guildId: string | null;
  roleIds: readonly string[];
  policyVersion: number;
}
export const sessionIdleMs = 30 * 60_000;
export function renewalDue(idleUntil: number, expiresAt: number, now: number) {
  return now < idleUntil && idleUntil - now < sessionIdleMs / 2 && idleUntil < expiresAt;
}
export interface SessionContext {
  accountId: string;
  authVersion: number;
  expiresAt: number;
}
/** 仅供服务端接线。公开投影只取 code，不传内部原因或等待元数据。 */
export type AuthDenial = {
  ok: false;
  code: AuthErrorCode;
  /** 限流时按适配器当前截止计算的剩余秒数，允许小数。 */
  retryAfterSeconds?: number;
  /** 仅供区分认证上游超时与其他上游故障。 */
  reason?: "timeout" | "upstream";
};
export type AuthDecision =
  { ok: true; identity: DiscordIdentity; target: Destination } | AuthDenial;

/** 仅进程内使用。显式注销整条登录记录，上游撤权仅针对当前凭据，撤组按用户。 */
export type AuthLoss = { revoked: string; sessionId?: string } | { role: string };
export interface AuthAdapter {
  readonly kind: "discord" | "fixture";
  onLoss?(listener: (event: AuthLoss) => void): () => void;
  refreshOnline?(cookie: string): Promise<void>;
  qualified?(cookie: string): boolean;
  /** 仅用于已经独立确认属于本人的在局原席，不具备新入房或再开权限。 */
  originalSeat?(input: {
    cookie: string | undefined;
    requestId: string;
  }): Promise<{ decision: AuthDecision }>;
  session(input: { cookie: string | undefined; requestId: string }): Promise<AuthDecision>;
}
/** 首版正式 Web OAuth2 授权边界。Activity 仅作未来适配预留。 */
export interface WebOAuthAdapter extends AuthAdapter {
  begin(input: {
    request: LoginRequest;
    preSession: string;
    invitationRef?: string;
  }): Promise<{ authorizationUrl: string }>;
  complete(input: {
    preSession: string;
    state: string;
    result: { code: string } | { cancelled: true };
  }): Promise<AuthDecision>;
}

/** 兼容原有的 Web 授权接口名。 */
export type DiscordAdapter = WebOAuthAdapter;

/** 由认证模块负责服务端换码、身份与准入复核。适配器只交付业务决定。 */
export interface ActivityAuthAdapter extends AuthAdapter {
  exchange(input: {
    request: ActivityCodeRequest;
    preSession: string;
    requestId: string;
    invitationRef?: string;
  }): Promise<AuthDecision>;
}

const errors = {
  CANCELLED: [400, "已取消授权"],
  UNAUTHORIZED: [401, "请先登录"],
  ROLE_REQUIRED: [403, "未满足指定服务器的身份组要求"],
  BANNED: [403, "账号已被封禁"],
  SESSION_EXPIRED: [401, "登录已失效，请重新登录"],
  AUTH_UNAVAILABLE: [503, "暂时无法核验资格，请稍后重试"],
  RATE_LIMITED: [429, "请求过于频繁，请稍后重试"],
  ROOM_UNAVAILABLE: [403, "邀请不可用或无权加入"],
  BAD_REQUEST: [400, "请求格式错误"],
  NOT_FOUND: [404, "接口不存在"],
  NOT_READY: [503, "服务暂未就绪"],
  INTERNAL: [500, "服务暂时不可用"],
} as const satisfies Record<ErrorCode, readonly [number, string]>;

export function failure(code: ErrorCode, requestId: string): Failure {
  const [status, message] = errors[code];
  return { version, ok: false, requestId, error: { code, status, message } };
}

export function returnPath(target: unknown): "/" | "/invite" {
  return target === "invite" ? "/invite" : "/";
}

export function projectLogin(result: AuthDecision, requestId: string): LoginResult {
  if (!result.ok) return failure(result.code, requestId);
  const { displayName, avatarUrl } = result.identity;
  return {
    version,
    ok: true,
    requestId,
    user: { displayName, avatarUrl },
    returnTo: returnPath(result.target),
  };
}

/** 接收 JSON 数据，仅允许协议定义的两个字段，目标本身不构成访问证明。 */
export function parseLoginRequest(value: unknown): LoginRequest | null {
  if (
    !hasFields(value, ["version", "destination"]) ||
    value.version !== version ||
    (value.destination !== "home" && value.destination !== "invite")
  )
    return null;
  return { version, destination: value.destination };
}

function hasFields(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

function isLocationHint(value: unknown): value is string | null {
  return value === null || (typeof value === "string" && /^[1-9][0-9]{0,19}$/.test(value));
}

/** 仅检查 JSON 形状，成功不等于 Discord 已认证。 */
export function parseActivityRequest(input: unknown): ActivityCodeRequest | null {
  if (!hasFields(input, ["version", "code", "context"]) || input.version !== version) return null;
  const { code, context } = input;
  if (
    typeof code !== "string" ||
    code.trim() === "" ||
    !hasFields(context, ["instanceId", "guildId", "channelId"])
  )
    return null;
  const { instanceId, guildId, channelId } = context;
  if (
    typeof instanceId !== "string" ||
    instanceId.trim() === "" ||
    !isLocationHint(guildId) ||
    !isLocationHint(channelId)
  )
    return null;
  return { version, code, context: { instanceId, guildId, channelId } };
}

export type * from "./web.js";

import {
  type Destination,
  type ErrorCode,
  type Failure,
  type InviteLocator,
  type LoginRequest,
  type SessionResult,
  type UserView,
  version,
  webPaths,
} from "@odysseia/core";

import { Invitation, lifetime } from "./invitation.js";
import { acceptsCallback } from "./web-site.js";

export interface Gateway {
  session(
    signal: AbortSignal,
    seat?: boolean,
  ): Promise<SessionResult & { invitationIntent?: string }>;
  begin(
    request: LoginRequest,
    entry: Invitation,
    signal: AbortSignal,
  ): Promise<SessionResult | undefined>;
  restore?(
    entry: Invitation,
    signal: AbortSignal,
    verify: () => Promise<SessionResult | undefined>,
    intent?: string,
  ): Promise<SessionResult | { joined: true } | undefined>;
  logout(signal: AbortSignal): Promise<void>;
}

export class Unavailable extends Error {
  constructor(readonly retryAt = 0) {
    super("服务暂不可用");
  }
}

export class CommunityClosed extends Unavailable {}

function checkOpening(response: Response) {
  if (response.status === 503 && response.headers.get("X-Odysseia-Community") === "closed")
    throw new CommunityClosed();
}

export function retryTime(value: string | null, now: number) {
  const hint = value?.trim();
  if (hint && /^\d+(?:\.\d+)?$/.test(hint)) {
    const delay = Math.ceil(Number(hint)) * 1000;
    if (Number.isSafeInteger(delay) && delay > 0 && delay < 8.64e15 - now) return now + delay;
  }
  if (hint && /^[A-Z][a-z]{2}, /.test(hint)) {
    const date = Date.parse(hint);
    if (date > now && new Date(date).toUTCString() === hint) return date;
  }
  return now + 30000;
}

export function entryPath(path: string): Destination {
  return path === "/invite" ? "invite" : "home";
}

export function parseLocator(hash: string) {
  return /^#locator=([a-zA-Z0-9_-]{22,128})$/.exec(hash)?.[1] ?? null;
}

export function cleanEntry() {
  const destination = entryPath(location.pathname);
  const locator = destination === "invite" ? parseLocator(location.hash) : null;
  const entry = new Invitation(locator, !!location.hash || !!location.search);
  // 首页只留本标签刚从邀请发起过授权的提示，不恢复邀请或沿用引用。
  const returned = location.pathname === "/" && entry.returning;
  if (destination === "home") entry.clear();
  history.replaceState(null, "", destination === "invite" ? "/invite" : "/");
  return { destination, entry, returned };
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isUser(value: unknown): value is UserView {
  return (
    record(value) &&
    typeof value.displayName === "string" &&
    !!value.displayName.trim() &&
    (value.avatarUrl === null || typeof value.avatarUrl === "string")
  );
}

export function avatar(source: string | null): string | null {
  if (!source) return null;
  try {
    const url = new URL(source);
    if (
      url.origin === "https://cdn.discordapp.com" &&
      !url.username &&
      !url.password &&
      /^\/(avatars\/\d+\/(a_)?[a-f0-9]+|embed\/avatars\/\d+)\.(png|webp|jpg|gif)$/.test(
        url.pathname,
      )
    ) {
      return url.origin + url.pathname;
    }
  } catch {
    /* 无效头像使用本机首字。 */
  }
  return null;
}

const known = new Set<ErrorCode>([
  "CANCELLED",
  "UNAUTHORIZED",
  "ROLE_REQUIRED",
  "BANNED",
  "SESSION_EXPIRED",
  "AUTH_UNAVAILABLE",
  "ROOM_UNAVAILABLE",
  "RATE_LIMITED",
]);

export function decode(value: unknown, status: number): SessionResult {
  if (
    record(value) &&
    value.version === version &&
    typeof value.requestId === "string" &&
    value.requestId
  ) {
    const requestId = value.requestId;
    if (
      status === 200 &&
      value.ok === true &&
      isUser(value.user) &&
      (value.returnTo === "/" || value.returnTo === "/invite")
    ) {
      const { displayName, avatarUrl } = value.user;
      return {
        ok: true,
        version,
        requestId,
        user: { displayName, avatarUrl: avatar(avatarUrl) },
        returnTo: value.returnTo,
      };
    }
    if (
      status >= 400 &&
      value.ok === false &&
      record(value.error) &&
      value.error.status === status &&
      typeof value.error.code === "string" &&
      known.has(value.error.code as ErrorCode)
    ) {
      return {
        ok: false,
        version,
        requestId,
        error: { code: value.error.code as ErrorCode, status, message: "" },
      };
    }
  }
  throw new Unavailable();
}

// 仅消费 v1 HTTP 约定。防伪值只在一次操作中使用，定位引用不拼接到地址。
class Refusal extends Error {
  constructor(
    readonly result: Failure,
    readonly checked: boolean,
  ) {
    super("操作未完成");
  }
}

async function post(
  path: string,
  signal: AbortSignal,
  body: InviteLocator | LoginRequest | undefined,
  headers: Record<string, string> = {},
) {
  const response = await fetch(path, {
    method: "POST",
    signal,
    cache: "no-store",
    credentials: "same-origin",
    redirect: "error",
    referrerPolicy: "no-referrer",
    headers: body ? { ...headers, "Content-Type": "application/json" } : headers,
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (path === webPaths.bootstrap || path === webPaths.begin) checkOpening(response);
  if (response.status === 429) {
    const deadline = retryTime(response.headers.get("retry-after"), Date.now());
    if (path === webPaths.restore || path === webPaths.locate) {
      const refusal = decode(await response.json(), 429);
      if (refusal.ok || refusal.error.code !== "RATE_LIMITED") throw new Unavailable();
    }
    throw new Unavailable(deadline);
  }
  if (path === webPaths.restore && response.ok && response.status !== 200) throw new Unavailable();
  const data: unknown = await response.json();
  if (!response.ok) {
    const failure = decode(data, response.status);
    if (!failure.ok) throw new Refusal(failure, response.headers.get("X-Session-Checked") === "1");
    throw new Unavailable();
  }
  if (
    !record(data) ||
    data.ok !== true ||
    data.version !== version ||
    typeof data.requestId !== "string" ||
    !data.requestId
  )
    throw new Unavailable();
  return data;
}

export async function csrf(signal: AbortSignal) {
  const data = await post(webPaths.bootstrap, signal, undefined);
  if (typeof data.csrfToken !== "string" || !data.csrfToken) throw new Unavailable();
  return {
    headers: { "X-CSRF-Token": data.csrfToken },
    combined: data.restoreWithSession === true,
  };
}

export function authorizationUrl(value: unknown): string {
  if (typeof value !== "string") throw new Unavailable();
  const url = new URL(value);
  if (
    url.origin !== "https://discord.com" ||
    url.pathname !== "/oauth2/authorize" ||
    url.username ||
    url.password ||
    url.hash ||
    !acceptsCallback(url)
  )
    throw new Unavailable();
  return url.href;
}

async function proof(entry: Invitation, signal: AbortSignal, headers: Record<string, string>) {
  if (entry.locator) {
    const expires = Date.now() + lifetime;
    try {
      const data = await post(
        webPaths.locate,
        signal,
        { version, locator: entry.locator },
        headers,
      );
      signal.throwIfAborted();
      if (typeof data.invitationRef !== "string" || !/^[\w-]{43}$/.test(data.invitationRef))
        throw new Unavailable();
      entry.remember(data.invitationRef, expires);
    } catch (error) {
      // 定位请求已经发出，响应丢失时不能再次兑换。
      if (error instanceof Unavailable && error.retryAt > 0) throw error;
      if (
        error instanceof Refusal &&
        error.result.error.status === 503 &&
        error.result.error.code === "AUTH_UNAVAILABLE"
      )
        throw error;
      entry.clear();
      return null;
    }
  }
  const ref = entry.reference;
  return ref ? { ...headers, "X-Invitation-Ref": ref } : null;
}

export const gateway: Gateway = {
  async session(signal, seat) {
    const response = await fetch(webPaths.session, {
      ...(seat ? { headers: { "X-Invitation-Ref": "seat" } } : {}),
      credentials: "same-origin",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      redirect: "error",
      signal,
    });
    checkOpening(response);
    if (response.status === 429)
      throw new Unavailable(retryTime(response.headers.get("retry-after"), Date.now()));
    const data: unknown = await response.json();
    const result = decode(data, response.status);
    if (!seat || !result.ok) return result;
    const intent = record(data) && data.invitationIntent;
    if (typeof intent !== "string" || !/^[\w-]{43}$/.test(intent)) return unavailableInvite();
    return { ...result, invitationIntent: intent };
  },
  async begin(request, entry, signal) {
    const invite = request.destination === "invite";
    if (invite && !entry.locator && !entry.reference) return unavailableInvite();
    try {
      const { headers } = await csrf(signal);
      const proofHeaders = invite ? await proof(entry, signal, headers) : headers;
      if (!proofHeaders) return unavailableInvite();
      const data = await post(webPaths.begin, signal, request, proofHeaders);
      const target = authorizationUrl(data.authorizationUrl);
      signal.throwIfAborted();
      if (invite) entry.mark("return");
      window.location.assign(target);
      return undefined;
    } catch (error) {
      if (error instanceof Refusal) {
        if (error.result.error.code === "UNAUTHORIZED") {
          if (invite) return unavailableInvite();
          throw new Unavailable();
        }
        return error.result;
      }
      throw error;
    }
  },
  async restore(entry, signal, verify, intent) {
    if (!entry.locator && !entry.reference) return unavailableInvite();
    let sent = false;
    try {
      const { headers, combined } = await csrf(signal);
      signal.throwIfAborted();
      // 只有服务端明确支持合并核验，才省略旧版的本人读取。
      if (!combined) {
        const session = await verify();
        if (!session?.ok) {
          if (!intent && session?.error.code === "AUTH_UNAVAILABLE") entry.mark("retry");
          return session;
        }
      }
      const proofHeaders = await proof(entry, signal, headers);
      if (!proofHeaders) return unavailableInvite();
      if (intent) proofHeaders["X-Invitation-Ref"] += `.${intent}`;
      signal.throwIfAborted();
      entry.mark("sent");
      sent = true;
      await post(webPaths.restore, signal, undefined, proofHeaders);
      entry.clear();
      return { joined: true };
    } catch (error) {
      if (error instanceof Refusal) {
        const { code, status } = error.result.error;
        if (
          sent &&
          !intent &&
          status === 401 &&
          error.checked &&
          (code === "UNAUTHORIZED" || code === "SESSION_EXPIRED")
        ) {
          entry.mark("login");
          return error.result;
        }
        if (code === "ROLE_REQUIRED" || code === "BANNED" || code === "CANCELLED")
          return error.result;
        if (status === 503 && code === "AUTH_UNAVAILABLE") {
          if (!intent) entry.mark("retry");
          throw new Unavailable();
        }
      } else if (!sent || (error instanceof Unavailable && error.retryAt > 0)) {
        // 本页可手动再试，刷新会丢失查座绑定，不能将已绑定的引用交给下一账号。
        if (!intent) entry.mark("retry");
        throw error;
      }
      // 发出后断网、未知消费结果和统一拒绝均终止本次恢复。
    }
    entry.clear();
    return unavailableInvite();
  },
  async logout(signal) {
    await post(webPaths.logout, signal, undefined, (await csrf(signal)).headers);
  },
};
export function unavailableInvite(): Failure {
  return {
    version,
    requestId: "local",
    ok: false,
    error: { code: "ROOM_UNAVAILABLE", status: 403, message: "" },
  };
}

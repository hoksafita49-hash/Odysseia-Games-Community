import type { AuthErrorCode } from "@odysseia/core";
import type { DiscordIdentity } from "@odysseia/core/server";
import { maxSessionSeconds, sha, type WebConfig } from "./ports.js";
import { memberRoute, rateLimits } from "./rate-limits.js";

export const scopes = ["identify", "guilds.members.read"] as const;
const api = "https://discord.com/api";
export class Denial extends Error {
  constructor(
    readonly code: AuthErrorCode,
    readonly retryAfterSeconds?: number,
    readonly reason?: "timeout" | "upstream",
  ) {
    super(code);
  }
}
// 仅供本机运维归类，禁止把响应正文带入异常或对外回包。
export class ExchangeRejected extends Denial {
  constructor(readonly category: "CLIENT" | "REQUEST" | "FORBIDDEN" | "UNAVAILABLE") {
    super("AUTH_UNAVAILABLE", undefined, "upstream");
  }
}
// 仅 Discord 明确拒绝当前凭据时标记来源。身份不符等其他失效不能作为同户换新依据。
export class UpstreamRevoked extends Denial {
  constructor() {
    super("SESSION_EXPIRED");
  }
}
export function snowflake(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[1-9]\d{0,19}$/.test(value) &&
    BigInt(value) <= 18446744073709551615n
  );
}
function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function unavailable(error?: unknown): never {
  const timeout = error instanceof Error && error.name === "TimeoutError";
  throw new Denial("AUTH_UNAVAILABLE", undefined, timeout ? "timeout" : "upstream");
}
async function readBody(response: Response) {
  try {
    return (await response.json()) as unknown;
  } catch (error) {
    return unavailable(error);
  }
}

export type Transport = (url: string, options: RequestInit) => Promise<Response>;

class GuildLimited extends Denial {}

/** 每个应用复用一个实例。限流期间不阻塞请求线程，也不重试换码。 */
export function discord(config: WebConfig, secret: string, send: Transport, now: () => number) {
  const basic = `Basic ${Buffer.from(`${config.clientId}:${secret}`).toString("base64")}`;
  const rules = config.rules.filter(({ roleIds }) => roleIds.length);
  const limits = rateLimits(
    now,
    rules.map(({ guildId }) => guildId),
  );
  async function request(
    path: string,
    options: RequestInit & { headers: { Authorization: string; "Content-Type"?: string } },
    guild?: string,
    fullCheck = false,
  ) {
    const target = {
      actor: sha(options.headers.Authorization),
      route: guild ? memberRoute : `${options.method ?? "GET"} ${path}`,
      ...(guild ? { guild } : {}),
    };
    function enforce(received?: "local" | "stop") {
      const { seconds, local } = limits.remaining(target, fullCheck);
      if (!seconds && !received) return;
      // 全局或范围不明的 429 即使读完正文时已到期，也必须终止本次核验。
      const Failure = local && received !== "stop" ? GuildLimited : Denial;
      throw new Failure("RATE_LIMITED", Math.max(0.001, seconds));
    }
    enforce();
    let response: Response;
    try {
      response = await send(api + path, {
        ...options,
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      });
    } catch (error) {
      return unavailable(error);
    }
    const received = await limits.observe(target, response);
    if (received) enforce(received);
    return response;
  }
  async function form(path: string, data: Record<string, string>) {
    return request(`/oauth2/${path}`, {
      method: "POST",
      headers: { Authorization: basic, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(data),
    });
  }
  async function get(access: string, guild?: string, fullCheck = false) {
    const response = await request(
      guild ? `/v10/users/@me/guilds/${guild}/member` : "/v10/users/@me",
      {
        headers: { Authorization: `Bearer ${access}` },
      },
      guild,
      fullCheck,
    );
    if (response.status === 401) throw new UpstreamRevoked();
    if (guild && response.status === 404) return null;
    if (!response.ok) return unavailable();
    const data = await readBody(response);
    if (!object(data)) return unavailable();
    return data;
  }
  async function exchange(verifier: string, code: string) {
    const start = now();
    const result = await form("token", {
      grant_type: "authorization_code",
      code,
      redirect_uri: config.redirectUri,
      code_verifier: verifier,
    });
    if (!result.ok) {
      if (result.status === 400 || result.status === 401) {
        const body: unknown = await result.json().catch(() => null);
        if (result.status === 400 && object(body) && body.error === "invalid_grant")
          throw new Denial("UNAUTHORIZED");
        throw new ExchangeRejected(
          object(body) && body.error === "invalid_client" ? "CLIENT" : "REQUEST",
        );
      }
      throw new ExchangeRejected(result.status === 403 ? "FORBIDDEN" : "UNAVAILABLE");
    }
    const data = await readBody(result);
    if (
      !object(data) ||
      typeof data.access_token !== "string" ||
      !/^[-A-Za-z0-9._~+/]+=*$/.test(data.access_token) ||
      typeof data.token_type !== "string" ||
      data.token_type.toLowerCase() !== "bearer" ||
      typeof data.scope !== "string" ||
      typeof data.expires_in !== "number" ||
      !Number.isSafeInteger(data.expires_in) ||
      data.expires_in <= 0
    )
      return unavailable();
    const granted = new Set(data.scope.split(/\s+/));
    if (granted.size !== scopes.length || !scopes.every((s) => granted.has(s)))
      throw new Denial("UNAUTHORIZED");
    return {
      accessToken: data.access_token,
      absoluteEnd:
        start + 1000 * Math.min(data.expires_in, config.sessionMaxSeconds ?? maxSessionSeconds),
    };
  }
  async function profile(token: string, fullCheck = false) {
    const me = await get(token, undefined, fullCheck);
    if (!me || !snowflake(me.id)) return unavailable();
    const displayName = me.global_name ?? me.username;
    if (typeof displayName !== "string" || !displayName.trim() || displayName.length > 256)
      return unavailable();
    const avatarUrl =
      typeof me.avatar === "string" && /^(?:a_)?[a-f0-9]{32}$/.test(me.avatar)
        ? `https://cdn.discordapp.com/avatars/${me.id}/${me.avatar}.png`
        : null;
    return { discordId: me.id, displayName, avatarUrl };
  }
  async function qualify(
    user: Awaited<ReturnType<typeof profile>>,
    token: string,
  ): Promise<DiscordIdentity> {
    const identity = { ...user, policyVersion: config.policyVersion };
    if (config.loopback === true && user.discordId === config.developerId)
      return { ...identity, guildId: null, roleIds: [] };
    let uncertain: Denial | undefined;
    const blocked: string[] = [];
    for (const { guildId, roleIds } of rules) {
      try {
        const member = await get(token, guildId);
        if (!member) continue;
        if (
          member.user !== undefined &&
          (!object(member.user) || member.user.id !== user.discordId)
        )
          return unavailable();
        if (!Array.isArray(member.roles) || !member.roles.every(snowflake)) return unavailable();
        const roles = member.roles;
        const matched = roleIds.filter((role) => roles.includes(role));
        if (matched.length) return { ...identity, guildId, roleIds: matched };
      } catch (e) {
        if (!(e instanceof Denial)) return unavailable(e);
        if (e instanceof GuildLimited) {
          blocked.push(guildId);
          continue;
        }
        if (e.code !== "AUTH_UNAVAILABLE") throw e;
        if (!uncertain || e.reason === "timeout") uncertain = e;
      }
    }
    if (blocked.length) {
      const wait = limits.retryMembers(sha(`Bearer ${token}`), blocked, !uncertain);
      throw new Denial("RATE_LIMITED", wait);
    }
    throw uncertain ?? new Denial("ROLE_REQUIRED");
  }
  async function revoke(token: string) {
    const result = await form("token/revoke", { token, token_type_hint: "access_token" });
    if (!result.ok) unavailable();
  }
  return { exchange, profile, qualify, revoke };
}

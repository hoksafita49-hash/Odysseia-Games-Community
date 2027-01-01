import { randomBytes } from "node:crypto";
import type { AuthStore, OAuthTransaction, StoredSession } from "@odysseia/core/server";
import { vi } from "vitest";
import { createWebOAuth, newPreSession, type WebConfig } from "../src/index.js";

export const config: WebConfig = {
  clientId: "101",
  policyVersion: 1,
  developerId: "90",
  appOrigin: "http://127.0.0.1:5173",
  redirectUri: "http://127.0.0.1:3000/api/v1/auth/discord/callback",
  loopback: true,
  rules: [
    { guildId: "111", roleIds: ["11", "12"] },
    { guildId: "222", roleIds: ["22"] },
  ],
};
export const random = () => randomBytes(32).toString("base64url");
export const userId = "18446744073709551615";
// 故障注入与在途竞争需要真的走到上游。普通玩家路径仍用默认策略。
export const recheck = { ...config, qualificationMaxSeconds: 0 };

/** 仅在单进程测试内模拟事务的同步部分，无持久化、HTTP 服务或真实凭据。 */
export function harness(settings = config) {
  const clock = { ms: 1_000_000 };
  const now = () => clock.ms;
  // 模拟存储统一分配序号，不能用回调时间替代事务发起顺序。
  let order = 0n;
  const withdrawn = new Map<
    string,
    Pick<StoredSession, "sessionId" | "discordId" | "accountId" | "authVersion" | "idleUntil"> & {
      order: bigint;
    }
  >();
  const pending = new Map<string, OAuthTransaction & { authorizationOrder?: string }>(),
    sessions = new Map<string, StoredSession>();
  const accounts = new Set<string>(),
    successors = new Map<string, string>();
  let banned = false;
  const status = {
    accountId: "account",
    authVersion: 1,
    get banned() {
      return banned;
    },
    set banned(value: boolean) {
      // 与 003_ban_version 同向。解除封禁不回退版本。
      if (value && !banned) this.authVersion++;
      banned = value;
    },
  };
  function liveHead(key: string) {
    const row = sessions.get(key);
    return row && now() < Math.min(row.idleUntil, row.expiresAt) ? row : null;
  }
  function current(key: string) {
    const row = liveHead(key);
    return row &&
      !status.banned &&
      row.accountId === status.accountId &&
      row.authVersion === status.authVersion
      ? row
      : null;
  }
  const store: AuthStore & { revokeUpstream?(key: string): Promise<boolean> } = {
    async insertTransaction(p) {
      if (pending.has(p.stateHash)) throw Error("冲突");
      pending.set(p.stateHash, { ...p, authorizationOrder: String(++order) });
    },
    async consumeTransaction(key, browser) {
      const p = pending.get(key);
      if (!p || p.preSessionHash !== browser || p.expiresAt <= now()) return null;
      pending.delete(key);
      return p;
    },
    async account(id) {
      return accounts.has(id) ? { ...status } : null;
    },
    async issue(input) {
      const { discordId, previousHash, expected, session } = input;
      // 仅全新 OAuth 签发可替换同户较低版本。旧摘要读取、续期仍严格匹配当前版本。
      if (previousHash === session.sessionHash) return "SESSION_EXPIRED";
      const marker = previousHash && withdrawn.get(previousHash);
      if (marker) {
        const sequence = "authorizationOrder" in input ? input.authorizationOrder : undefined;
        if (
          !expected ||
          marker.idleUntil <= now() ||
          marker.discordId !== discordId ||
          marker.accountId !== expected.accountId ||
          marker.authVersion !== expected.authVersion ||
          typeof sequence !== "string" ||
          !/^[1-9]\d{0,18}$/.test(sequence) ||
          BigInt(sequence) > 9223372036854775807n ||
          BigInt(sequence) <= marker.order
        )
          return "SESSION_EXPIRED";
      } else if (previousHash !== undefined && !current(previousHash)) {
        const prior = liveHead(previousHash);
        if (
          !prior ||
          status.banned ||
          !expected ||
          prior.discordId !== discordId ||
          prior.accountId !== expected.accountId ||
          prior.authVersion >= expected.authVersion
        )
          return "SESSION_EXPIRED";
      }
      if (
        expected
          ? !accounts.has(discordId) ||
            expected.accountId !== status.accountId ||
            expected.authVersion !== status.authVersion
          : accounts.has(discordId)
      )
        return "SESSION_EXPIRED";
      if (status.banned || expected?.banned) return "BANNED";
      if (session.idleUntil <= now() || session.idleUntil > session.expiresAt)
        throw Error("会话时间无效");
      const priorSession =
        previousHash === undefined
          ? undefined
          : (sessions.get(previousHash) ?? withdrawn.get(previousHash));
      if (previousHash !== undefined) {
        withdrawn.delete(previousHash);
        sessions.delete(previousHash);
        successors.set(previousHash, session.sessionHash);
      }
      accounts.add(discordId);
      const { accountId, authVersion } = status;
      sessions.set(session.sessionHash, {
        sessionId: priorSession?.sessionId ?? random(),
        discordId,
        accountId,
        authVersion,
        ...session,
      });
      return { accountId, authVersion, expiresAt: session.expiresAt };
    },
    async read(key) {
      return current(key);
    },
    async rotate(key, next) {
      const old = current(key);
      if (
        !old ||
        key === next.sessionHash ||
        next.expiresAt > old.expiresAt ||
        next.idleUntil <= now() ||
        next.idleUntil > next.expiresAt
      )
        return false;
      sessions.delete(key);
      successors.set(key, next.sessionHash);
      sessions.set(next.sessionHash, { ...old, ...next });
      return true;
    },
    async revokeUpstream(key) {
      // 与数据库一致，封禁或版本变更不能阻止当前摘要记录上游撤权。
      const row = liveHead(key);
      if (!row) return false;
      const { sessionId, discordId, accountId, authVersion, idleUntil } = row;
      sessions.delete(key);
      withdrawn.set(key, {
        sessionId,
        discordId,
        accountId,
        authVersion,
        idleUntil,
        order: ++order,
      });
      return true;
    },
    async revoke(key) {
      let current = key;
      while (successors.has(current)) current = successors.get(current) ?? current;
      const removed = sessions.get(current) ?? withdrawn.get(current);
      if (!removed) return null;
      withdrawn.delete(current);
      sessions.delete(current);
      return { sessionId: removed.sessionId, sessionHash: current };
    },
  };
  const access = random(),
    refresh = random();
  const upstream = {
    user: { id: userId, username: "隔离玩家", avatar: null },
    grant: {
      access_token: access,
      refresh_token: refresh,
      token_type: "Bearer",
      scope: "guilds.members.read identify",
      expires_in: 86400,
    },
    members: new Map<string, string[] | number>([
      ["111", ["12"]],
      ["222", 404],
    ]),
  };
  const transport = vi.fn(async (url: string, _options: RequestInit): Promise<Response> => {
    if (url.endsWith("/token")) return Response.json(upstream.grant);
    if (url.endsWith("/revoke")) return new Response(null, { status: 200 });
    if (url.endsWith("/@me")) return Response.json(upstream.user);
    const id = /guilds\/(\d+)\/member$/.exec(url)?.[1];
    const roles = id ? upstream.members.get(id) : undefined;
    if (Array.isArray(roles)) return Response.json({ roles });
    return new Response(null, { status: roles ?? 500 });
  });
  const key = randomBytes(32);
  const auth = createWebOAuth({ kind: "fixture", store, config: settings, transport, now, key });
  function browser(previous?: string) {
    const preSession = newPreSession();
    let value = "";
    const adapter = auth;
    async function start(invitationRef?: string) {
      const { authorizationUrl } = await adapter.begin({
        request: { version: 1, destination: invitationRef ? "invite" : "home" },
        preSession,
        ...(invitationRef ? { invitationRef } : {}),
      });
      const url = new URL(authorizationUrl);
      const state = url.searchParams.get("state") ?? "";
      const callback = { preSession, state, result: { code: random() } };
      return {
        url,
        callback,
        finish: async () => {
          const result = await adapter.finish({ ...callback, cookie: previous, requestId: "test" });
          if (result.cookie?.kind === "set") value = result.cookie.value;
          return result.decision;
        },
      };
    }
    const cookie = () => value;
    const input = (raw = cookie()) => ({ cookie: raw, requestId: "test" });
    const session = (raw = cookie()) => adapter.session(input(raw));
    return { adapter, preSession, start, cookie, input, session };
  }
  return {
    browser,
    auth,
    pending,
    sessions,
    accounts,
    store,
    upstream,
    transport,
    clock,
    status,
    access,
    refresh,
    key,
  };
}

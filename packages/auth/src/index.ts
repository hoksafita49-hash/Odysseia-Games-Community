import { createHash } from "node:crypto";
import { channel } from "node:diagnostics_channel";
import type { AuthErrorCode } from "@odysseia/core";
import {
  type AuthLoss,
  type AuthStore,
  type DiscordIdentity,
  type FinishReply,
  parseLoginRequest,
  failure as publicFailure,
  renewalDue,
  type SessionReply,
  type SessionWrite,
  sessionIdleMs,
  type WebAuthBridge,
} from "@odysseia/core/server";
import {
  Denial,
  discord,
  ExchangeRejected,
  scopes,
  snowflake,
  type Transport,
  UpstreamRevoked,
} from "./discord.js";
import {
  inviteRef,
  maxSessionSeconds,
  opaque,
  random,
  secretBox,
  sessionData,
  sessionHandles,
  sha,
  transactionData,
  type WebConfig,
} from "./ports.js";
import { validCode } from "./security.js";

export type { WebConfig } from "./ports.js";
export { csrfToken, newPreSession, parseCallback, validWrite } from "./security.js";

type AccessProof = (invitationKey: string, discordId: string) => Promise<boolean>;
type Callback = Parameters<WebAuthBridge["complete"]>[0];
type Session = Parameters<WebAuthBridge["session"]>[0];
const loginFailure = channel("odysseia.oauth.failure");
const transactionTtl = 300_000;
function denied(code: AuthErrorCode) {
  return { ok: false, code } as const;
}
function failure(e: unknown) {
  if (!(e instanceof Denial)) return denied("AUTH_UNAVAILABLE");
  return {
    ...denied(e.code),
    ...(e.retryAfterSeconds !== undefined ? { retryAfterSeconds: e.retryAfterSeconds } : {}),
    ...(e.reason ? { reason: e.reason } : {}),
  };
}

function validate(config: WebConfig) {
  const maxAge = 2 * 3600;
  const age = config.qualificationMaxSeconds ?? maxAge;
  const refresh = config.qualificationRefreshSeconds ?? 3600;
  const session = config.sessionMaxSeconds ?? maxSessionSeconds;
  const local = config.loopback === true;
  const site = new URL(config.appOrigin);
  const callback = new URL(config.redirectUri);
  if (
    !Number.isSafeInteger(age) ||
    age < 0 ||
    age > maxAge ||
    !Number.isSafeInteger(refresh) ||
    refresh < 1 ||
    refresh > maxAge ||
    !Number.isSafeInteger(session) ||
    session < 1 ||
    session > maxSessionSeconds ||
    !snowflake(config.clientId) ||
    !Number.isSafeInteger(config.policyVersion) ||
    config.policyVersion < 1 ||
    Object.hasOwn(config, "privateBetaDiscordIds") ||
    (config.developerId !== undefined && (!local || !snowflake(config.developerId))) ||
    (!local && (!config.rules.length || config.rules.some((rule) => !rule.roleIds.length))) ||
    site.origin !== config.appOrigin ||
    config.redirectUri !== `${callback.origin}/api/v1/auth/discord/callback` ||
    (local
      ? site.origin !== "http://127.0.0.1:5173" || callback.origin !== "http://127.0.0.1:3000"
      : site.protocol !== "https:" || callback.origin !== site.origin) ||
    !config.rules.every((rule) => snowflake(rule.guildId) && rule.roleIds.every(snowflake))
  )
    throw Error("认证配置无效");
  return { lifetime: age * 1000, interval: Math.min(refresh, age) * 1000 };
}

export type Options = { config: WebConfig; store: AuthStore; key: Uint8Array } & (
  | { kind: "discord"; clientSecret: string; transport?: never; now?: never }
  | { kind: "fixture"; clientSecret?: never; transport: Transport; now?: () => number }
);

// 远程入口与本机测试入口分开装配。服务器和身份组必须成对匹配。
export function createCommunityOAuth(options: Extract<Options, { kind: "discord" }>) {
  if (options.kind !== "discord" || options.config.loopback) throw Error("缺少内测准入条件");
  return createWebOAuth(options);
}

export function createWebOAuth(options: Options) {
  const { kind, store } = options;
  const config = structuredClone(options.config);
  const { lifetime, interval } = validate(config);
  if (kind === "fixture") {
    if (
      process.env.NODE_ENV !== "test" ||
      options.clientSecret !== undefined ||
      typeof options.transport !== "function"
    )
      throw Error("隔离适配器仅供测试");
  } else if (
    kind !== "discord" ||
    process.env.NODE_ENV === "test" ||
    options.transport !== undefined ||
    options.now !== undefined ||
    !options.clientSecret?.trim()
  ) {
    throw Error("认证模式或配置无效");
  }
  const now = options.now ?? Date.now;
  const upstream = discord(
    config,
    options.clientSecret ?? random(),
    options.transport ?? fetch,
    now,
  );

  const box = secretBox(options.key);
  const binding = sha(
    JSON.stringify([
      config.clientId,
      config.redirectUri,
      config.policyVersion,
      config.appOrigin,
      kind,
      // 远程规则改变时，即使策略号未同步，旧登录事务和旧会话也不能沿用。
      ...(config.loopback ? [] : ["guild-role", config.rules.map((r) => [r.guildId, r.roleIds])]),
    ]),
  );
  // 句柄只证明签发来源。策略变化可通过新授权替换旧会话，但旧凭据不能读、续签或进桌。
  // 载荷与登录事务仍绑定完整策略。升级时兼容现有同策略签发的句柄，不跨来源回退。
  const previousHandles = sessionHandles(options.key, binding);
  const handles = config.loopback
    ? previousHandles
    : sessionHandles(
        options.key,
        sha(
          JSON.stringify([
            "site-1",
            config.clientId,
            config.appOrigin,
            config.redirectUri,
            kind,
            config.rules.map((r) => r.guildId),
          ]),
        ),
      );
  // 远程共用应用时，先按当前来源和准入配置隔离一次性消费，再保留原事务终检。
  const stateKey = (state: string) => (config.loopback ? sha(state) : sha(`${binding}:${state}`));
  const localCookie = (value: unknown): value is string =>
    opaque(value) &&
    (config.loopback === true || handles.owns(value) || previousHandles.owns(value));
  // 每个适配器持有一份不可变策略。摘要只索引资格，绝不替代本地登录校验。
  type Proof = { identity: DiscordIdentity; version: number; until: number; refreshAt: number };
  const proofs = new Map<string, Proof>();
  const listeners = new Set<(event: AuthLoss) => void>();
  function notify(event: AuthLoss) {
    Object.freeze(event);
    for (const listener of [...listeners]) {
      try {
        listener(event);
      } catch {
        // 单个监听器异常不能阻止其余连接失效或中断后续存储写入。
      }
    }
  }
  // 401 已确认而存储尚未确认写入时，不能从同一摘要重新发起核验或换签。
  const revoking = new Map<string, number>();
  // 只保留在途操作。同户撤组跨会话生效，凭据撤权只沿普通换签移动。
  type Review = {
    step?: "TOKEN" | "PROFILE" | "ACCOUNT" | "MEMBER" | "ISSUE";
    member?: string;
    head?: string;
    lost?: "ROLE_REQUIRED" | "SESSION_EXPIRED";
    // 仅在签发或续签交付前保留。若已被显式注销，撤回本次交付。
    issuing?: { from: string | undefined; to: string };
  };
  const pending = new Set<Review>();
  function track(review: Review) {
    pending.add(review);
    return review;
  }
  function ensureCurrent(review: Review) {
    if (review.lost) throw new Denial(review.lost);
  }
  let sweepAt = 0;
  function remember(session: SessionWrite, identity: DiscordIdentity, version: number, at: number) {
    const { sessionHash: key, idleUntil } = session;
    if (at >= sweepAt) {
      for (const [id, entry] of proofs) if (entry.until <= at) proofs.delete(id);
      for (const [id, end] of revoking) if (end <= at) revoking.delete(id);
      sweepAt = at + 60_000;
    }
    // 用随机会话摘要把复核分散在周期的最后 10%，无需为每位玩家创建定时器。
    const spread = Number.parseInt(key.slice(0, 4), 16) / 65536;
    proofs.set(key, {
      identity: structuredClone(identity),
      version,
      // 零复用时只为待提交的操作保留撤组判据，不可据此跳过下次上游核验。
      until: lifetime ? at + lifetime : idleUntil,
      refreshAt: at + Math.floor(interval * (1 - spread / 10)),
    });
  }
  function proof(key: string) {
    const p = proofs.get(key);
    if (p && now() >= p.until) {
      proofs.delete(key);
      return undefined;
    }
    return p;
  }
  async function qualify(user: Parameters<typeof upstream.qualify>[0], access: string) {
    try {
      return await upstream.qualify(user, access);
    } catch (error) {
      // 跨浏览器共享已确认的撤组事实，不把超时、限流当作失权。
      if (error instanceof Denial && error.code === "ROLE_REQUIRED") {
        for (const review of pending)
          if (review.member === user.discordId) review.lost ??= "ROLE_REQUIRED";
        for (const [id, item] of proofs)
          if (item.identity.discordId === user.discordId) proofs.delete(id);
        notify({ role: user.discordId });
      }
      throw error;
    }
  }
  const begin: WebAuthBridge["begin"] = async ({ request, preSession, invitationRef }) => {
    try {
      const parsed = parseLoginRequest(request);
      if (
        !parsed ||
        !opaque(preSession) ||
        (parsed.destination === "invite" ? !inviteRef(invitationRef) : invitationRef !== undefined)
      )
        throw new Denial("UNAUTHORIZED");
      const state = random(),
        verifier = random();
      const fields = {
        binding,
        stateHash: stateKey(state),
        preSessionHash: sha(preSession),
        expiresAt: now() + transactionTtl,
        destination: parsed.destination,
        ...(invitationRef ? { invitationRef } : {}),
      };
      await store.insertTransaction({
        ...fields,
        verifierBox: box.seal(verifier, transactionData(fields)),
      });
      const url = new URL("https://discord.com/oauth2/authorize");
      url.search = new URLSearchParams({
        client_id: config.clientId,
        response_type: "code",
        scope: scopes.join(" "),
        state,
        redirect_uri: config.redirectUri,
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        code_challenge_method: "S256",
      }).toString();
      return { authorizationUrl: url.href };
    } catch (e) {
      throw e instanceof Denial ? e : new Denial("AUTH_UNAVAILABLE");
    }
  };
  async function verify({ state, preSession, result }: Callback, review: Review) {
    if (!opaque(state) || !opaque(preSession)) throw new Denial("UNAUTHORIZED");
    const key = stateKey(state),
      browser = sha(preSession);
    const tx = await store.consumeTransaction(key, browser);
    if (
      !tx ||
      tx.preSessionHash !== browser ||
      tx.stateHash !== key ||
      tx.binding !== binding ||
      !(tx.expiresAt > now())
    )
      throw new Denial("UNAUTHORIZED");
    // 仅使用存储在消费事务时返回的发起序号，保留十进制精度，不能由回调参数或时钟推算。
    const order = "authorizationOrder" in tx ? tx.authorizationOrder : undefined;
    if (order !== undefined && (typeof order !== "string" || !/^[1-9]\d*$/.test(order)))
      throw new Denial("AUTH_UNAVAILABLE");
    const verifier = box.open(tx.verifierBox, transactionData(tx));
    if (!result || Object.keys(result).length !== 1 || !opaque(verifier))
      throw new Denial("UNAUTHORIZED");
    if ("cancelled" in result)
      throw new Denial(result.cancelled === true ? "CANCELLED" : "UNAUTHORIZED");
    if (!validCode(result.code)) throw new Denial("UNAUTHORIZED");
    review.step = "TOKEN";
    const grant = await upstream.exchange(verifier, result.code);
    review.step = "PROFILE";
    const user = await upstream.profile(grant.accessToken, true);
    review.member = user.discordId;
    review.step = "ACCOUNT";
    const expected = await store.account(user.discordId);
    if (expected?.banned) throw new Denial("BANNED");
    review.step = "MEMBER";
    const identity = await qualify(user, grant.accessToken);
    const verifiedAt = now();
    if (now() >= Math.min(tx.expiresAt, grant.absoluteEnd)) throw new Denial("SESSION_EXPIRED");
    return {
      decision: { ok: true as const, identity, target: tx.destination },
      verifiedAt,
      expected,
      order,
      startedAt: tx.expiresAt - transactionTtl,
      grant,
      ref: tx.invitationRef ? sha(`${preSession}:${tx.invitationRef}`) : undefined,
    };
  }
  function issueData(id: string, access: string, ref: string | undefined, expiresAt: number) {
    const idleUntil = Math.min(now() + sessionIdleMs, expiresAt);
    const value = handles.create(idleUntil);
    const fields = {
      sessionHash: sha(value),
      idleUntil,
      expiresAt,
    };
    const session: SessionWrite = {
      ...fields,
      payloadBox: box.seal(JSON.stringify([access, ref ?? null]), sessionData(binding, id, fields)),
    };
    return { session, cookie: { kind: "set" as const, value, expiresAt: idleUntil } };
  }
  const finish: WebAuthBridge["finish"] = async (input): Promise<FinishReply> => {
    const review = track({});
    try {
      if (input.cookie !== undefined && !localCookie(input.cookie))
        throw new Denial("UNAUTHORIZED");
      const { decision, grant, expected, ref, startedAt, order, verifiedAt } = await verify(
        input,
        review,
      );
      review.step = "ISSUE";
      ensureCurrent(review);
      // 仅新事务开始前已经自然到期的残留值可忽略。查无记录也可能是并发注销或轮换。
      const previous =
        input.cookie &&
        !handles.expiredAtStart(input.cookie, startedAt) &&
        !previousHandles.expiredAtStart(input.cookie, startedAt)
          ? { previousHash: sha(input.cookie) }
          : {};
      const discordId = decision.identity.discordId;
      const { cookie, session } = issueData(discordId, grant.accessToken, ref, grant.absoluteEnd);
      review.issuing = { from: previous.previousHash, to: session.sessionHash };
      // 解封不恢复旧版本。只有已消费的新授权可携当前账户快照和前序摘要交给存储锁内重签。
      const issued = await store.issue({
        discordId,
        expected,
        session,
        ...previous,
        ...(order === undefined ? {} : { authorizationOrder: order }),
      });
      // 不能去掉 previousHash 重签，也不能清掉另一响应可能已经写入的后继。
      if (issued === "SESSION_EXPIRED" || issued === "BANNED") return { decision: denied(issued) };
      if (
        !issued ||
        issued.expiresAt !== session.expiresAt ||
        !Number.isSafeInteger(issued.authVersion) ||
        issued.authVersion < 1 ||
        !issued.accountId ||
        (expected !== null &&
          (issued.accountId !== expected.accountId || issued.authVersion !== expected.authVersion))
      )
        throw new Denial("AUTH_UNAVAILABLE");
      if (previous.previousHash) expireReads(previous.previousHash, "reissued");
      if (!review.issuing) return { decision: denied("SESSION_EXPIRED") };
      if (review.lost) {
        // 仅清理这次新签、尚未交付的摘要，不触碰同户其他登录。
        await store.revoke(session.sessionHash);
        return { decision: denied(review.lost) };
      }
      remember(session, decision.identity, issued.authVersion, verifiedAt);
      return { decision, cookie };
    } catch (e) {
      const decision = failure(e);
      if (decision.code === "AUTH_UNAVAILABLE" && loginFailure.hasSubscribers) {
        // 仅固定枚举。不能把异常、上游输入、授权身份及回调参数交给诊断订阅者。
        const reason =
          e instanceof ExchangeRejected
            ? e.category
            : e instanceof Denial
              ? e.reason === "timeout"
                ? "TIMEOUT"
                : "UPSTREAM"
              : "INTERNAL";
        loginFailure.publish(`${review.step ?? "TRANSACTION"}_${reason}`);
      }
      return { decision };
    } finally {
      pending.delete(review);
    }
  };
  async function credentials(key: string) {
    const s = await store.read(key);
    if (!s) return null;
    if (s.sessionHash !== key || !(Math.min(s.expiresAt, s.idleUntil) > now()))
      throw new Denial("SESSION_EXPIRED");
    const account = await store.account(s.discordId);
    if (account?.banned) throw new Denial("BANNED");
    if (!account || account.authVersion !== s.authVersion || account.accountId !== s.accountId)
      throw new Denial("SESSION_EXPIRED");
    const data = sessionData(binding, s.discordId, s);
    let raw: string;
    try {
      raw = box.open(s.payloadBox, data);
    } catch (error) {
      // 内测切换策略后，旧会话不能按当前绑定使用。仅提示重新授权，不回退策略或清除后继。
      if (!config.loopback) throw new Denial("SESSION_EXPIRED");
      throw error;
    }
    const payload: unknown = JSON.parse(raw);
    if (
      !Array.isArray(payload) ||
      typeof payload[0] !== "string" ||
      !(
        payload[1] === null ||
        (typeof payload[1] === "string" && /^[0-9a-f]{64}$/.test(payload[1]))
      )
    )
      throw new Denial("SESSION_EXPIRED");
    return { s, access: payload[0] as string, ref: payload[1] as string | null };
  }
  // 冷启动、资格到期及后台复核共享同一笔在途请求，原席不携带组权限。
  const flights = new Map<string, { task: ReturnType<typeof upstream.qualify>; review: Review }>();
  async function refreshIdentity(
    key: string,
    access: string,
    id: string,
    version: number,
    seat: boolean,
    review: Review,
  ) {
    const name = JSON.stringify([key, id, version, config.policyVersion, seat]);
    const running = flights.get(name);
    if (running && !running.review.lost) return running.task;
    const task = upstream.profile(access, !seat).then(async (user) => {
      if (user.discordId !== id) throw new Denial("SESSION_EXPIRED");
      if (!seat) return qualify(user, access);
      // 原席只证明本人，房间另核对局与座位。
      return { ...user, policyVersion: config.policyVersion, guildId: null, roleIds: [] };
    });
    flights.set(name, { task, review });
    try {
      return await task;
    } finally {
      if (flights.get(name)?.task === task) flights.delete(name);
    }
  }
  function expireReads(key: string, reason: "reissued" | "revoked") {
    proofs.delete(key);
    for (const review of pending) {
      if (review.head !== key) continue;
      review.lost = "SESSION_EXPIRED";
      // 重签后迟到的 401 仍归旧凭据。已经撤销的凭据不再重复通知。
      if (reason === "revoked") delete review.head;
    }
  }
  function loseSession(key: string, sessionId?: string) {
    expireReads(key, "revoked");
    // 显式注销可能先于写入回执。此时旧页仍按前序摘要读取，只撤回同一笔交接。
    for (const review of pending) {
      if (review.issuing?.to !== key) continue;
      if (sessionId && review.issuing.from) expireReads(review.issuing.from, "revoked");
      delete review.issuing;
      break;
    }
    notify(sessionId ? { revoked: key, sessionId } : { revoked: key });
  }
  async function invalidate(key: string, s: SessionWrite, revoked: boolean) {
    if (revoked) {
      revoking.set(key, s.expiresAt);
      loseSession(key);
      if (store.revokeUpstream) {
        await store.revokeUpstream(key);
        revoking.delete(key);
        return;
      }
    }
    // 旧存储或本人身份不符时沿用条件作废，不产生可换新的撤权记录。
    proofs.delete(key);
    const tombstone = {
      sessionHash: sha(random()),
      idleUntil: s.idleUntil,
      expiresAt: s.expiresAt,
      payloadBox: "revoked",
    };
    if (await store.rotate(key, tombstone)) await store.revoke(tombstone.sessionHash);
    if (revoked) revoking.delete(key);
  }
  async function checkSession(
    { cookie }: Session,
    mode: "read" | "renew" | "seat" | "rotate" | "refresh",
    authorize?: AccessProof,
  ): Promise<SessionReply> {
    if (!localCookie(cookie))
      return { decision: denied(cookie ? "SESSION_EXPIRED" : "UNAUTHORIZED") };
    const key = sha(cookie);
    if (revoking.has(key)) return { decision: denied("SESSION_EXPIRED") };
    const review = track({ head: key });
    try {
      const record = await credentials(key);
      // 旧摘要仍可显式注销整条链。普通读未命中时不可连带撤销后继。
      if (!record || review.head !== key) return { decision: denied("SESSION_EXPIRED") };
      ensureCurrent(review);
      const { s, access, ref } = record;
      if (mode !== "seat") review.member = s.discordId;
      const saved = proof(key);
      const hit =
        lifetime > 0 &&
        saved &&
        saved.version === s.authVersion &&
        saved.identity.discordId === s.discordId &&
        mode !== "rotate" &&
        mode !== "refresh";
      let identity: DiscordIdentity;
      try {
        if (hit) {
          identity = structuredClone(saved.identity);
          if (mode === "seat") identity = { ...identity, guildId: null, roleIds: [] };
        } else {
          identity = await refreshIdentity(
            key,
            access,
            s.discordId,
            s.authVersion,
            mode === "seat",
            review,
          );
          const at = now();
          // 只在可能等过网络时复读。注销、轮换或封禁胜出时，丢弃迟到的上游结果。
          if (!(await credentials(key)) || review.head !== key)
            return { decision: denied("SESSION_EXPIRED") };
          ensureCurrent(review);
          if (mode !== "seat") remember(s, identity, s.authVersion, at);
        }
      } catch (e) {
        if (e instanceof UpstreamRevoked && review.head) await invalidate(review.head, s, true);
        else if (e instanceof Denial && e.code === "SESSION_EXPIRED" && !review.lost)
          await invalidate(key, s, false);
        throw e;
      }
      const decision = { ok: true as const, identity, target: "home" as const };
      if (
        authorize &&
        (!ref ||
          (await authorize(ref, s.discordId)) !== true ||
          !(await credentials(key)) ||
          (lifetime > 0 && !proof(key)))
      )
        return { decision: denied("UNAUTHORIZED") };
      ensureCurrent(review);
      if (review.head !== key) return { decision: denied("SESSION_EXPIRED") };
      if (mode === "rotate" || (mode === "renew" && renewalDue(s.idleUntil, s.expiresAt, now()))) {
        const next = issueData(s.discordId, access, ref ?? undefined, s.expiresAt);
        review.issuing = { from: key, to: next.session.sessionHash };
        if (!(await store.rotate(key, next.session)))
          return { decision: denied("SESSION_EXPIRED") };
        const prior = proof(key);
        proofs.delete(key);
        if (!review.issuing) return { decision: denied("SESSION_EXPIRED") };
        const head = next.session.sessionHash;
        for (const other of pending) if (other.head === key) other.head = head;
        // 轮换已写入而回执尚未返回时，旧摘要的条件撤销可能未命中。
        if (review.lost) {
          // 普通换签已提交。仅交接原席身份证明，不迁移准入资格或签发成功决定。
          if (mode === "renew" && review.lost === "ROLE_REQUIRED")
            return { decision: denied(review.lost), cookie: next.cookie };
          if (review.lost === "SESSION_EXPIRED") await invalidate(head, next.session, true);
          else await store.revoke(head);
          return { decision: denied(review.lost) };
        }
        // 换签只移动原资格，决不能从换签时刻重新计算资格寿命。
        if (prior) proofs.set(next.session.sessionHash, prior);
        return { decision, cookie: next.cookie };
      }
      return { decision };
    } catch (e) {
      return { decision: failure(e) };
    } finally {
      pending.delete(review);
    }
  }
  async function logout({ cookie }: Session) {
    if (!localCookie(cookie)) return;
    try {
      // 旧页也能注销换签后的会话。只有存储知道提交时实际删除的是哪一代。
      const removed = await store.revoke(sha(cookie));
      if (removed) loseSession(removed.sessionHash, removed.sessionId);
    } catch {
      throw new Denial("AUTH_UNAVAILABLE");
    }
  }
  async function disconnect(input: Session) {
    if (!localCookie(input.cookie)) throw new Denial("UNAUTHORIZED");
    try {
      const record = await credentials(sha(input.cookie));
      if (!record) throw new Denial("SESSION_EXPIRED");
      await logout(input);
      await upstream.revoke(record.access);
    } catch (e) {
      throw e instanceof Denial ? e : new Denial("AUTH_UNAVAILABLE");
    }
  }
  const bridge: WebAuthBridge = {
    kind,
    onLoss(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    qualified: (cookie) => !!proof(sha(cookie)),
    async refreshOnline(cookie) {
      if (!lifetime) return;
      const p = proof(sha(cookie));
      if (!p || p.refreshAt > now()) return;
      // 上游故障只推迟下一次后台核验，不延长旧资格，不为心跳续签。
      p.refreshAt = now() + 60_000;
      await checkSession({ cookie, requestId: "refresh" }, "refresh");
    },
    begin,
    finish,
    logout,
    async complete(input) {
      const review = track({});
      try {
        const { decision } = await verify(input, review);
        ensureCurrent(review);
        return decision;
      } catch (e) {
        return failure(e);
      } finally {
        pending.delete(review);
      }
    },
    async session(input) {
      return (await checkSession(input, "read")).decision;
    },
    // 失败的读取不拥有浏览器此刻的同名 Cookie。只有轮换胜者写入，显式退出由 HTTP 清除。
    inspect: (input) => checkSession(input, "renew"),
  };
  return {
    ...bridge,
    disconnect,
    rotate: (input: Session) => checkSession(input, "rotate"),
    originalSeat: (input: Session) => checkSession(input, "seat"),
    async invite(input: Session, authorize: AccessProof) {
      if (
        typeof authorize === "function" &&
        (await checkSession(input, "read", authorize)).decision.ok
      )
        return { ok: true as const, returnTo: "/invite" as const };
      return publicFailure("ROOM_UNAVAILABLE", input.requestId);
    },
  };
}

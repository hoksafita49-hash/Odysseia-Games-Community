import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { type AuthErrorCode, type ErrorCode, webPaths as path, version } from "@odysseia/core";
import {
  type AuthAdapter,
  type AuthDecision,
  type AuthDenial,
  type CookieInstruction,
  failure,
  parseLoginRequest,
  projectLogin,
  returnPath,
  type WebAuthBridge,
} from "@odysseia/core/server";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Config } from "./config.js";
import { InvitationNotSent, type Services } from "./services.js";

// 上游可能给出小数秒。无可信时长时沿用认证层的最小退避，不能生成无效日期。
function waitSeconds(value: unknown) {
  return typeof value === "number" && value > 0 && value * 1000 <= 8.64e15 - Date.now() ? value : 1;
}
function authError(error: unknown): AuthDenial {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "RATE_LIMITED"
  )
    return {
      ok: false,
      code: "RATE_LIMITED",
      retryAfterSeconds: waitSeconds(
        "retryAfterSeconds" in error ? error.retryAfterSeconds : undefined,
      ),
    };
  return { ok: false, code: "AUTH_UNAVAILABLE" };
}
function rejectAuth(reply: FastifyReply, denial: AuthDenial) {
  return reject(reply, denial.code, denial.retryAfterSeconds);
}
export function reject(reply: FastifyReply, code: ErrorCode, seconds?: number) {
  if (code === "RATE_LIMITED") reply.header("Retry-After", String(Math.ceil(waitSeconds(seconds))));
  const body = failure(code, reply.request.id);
  return reply.code(body.error.status).send(body);
}
const baseFlags = { path: "/", httpOnly: true, sameSite: "lax" as const };
const random = () => randomBytes(32).toString("base64url");
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const validId = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
function equals(value: unknown, expected: string) {
  return validId(value) && timingSafeEqual(Buffer.from(value), Buffer.from(expected));
}
function success(req: FastifyRequest) {
  return { ok: true, version, requestId: req.id };
}
function sessionInput(req: FastifyRequest) {
  const value = req.cookies.od_session;
  return { cookie: validId(value) ? value : undefined, requestId: req.id };
}
function applyCookie(
  reply: FastifyReply,
  instruction: CookieInstruction | undefined,
  allowed: boolean,
  flags: typeof baseFlags & { secure: boolean },
) {
  if (!instruction) return;
  if (instruction.kind === "clear") {
    reply.clearCookie("od_session", flags);
    return;
  }
  if (
    !allowed ||
    !validId(instruction.value) ||
    !Number.isSafeInteger(instruction.expiresAt) ||
    instruction.expiresAt <= Date.now()
  )
    throw Error("无效的会话指令");
  reply.setCookie("od_session", instruction.value, {
    ...flags,
    expires: new Date(instruction.expiresAt),
  });
}
function validAuthorize(raw: string, config: Config) {
  const url = new URL(raw),
    p = url.searchParams;
  return (
    url.origin + url.pathname === "https://discord.com/oauth2/authorize" &&
    !url.username &&
    !url.password &&
    !url.hash &&
    p.size === 7 &&
    p.get("client_id") === config.oauth.clientId &&
    p.get("redirect_uri") === config.oauth.redirectUri &&
    p.get("response_type") === "code" &&
    p.get("scope")?.split(" ").sort().join(" ") === "guilds.members.read identify" &&
    validId(p.get("state")) &&
    p.get("code_challenge_method") === "S256" &&
    validId(p.get("code_challenge"))
  );
}

function callbackQuery(url: string) {
  const params = new URLSearchParams(url.slice(url.indexOf("?") + 1));
  for (const name of params.keys()) {
    if (
      !["state", "code", "iss", "error", "error_description"].includes(name) ||
      params.getAll(name).length !== 1
    )
      return null;
  }
  const state = params.get("state"),
    code = params.get("code");
  if (!validId(state) || params.get("iss") !== "https://discord.com") return null;
  if (code && /^[\x21-\x7e]{1,2048}$/.test(code) && params.size === 3)
    return { state, result: { code } };
  if (!params.has("code") && params.get("error") === "access_denied")
    return { state, result: { cancelled: true as const } };
  return null;
}
const notices: AuthErrorCode[] = [
  "CANCELLED",
  "UNAUTHORIZED",
  "BANNED",
  "SESSION_EXPIRED",
  "ROLE_REQUIRED",
  "AUTH_UNAVAILABLE",
];

export function registerWeb(
  app: FastifyInstance,
  config: Config,
  services: Services,
  adapter?: AuthAdapter | WebAuthBridge,
  join?: (
    digest: string,
    cookie: string,
    identity: import("@odysseia/core/server").DiscordIdentity,
  ) => Promise<boolean>,
  renew?: (previous: string, next: string, until: number) => void,
) {
  const bridge = adapter && "finish" in adapter ? adapter : undefined;
  const flags = { ...baseFlags, secure: config.mode === "community" };
  // 本批限单进程回环。重启使既有预会话和短时错误提示失效，须重新发起。
  const key = randomBytes(32);
  const sign = (value: string) => createHmac("sha256", key).update(value).digest("base64url");
  function verifyPre(value: string | undefined) {
    const [id, time, signature, ...extra] = (value ?? "").split(".");
    if (
      extra.length ||
      !validId(id) ||
      !time ||
      !/^\d{13}$/.test(time) ||
      Number(time) <= Date.now()
    )
      return null;
    const seat = equals(signature, sign(`seat-pre:${id}:${time}`));
    if (!seat && !equals(signature, sign(`pre:${id}:${time}`))) return null;
    return { id, seat };
  }
  const preSession = (req: FastifyRequest) => verifyPre(req.cookies.od_pre)?.id;
  // 查座后保留预会话编号和防伪值。后续初始化不能把该浏览器退回无查座的旧协议。
  function issuePre(req: FastifyRequest, reply: FastifyReply, forSeat = false) {
    const previous = verifyPre(req.cookies.od_pre);
    if (forSeat && previous?.seat) return previous.id;
    const id = previous?.id ?? random();
    const time = Date.now() + 600000;
    const scope = forSeat || previous?.seat ? "seat-pre" : "pre";
    reply.setCookie("od_pre", `${id}.${time}.${sign(`${scope}:${id}:${time}`)}`, {
      ...flags,
      maxAge: 600,
    });
    return id;
  }
  const intent = (pre: string, subject: string) => sign(`seat:${pre}:${subject}`);
  function csrf(req: FastifyRequest) {
    const pre = verifyPre(req.cookies.od_pre);
    return pre &&
      req.headers.origin === config.origin &&
      equals(req.headers["x-csrf-token"], sign(`csrf:${pre.id}`))
      ? pre
      : null;
  }
  const inviteKey = (pre: string, ref: string) => digest(`${pre}:${ref}`);

  function pendingWait(req: FastifyRequest, pre: string) {
    const [code, end, signature, ...extra] = (req.cookies.od_notice ?? "").split(".");
    if (
      code !== "RATE_LIMITED" ||
      !end ||
      !/^\d{1,16}$/.test(end) ||
      extra.length ||
      !equals(signature, sign(`notice:${pre}:${code}:${end}`))
    )
      return 0;
    return Math.max(0, (Number(end) - Date.now()) / 1000);
  }

  async function inspect(
    req: FastifyRequest,
    reply: FastifyReply,
    rotated?: (value: string) => void,
  ): Promise<AuthDecision> {
    if (!adapter) return { ok: false, code: "UNAUTHORIZED" } as const;
    const input = sessionInput(req);
    const result = bridge
      ? await bridge.inspect(input)
      : { decision: await adapter.session(input) };
    const { decision, cookie } = result;
    // 仅普通续签已写入后才可能与撤组同时返回新会话。保留本人凭据，仍按撤组拒绝新局。
    const updated = decision.ok || (decision.code === "ROLE_REQUIRED" && cookie?.kind === "set");
    // 读取无法证明浏览器仍持有旧值。迟到的过期响应不能清除并发签发的后继。
    if (decision.ok || decision.code !== "SESSION_EXPIRED" || cookie?.kind !== "clear")
      applyCookie(reply, cookie, updated, flags);
    if (updated && cookie?.kind === "set") {
      if (input.cookie) renew?.(input.cookie, cookie.value, cookie.expiresAt);
      rotated?.(cookie.value);
    }
    if (!decision.ok && (decision.code === "UNAUTHORIZED" || decision.code === "RATE_LIMITED")) {
      const pre = preSession(req);
      const remaining = pre ? pendingWait(req, pre) : 0;
      if (remaining > 0) {
        const current =
          decision.code === "RATE_LIMITED" ? waitSeconds(decision.retryAfterSeconds) : 0;
        return {
          ok: false,
          code: "RATE_LIMITED",
          retryAfterSeconds: Math.max(current, remaining),
        } as const;
      }
    }
    return decision;
  }

  app.post(path.bootstrap, async (req, reply) => {
    if (req.headers.origin !== config.origin) return reject(reply, "UNAUTHORIZED");
    const id = issuePre(req, reply);
    return { ...success(req), restoreWithSession: true, csrfToken: sign(`csrf:${id}`) };
  });

  app.post(path.locate, async (req, reply) => {
    const pre = csrf(req)?.id;
    if (!pre) return reject(reply, "UNAUTHORIZED");
    const body = req.body;
    if (
      !body ||
      typeof body !== "object" ||
      !("version" in body) ||
      body.version !== version ||
      !("locator" in body) ||
      typeof body.locator !== "string" ||
      !/^[\w-]{22,128}$/.test(body.locator) ||
      Object.keys(body).length !== 2
    )
      return reject(reply, "ROOM_UNAVAILABLE");
    if (!services.invitations) return reject(reply, "AUTH_UNAVAILABLE");
    const invitationRef = random();
    try {
      await services.invitations.save(inviteKey(pre, invitationRef), digest(body.locator));
    } catch {
      return reject(reply, "AUTH_UNAVAILABLE");
    }
    return { ...success(req), invitationRef };
  });

  app.post(path.restore, async (req, reply) => {
    const pre = csrf(req);
    if (!pre) return reject(reply, "UNAUTHORIZED");
    const report = (outcome: string) =>
      req.log.info({ event: "invite_restore", outcome }, "邀请恢复");
    if (!bridge) return reject(reply, "AUTH_UNAVAILABLE");
    // 对所有引用执行相同的核验。不接受客户端身份，不经 GET 消费，不缓存旧权限。
    let current = sessionInput(req).cookie;
    const decision = await inspect(req, reply, (value) => {
      current = value;
    }).catch(authError);
    if (!decision.ok) {
      switch (decision.code) {
        case "RATE_LIMITED":
          report("rate_limited");
          return rejectAuth(reply, decision);
        case "AUTH_UNAVAILABLE":
          report(decision.reason === "timeout" ? "timeout" : "upstream");
          return rejectAuth(reply, decision);
        case "SESSION_EXPIRED":
        case "UNAUTHORIZED":
          report("identity");
          reply.header("X-Session-Checked", "1");
          return rejectAuth(reply, decision);
        default:
          report(decision.code === "BANNED" ? "banned" : "role");
          return reject(reply, "ROOM_UNAVAILABLE");
      }
    }
    // 只比较服务端本次核验的主体，允许同户换签。错绑不得消费引用或进入房间。
    const raw = req.headers["x-invitation-ref"];
    const [ref, proof, ...extra] = typeof raw === "string" ? raw.split(".") : [];
    if (
      extra.length ||
      ((proof !== undefined || pre.seat) &&
        !equals(proof, intent(pre.id, decision.identity.discordId)))
    ) {
      report("invalid");
      return reject(reply, "ROOM_UNAVAILABLE");
    }
    if (!services.invitations) {
      report("storage_unavailable");
      return reject(reply, "AUTH_UNAVAILABLE");
    }
    if (validId(ref)) {
      try {
        const value = await services.invitations.consume(inviteKey(pre.id, ref));
        report(value === null ? "miss" : "hit");
        if (value && current && join && (await join(value, current, decision.identity)))
          return success(req);
      } catch (error) {
        // 只有确定命令尚未发出时才允许原引用重试。写入后超时不代表消费失败。
        const unsent = error instanceof InvitationNotSent;
        report(unsent ? "storage_unavailable" : "storage_unknown");
        return reject(reply, unsent ? "AUTH_UNAVAILABLE" : "INTERNAL");
      }
    } else report("invalid");
    // 无实际入席时，命中、错绑、过期、已用及无权统一拒绝。
    return reject(reply, "ROOM_UNAVAILABLE");
  });

  app.post(path.begin, async (req, reply) => {
    const pre = csrf(req)?.id;
    if (!pre) return reject(reply, "UNAUTHORIZED");
    const request = parseLoginRequest(req.body);
    if (!request) return reject(reply, "BAD_REQUEST");
    const ref = req.headers["x-invitation-ref"];
    try {
      if (request.destination === "invite") {
        if (!validId(ref) || !(await services.invitations?.lookup(inviteKey(pre, ref))))
          return reject(reply, "ROOM_UNAVAILABLE");
      } else if (ref !== undefined) return reject(reply, "BAD_REQUEST");
      if (!bridge) return reject(reply, "AUTH_UNAVAILABLE");
      const { authorizationUrl } = await bridge.begin({
        request,
        preSession: pre,
        ...(validId(ref) ? { invitationRef: ref } : {}),
      });
      if (!validAuthorize(authorizationUrl, config)) return reject(reply, "AUTH_UNAVAILABLE");
      reply.clearCookie("od_notice", flags);
      if (
        services.catalog === "seven" &&
        config.mode === "test" &&
        config.oauth.mode === "isolated" &&
        bridge.kind === "fixture"
      ) {
        // 临时测试宿主在进程内完成回调。任何浏览器都不应被引到真实授权站点。
        const local = new URL(config.oauth.redirectUri);
        local.searchParams.set("state", new URL(authorizationUrl).searchParams.get("state") ?? "");
        return { ...success(req), authorizationUrl: local.href };
      }
      return { ...success(req), authorizationUrl };
    } catch (error) {
      return rejectAuth(reply, authError(error));
    }
  });

  app.get(path.callback, { exposeHeadRoute: false }, async (req, reply) => {
    const pre = preSession(req);
    const parsed = callbackQuery(req.url);
    let wait: number | undefined;
    let target: "/" | "/invite" = "/",
      notice: AuthErrorCode | undefined = "UNAUTHORIZED";
    if (pre && parsed && bridge) {
      try {
        const { decision, cookie } = await bridge.finish({
          ...parsed,
          preSession: pre,
          ...sessionInput(req),
        });
        if (decision.ok && (cookie?.kind !== "set" || "cancelled" in parsed.result))
          throw Error("无效的回调决定");
        applyCookie(reply, cookie, decision.ok, flags);
        if (decision.ok) {
          target = returnPath(decision.target);
          notice = undefined;
        } else {
          notice = decision.code;
          wait = decision.retryAfterSeconds;
        }
      } catch (error) {
        const denied = authError(error);
        notice = denied.code;
        wait = denied.retryAfterSeconds;
      }
    }
    if (notice === "RATE_LIMITED" && pre) {
      // 通知只提供退避提示，截止与预会话共同签名。到期后即使旧值残留也不可重新计时。
      const seconds = Math.max(pendingWait(req, pre), waitSeconds(wait));
      const end = Date.now() + Math.ceil(seconds * 1000);
      const signature = sign(`notice:${pre}:RATE_LIMITED:${end}`);
      reply.setCookie("od_notice", `RATE_LIMITED.${end}.${signature}`, {
        ...flags,
        maxAge: Math.ceil(seconds),
      });
    } else if (notice && pre) {
      const code = notices.includes(notice) ? notice : "AUTH_UNAVAILABLE";
      reply.setCookie("od_notice", `${code}.${sign(`notice:${pre}:${code}`)}`, {
        ...flags,
        maxAge: 60,
      });
    } else reply.clearCookie("od_notice", flags);
    return reply.code(303).header("Location", new URL(target, config.origin).href).send();
  });

  app.get(path.session, { exposeHeadRoute: false }, async (req, reply) => {
    if (!adapter) return reject(reply, "UNAUTHORIZED");
    try {
      const decision = await inspect(req, reply);
      if (decision.ok) {
        const result = projectLogin(decision, req.id);
        if (req.headers["x-invitation-ref"] !== "seat") return result;
        const pre = issuePre(req, reply, true);
        return { ...result, invitationIntent: intent(pre, decision.identity.discordId) };
      }
      const pre = preSession(req);
      // 更新策略后旧 Cookie 可能仍在。仅在未获准时展示同一预会话的签名回调提示。
      if (
        pre &&
        (decision.code === "UNAUTHORIZED" ||
          (config.mode === "community" && decision.code === "SESSION_EXPIRED"))
      ) {
        const notice = notices.find(
          (code) => req.cookies.od_notice === `${code}.${sign(`notice:${pre}:${code}`)}`,
        );
        if (notice) return reject(reply, notice);
      }
      return rejectAuth(reply, decision);
    } catch (error) {
      return rejectAuth(reply, authError(error));
    }
  });

  app.post(path.logout, async (req, reply) => {
    if (!csrf(req)) return reject(reply, "UNAUTHORIZED");
    if (!bridge) return reject(reply, "AUTH_UNAVAILABLE");
    try {
      await bridge.logout(sessionInput(req));
    } catch (error) {
      return rejectAuth(reply, authError(error));
    }
    for (const name of ["od_session", "od_notice", "od_pre"]) reply.clearCookie(name, flags);
    return success(req);
  });

  return (
    preCookie: string | undefined,
    token: unknown,
    seat?: { proof: unknown; discordId: string },
  ) => {
    const pre = verifyPre(preCookie);
    if (!pre || !equals(token, sign(`csrf:${pre.id}`))) return false;
    return !seat || (pre.seat && equals(seat.proof, intent(pre.id, seat.discordId)));
  };
}

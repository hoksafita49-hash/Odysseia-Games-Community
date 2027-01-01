import { createHash } from "node:crypto";
import { projectLogin } from "@odysseia/core/server";
import { expect, it, vi } from "vitest";
import { createWebOAuth, csrfToken, parseCallback, validWrite } from "../src/index.js";
import { config, harness, random, userId } from "./fixture.js";

it("只请求两项授权，按固定回调与 S256 换码，公开投影不含凭据", async () => {
  const h = harness(),
    b = h.browser();
  const ref = random(),
    a = await b.start(ref);
  const p = a.url.searchParams;
  expect(a.url.origin + a.url.pathname).toBe("https://discord.com/oauth2/authorize");
  expect(p.get("scope")).toBe("identify guilds.members.read");
  expect(p.get("redirect_uri")).toBe(config.redirectUri);
  expect(p.get("response_type")).toBe("code");
  expect(p.get("code_challenge_method")).toBe("S256");
  expect(a.callback.state).toMatch(/^[a-zA-Z0-9_-]{43}$/);
  expect(h.pending.has(a.callback.state)).toBe(false);
  const result = await a.finish();
  expect(result).toMatchObject({
    ok: true,
    identity: { discordId: userId, guildId: "111", roleIds: ["12"] },
  });
  expect(projectLogin(result, "id")).toEqual({
    version: 1,
    ok: true,
    requestId: "id",
    returnTo: "/invite",
    user: { displayName: "隔离玩家", avatarUrl: null },
  });
  const [url, options] = h.transport.mock.calls[0] ?? [];
  expect(url).toBe("https://discord.com/api/oauth2/token");
  expect(options?.method).toBe("POST");
  const form = new URLSearchParams(String(options?.body)),
    verifier = form.get("code_verifier") ?? "";
  expect(verifier).toHaveLength(43);
  expect(createHash("sha256").update(verifier).digest("base64url")).toBe(p.get("code_challenge"));
  expect(form.get("redirect_uri")).toBe(config.redirectUri);
  expect(form.get("code")).toBe(a.callback.result.code);
  expect(h.transport.mock.calls.map(([u]) => u)).toEqual([
    url,
    "https://discord.com/api/v10/users/@me",
    "https://discord.com/api/v10/users/@me/guilds/111/member",
  ]);
  const publicData = JSON.stringify([a.url, result, h.transport.mock.calls.map(([u]) => u)]);
  for (const value of [
    h.access,
    h.refresh,
    b.preSession,
    b.cookie(),
    a.callback.result.code,
    ref,
    verifier,
  ])
    expect(publicData.includes(value)).toBe(false);
  for (const [, options] of h.transport.mock.calls) {
    expect(options.redirect).toBe("error");
    expect(options.signal).toBeInstanceOf(AbortSignal);
  }
  expect(JSON.stringify([...h.sessions])).not.toContain(h.refresh);
});

it("并发标签独立，错浏览器不能接续，取消消耗对应事务", async () => {
  const h = harness(),
    b = h.browser(),
    other = h.browser();
  const a = await b.start(),
    second = await b.start();
  expect(a.callback.state).not.toBe(second.callback.state);
  expect(
    await other.adapter.complete({ ...a.callback, preSession: other.preSession }),
  ).toMatchObject({ code: "UNAUTHORIZED" });
  expect(await b.adapter.complete({ ...a.callback, result: { cancelled: true } })).toEqual({
    ok: false,
    code: "CANCELLED",
  });
  expect(await a.finish()).toMatchObject({ code: "UNAUTHORIZED" });
  expect(h.transport).not.toHaveBeenCalled();
  expect(h.accounts.size).toBe(0);
  expect((await second.finish()).ok).toBe(true);
  expect((await (await other.start()).finish()).ok).toBe(true);
  expect(h.accounts.size).toBe(1);
});

it("同一授权并发回调只换码一次，重放无效", async () => {
  const h = harness(),
    a = await h.browser().start();
  const results = await Promise.all([a.finish(), a.finish(), a.finish()]);
  expect(results.filter((x) => x.ok)).toHaveLength(1);
  expect(h.sessions.size).toBe(1);
  expect(h.transport.mock.calls.filter(([u]) => u.endsWith("/token"))).toHaveLength(1);
});
it("恰到期限拒绝，授权过程中到期也不开户", async () => {
  const h = harness(),
    a = await h.browser().start();
  h.clock.ms += 300_000;
  expect((await a.finish()).ok).toBe(false);
  expect(h.transport).not.toHaveBeenCalled();
  const b = await h.browser().start();
  vi.spyOn(h.store, "account").mockImplementationOnce(async () => {
    h.clock.ms += 300_000;
    return h.status;
  });
  expect((await b.finish()).ok).toBe(false);
  expect(h.accounts.size).toBe(0);
});
const issuer = "iss=https%3A%2F%2Fdiscord.com";

it.each(["成功", "取消", "取消带说明"])("固定发行方回调%s，只消费一次事务", async (scenario) => {
  const h = harness();
  const b = h.browser();
  const { callback } = await b.start();
  const success = scenario === "成功";
  const result = success ? `code=${callback.result.code}` : "error=access_denied";
  const description = scenario === "取消带说明" ? "&error_description=external" : "";
  const query = new URLSearchParams(`${result}&state=${callback.state}&${issuer}${description}`);
  const parsed = parseCallback(query, b.preSession);
  if (!parsed) throw Error("合法的 Discord 回调被拒绝");
  expect(parsed.result).toEqual(success ? callback.result : { cancelled: true });
  const input = { ...parsed, cookie: undefined, requestId: "test" };
  const reply = await h.auth.finish(input);
  if (success) {
    if (!reply.decision.ok || reply.cookie?.kind !== "set") throw Error("未签发会话");
    expect((await b.session(reply.cookie.value)).ok).toBe(true);
  } else {
    expect(reply).toEqual({ decision: { ok: false, code: "CANCELLED" } });
    expect(h.transport).not.toHaveBeenCalled();
  }
  expect(h.pending.size).toBe(0);
  expect(await h.auth.finish(input)).toEqual({ decision: { ok: false, code: "UNAUTHORIZED" } });
  expect(h.transport.mock.calls.filter(([url]) => url.endsWith("/token"))).toHaveLength(
    success ? 1 : 0,
  );
  expect(h.accounts.size).toBe(success ? 1 : 0);
  expect(h.sessions.size).toBe(success ? 1 : 0);
});

it.each(["code=x", "error=access_denied"])("%s 要求唯一且精确匹配的发行方", async (result) => {
  const h = harness();
  const b = h.browser();
  const { callback } = await b.start();
  const base = `state=${callback.state}&${result}`;
  for (const extra of [
    "",
    "&iss=",
    "&iss=https://example.invalid",
    "&iss=https://Discord.com",
    "&iss=https://discord.com/",
    "&iss=https://discord.com:443",
    "&iss=https%253A%252F%252Fdiscord.com",
    `&${issuer}&${issuer}`,
    `&${issuer}&%69ss=https://example.invalid`,
  ]) {
    const parsed = parseCallback(new URLSearchParams(base + extra), b.preSession);
    expect(parsed === null, extra || "缺失发行方").toBe(true);
  }
  expect(
    parseCallback(new URLSearchParams(`${base}&iss=https://discord.com`), b.preSession),
  ).not.toBeNull();
  expect(h.pending.size).toBe(1);
  expect(h.transport).not.toHaveBeenCalled();
  expect(h.accounts.size + h.sessions.size).toBe(0);
});

it("发行方正确仍拒绝缺失、重复、混合与未知参数", () => {
  const state = random(),
    pre = random();
  for (const query of [
    "code=x",
    `state=${state}`,
    ...[
      "code=x&code=y",
      `code=x&state=${state}`,
      "code=x&error=access_denied",
      "code=&error=access_denied",
      "code=x&error_description=external",
      "error=access_denied&error=access_denied",
      "error=access_denied&error_description=x&error_description=y",
      "error=access_denied&x=1",
      "code=",
      "code=x&x=1",
      "error=other",
    ].map((x) => `${x}&state=${state}`),
  ])
    expect(parseCallback(new URLSearchParams(`${issuer}&${query}`), pre)).toBeNull();
  expect(parseCallback(new URLSearchParams(`${issuer}&state=${state}&code=x`), "")).toBeNull();
});
it("拒绝客户端附带权限、外部目标和错预会话，登录来源与 CSRF 必须匹配", async () => {
  const h = harness(),
    b = h.browser();
  const key = Buffer.from(random(), "base64url");
  const token = csrfToken(b.preSession, key);
  expect(validWrite(config.appOrigin, config.appOrigin, token, b.preSession, key)).toBe(true);
  for (const origin of [undefined, "null", "https://example.invalid", `${config.appOrigin}/`])
    expect(validWrite(config.appOrigin, origin, token, b.preSession, key)).toBe(false);
  for (const csrf of [
    undefined,
    random(),
    csrfToken(random(), key),
    csrfToken(b.preSession, Buffer.from(random(), "base64url")),
  ])
    expect(validWrite(config.appOrigin, config.appOrigin, csrf, b.preSession, key)).toBe(false);
  const request = { version: 1, destination: "home", roleIds: ["12"] } as const;
  await expect(b.adapter.begin({ request, preSession: b.preSession })).rejects.toThrow();
  await expect(b.start("https://example.invalid")).rejects.toThrow();
  expect(h.pending.size).toBe(0);
});
it("错误配置、替身夹带真实配置、非测试环境一律拒绝", () => {
  const { transport, store, key } = harness();
  const options = { kind: "fixture" as const, config, transport, store, key };
  for (const redirectUri of [
    `${config.redirectUri}/`,
    `${config.redirectUri}?x`,
    config.redirectUri.replace("3000", "5173"),
  ])
    expect(() => createWebOAuth({ ...options, config: { ...config, redirectUri } })).toThrow();
  // @ts-expect-error 验证来自无类型装配方的模式混用
  expect(() => createWebOAuth({ ...options, clientSecret: random() })).toThrow();
  vi.stubEnv("NODE_ENV", "production");
  try {
    expect(() => createWebOAuth(options)).toThrow();
  } finally {
    vi.unstubAllEnvs();
  }
});
it.each(["identify", "identify guilds.members.read email", "guilds.members.read"])(
  "换码范围不符 %s",
  async (scope) => {
    const h = harness();
    h.upstream.grant.scope = scope;
    expect(await (await h.browser().start()).finish()).toEqual({ ok: false, code: "UNAUTHORIZED" });
    expect(h.accounts.size).toBe(0);
  },
);
it("换码拒绝不降级重试，未知异常不透传", async () => {
  const h = harness();
  h.transport.mockResolvedValueOnce(Response.json({ error: "invalid_grant" }, { status: 400 }));
  const a = await h.browser().start();
  expect(await a.finish()).toEqual({ ok: false, code: "UNAUTHORIZED" });
  expect((await a.finish()).ok).toBe(false);
  expect(h.transport).toHaveBeenCalledTimes(1);
  h.transport.mockRejectedValueOnce(Error(h.access));
  expect(await (await h.browser().start()).finish()).toEqual({
    ok: false,
    code: "AUTH_UNAVAILABLE",
    reason: "upstream",
  });
  expect(h.sessions.size).toBe(0);
});

it("业务 complete 只交付判断，不产生账户或浏览器会话", async () => {
  const h = harness(),
    a = await h.browser().start();
  expect((await h.auth.complete(a.callback)).ok).toBe(true);
  expect(h.accounts.size + h.sessions.size).toBe(0);
  expect((await a.finish()).ok).toBe(false);
});
it("授权码流程在超时、令牌异常和错误 verifier 拒绝后均不回退", async () => {
  for (const status of [400, 500]) {
    const h = harness(),
      a = await h.browser().start();
    h.transport.mockResolvedValueOnce(
      Response.json({ error: status === 400 ? "invalid_grant" : "server_error" }, { status }),
    );
    expect((await a.finish()).ok).toBe(false);
    expect(h.transport.mock.calls.length).toBe(1);
    expect(h.accounts.size).toBe(0);
  }
  const h = harness();
  h.upstream.grant.token_type = "other";
  expect((await (await h.browser().start()).finish()).ok).toBe(false);
  expect(h.accounts.size).toBe(0);
});
it("受信 HTTPS 应用只接受同源固定回调", async () => {
  const site = "https://test.example.invalid";
  const { developerId: _localOnly, ...remote } = config;
  const h = harness({
    ...remote,
    loopback: false,
    appOrigin: site,
    redirectUri: `${site}/api/v1/auth/discord/callback`,
  });
  expect((await h.browser().start()).url.searchParams.get("redirect_uri")).toBe(
    `${site}/api/v1/auth/discord/callback`,
  );
  expect(() => harness({ ...config, loopback: false })).toThrow();
});

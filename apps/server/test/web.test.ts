import { Writable } from "node:stream";
import { webPaths as path } from "@odysseia/core";
import type { AuthDecision, WebAuthBridge } from "@odysseia/core/server";
import { afterEach, expect, it, vi } from "vitest";
import { buildServer, readConfig } from "../src/index.js";
import { InvitationNotSent } from "../src/services.js";

const origin = "http://127.0.0.1:5173";
const env = {
  NODE_ENV: "test",
  LOCAL_PG_PASSWORD: "a".repeat(48),
  LOCAL_REDIS_PASSWORD: "b".repeat(48),
};
const issuer = "iss=https%3A%2F%2Fdiscord.com";
const state = "s".repeat(43),
  secret = "z".repeat(43);
const url = new URL("https://discord.com/oauth2/authorize");
url.search = new URLSearchParams({
  client_id: "100000000000000001",
  response_type: "code",
  redirect_uri: `http://127.0.0.1:3000${path.callback}`,
  scope: "identify guilds.members.read",
  state,
  code_challenge: "c".repeat(43),
  code_challenge_method: "S256",
}).toString();
const success: Extract<AuthDecision, { ok: true }> = {
  ok: true,
  identity: {
    displayName: "隔离身份",
    avatarUrl: null,
    discordId: "123456789011",
    guildId: "101",
    roleIds: ["100"],
    policyVersion: 2,
  },
  target: "invite",
};
const close: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const done of close.splice(0)) await done();
});

function setup() {
  let logs = "";
  const invitations = new Map<string, string>();
  const services = {
    async check() {},
    async close() {},
    invitations: {
      async save(key: string, value: string) {
        invitations.set(key, value);
      },
      async consume(key: string) {
        const digest = invitations.get(key);
        invitations.delete(key);
        return digest ?? null;
      },
      async lookup(key: string) {
        return invitations.get(key) ?? null;
      },
    },
  };
  const bridge: WebAuthBridge = {
    kind: "fixture",
    async session({ cookie }) {
      return cookie === secret ? success : { ok: false, code: "UNAUTHORIZED" };
    },
    async complete() {
      throw Error("不应重复消费");
    },
    async begin() {
      return { authorizationUrl: url.href };
    },
    async finish(input) {
      if ("cancelled" in input.result) return { decision: { ok: false, code: "CANCELLED" } };
      return {
        decision: success,
        cookie: { kind: "set", value: secret, expiresAt: Date.now() + 60000 },
      };
    },
    async inspect({ cookie }) {
      return { decision: cookie === secret ? success : { ok: false, code: "UNAUTHORIZED" } };
    },
    async logout() {},
  };
  const inspect = vi.spyOn(bridge, "inspect"),
    finish = vi.spyOn(bridge, "finish"),
    begin = vi.spyOn(bridge, "begin"),
    logout = vi.spyOn(bridge, "logout");
  const app = buildServer(
    readConfig(env),
    services,
    bridge,
    new Writable({
      write(chunk, _encoding, done) {
        logs += chunk.toString();
        done();
      },
    }),
  );
  close.push(async () => {
    await app.close();
  });
  async function bootstrap() {
    const start = await app.inject({ method: "POST", url: path.bootstrap, headers: { origin } });
    expect(start.statusCode).toBe(200);
    expect(start.json().restoreWithSession).toBe(true);
    return {
      origin,
      cookie: String(start.headers["set-cookie"]).split(";")[0] ?? "",
      "x-csrf-token": String(start.json().csrfToken),
    };
  }
  return {
    app,
    bridge,
    storage: services.invitations,
    logs: () => logs,
    inspect,
    begin,
    finish,
    logout,
    bootstrap,
    invitations,
  };
}

it("隔离环境不接受真实配置、任意回调或伪造来源", async () => {
  for (const patch of [
    { DISCORD_CLIENT_ID: "1234" },
    { DISCORD_REDIRECT_URI: "https://evil.invalid" },
    { AUTH_MODE: "discord-test" },
    { BOT_TOKEN: "fake" },
  ]) {
    expect(() => readConfig({ ...env, ...patch })).toThrow();
  }
  const { app, bootstrap, begin } = setup();
  expect((await app.inject({ method: "POST", url: path.bootstrap })).statusCode).toBe(401);
  const headers = await bootstrap();
  const payload = { version: 1, destination: "home" };
  for (const patch of [{ origin: "null" }, { "x-csrf-token": "bad" }, { cookie: "" }]) {
    expect(
      (
        await app.inject({
          method: "POST",
          url: path.begin,
          headers: { ...headers, ...patch },
          payload,
        })
      ).statusCode,
    ).toBe(401);
  }
  expect(begin).not.toHaveBeenCalled();
  expect(
    (
      await app.inject({
        method: "POST",
        url: path.begin,
        headers,
        payload: { ...payload, userId: "101" },
      })
    ).statusCode,
  ).toBe(400);
  expect(
    (await app.inject({ method: "POST", url: path.begin, headers, payload })).json()
      .authorizationUrl,
  ).toBe(url.href);
  for (const bad of [
    url.href.replace("discord.com", "discord.com.evil.invalid"),
    `${url.href}&state=duplicate`,
    url.href.replace("S256", "plain"),
    url.href.replace("3000", "5173"),
  ]) {
    begin.mockResolvedValueOnce({ authorizationUrl: bad });
    expect(
      (await app.inject({ method: "POST", url: path.begin, headers, payload })).statusCode,
    ).toBe(503);
  }
});
it("邀请定位只存摘要，跨预会话无差别拒绝，合法引用才传给策略层", async () => {
  const { app, invitations, bootstrap, begin } = setup();
  const headers = await bootstrap(),
    locator = "locator".repeat(5);
  expect((await app.inject(path.locate)).statusCode).toBe(404);
  expect(invitations.size).toBe(0);
  const result = await app.inject({
    method: "POST",
    url: path.locate,
    headers,
    payload: { version: 1, locator },
  });
  expect(result.statusCode).toBe(200);
  expect(JSON.stringify([...invitations])).not.toContain(locator);
  const ref = result.json().invitationRef;
  const start = (h: typeof headers, r: string) =>
    app.inject({
      method: "POST",
      url: path.begin,
      headers: { ...h, "x-invitation-ref": r },
      payload: { version: 1, destination: "invite" },
    });
  for (const res of [await start(await bootstrap(), ref), await start(headers, "x".repeat(43))]) {
    expect(res.json().error.code).toBe("ROOM_UNAVAILABLE");
  }
  expect((await start(headers, ref)).statusCode).toBe(200);
  expect(begin).toHaveBeenCalledOnce();
  expect(begin.mock.calls[0]?.[0].invitationRef).toBe(ref);
});
async function callbackFixture() {
  const { app, finish, bootstrap, logs } = setup();
  const { cookie } = await bootstrap();
  async function callback(query: string, pre = cookie) {
    const res = await app.inject({
      url: `${path.callback}?${query}`,
      headers: { host: "attacker.invalid", "x-forwarded-host": "attacker.invalid", cookie: pre },
    });
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe(`${origin}/`);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["referrer-policy"]).toBe("no-referrer");
    expect(res.cookies.some((c) => c.name === "od_session")).toBe(false);
    const notice = res.cookies.find((c) => c.name === "od_notice");
    const me = await app.inject({
      url: path.session,
      headers: { cookie: `${pre}; od_notice=${notice?.value ?? ""}` },
    });
    expect(me.json().ok).toBe(false);
    for (const value of ["private", state, secret, cookie, "error_description", "iss="])
      expect(logs()).not.toContain(value);
    return me.json().error.code;
  }
  return { callback, finish };
}

it.each([
  ["成功", "code=private"],
  ["取消", "error=access_denied"],
] as const)("%s回调的发行方必须唯一且解码一次后严格匹配", async (_, result) => {
  const { callback, finish } = await callbackFixture();
  for (const field of [
    "",
    "&iss=",
    "&iss=https://discord.com.evil.invalid",
    "&iss=https://discord.com/",
    "&iss=https://DISCORD.com",
    "&iss=https%253A%252F%252Fdiscord.com",
    `&${issuer}&${issuer}`,
    `&${issuer}&%69ss=https://evil.invalid`,
  ]) {
    const code = await callback(`state=${state}&${result}${field}`);
    expect(finish).not.toHaveBeenCalled();
    expect(code).toBe("UNAUTHORIZED");
  }
});

it("有效发行方不能绕过预会话、state、重复检测、结果互斥和字段白名单", async () => {
  const { callback, finish } = await callbackFixture();
  for (const q of [
    "code=private",
    "error=access_denied",
    "state=bad&code=private",
    `state=${state}`,
    `state=${state}&code=a&code=b`,
    `state=${state}&code=a&error=access_denied`,
    `state=${state}&code=&error=access_denied`,
    `state=${state}&code=a&error_description=private`,
    `state=${state}&code=a&state=${state}`,
    `state=${state}&error=other`,
    `state=${state}&error=access_denied&error=access_denied`,
    `state=${state}&error=access_denied&error_description=private&error_description=private`,
    `state=${state}&error=access_denied&next=https://evil.invalid`,
    `state=${state}&code=x&next=https://evil.invalid`,
    `state=${state}&code=`,
  ]) {
    expect(await callback(`${issuer}&${q}`)).toBe("UNAUTHORIZED");
  }
  for (const pre of ["", "od_pre=invalid"]) {
    for (const result of ["code=private", "error=access_denied"]) {
      expect(await callback(`${issuer}&state=${state}&${result}`, pre)).toBe("UNAUTHORIZED");
    }
  }
  expect(finish).not.toHaveBeenCalled();
});

it.each([
  ["无描述", ""],
  ["有描述", "&error_description=private"],
] as const)("取消授权（%s）仅处理一次，向本人返回取消提示", async (_, description) => {
  const { callback, finish } = await callbackFixture();
  const code = await callback(`state=${state}&error=access_denied${description}&${issuer}`);
  expect(finish).toHaveBeenCalledOnce();
  expect(finish.mock.calls[0]?.[0]).toMatchObject({ state, result: { cancelled: true } });
  expect(code).toBe("CANCELLED");
});

it("处理器异常时清理回跳地址，不签发会话或记录敏感信息", async () => {
  const { callback, finish } = await callbackFixture();
  finish.mockRejectedValueOnce(Error("private"));
  const code = await callback(`state=${state}&code=private&${issuer}`);
  expect(finish).toHaveBeenCalledOnce();
  expect(code).toBe("AUTH_UNAVAILABLE");
});
it("回调与本人投影分离，注销只使用当前会话并清理 Cookie", async () => {
  const { app, bootstrap, finish, logout, logs } = setup();
  const headers = await bootstrap();
  const response = await app.inject({
    url: `${path.callback}?state=${state}&code=private&${issuer}`,
    headers: {
      cookie: headers.cookie,
      host: "other.invalid",
      "x-forwarded-host": "attacker.invalid",
    },
  });
  expect(finish).toHaveBeenCalledOnce();
  expect(finish.mock.calls[0]?.[0]).toMatchObject({
    state,
    preSession: headers.cookie.slice("od_pre=".length).split(".")[0],
    result: { code: "private" },
  });
  expect(response.statusCode).toBe(303);
  expect(response.headers.location).toBe(`${origin}/invite`);
  expect(response.body).toBe("");
  const session = response.cookies.find((c) => c.name === "od_session");
  expect(session).toMatchObject({
    value: secret,
    httpOnly: true,
    path: "/",
    sameSite: "Lax",
  });
  const cookie = `${headers.cookie}; od_session=${session?.value}`;
  const me = await app.inject({ url: path.session, headers: { cookie } });
  expect(me.statusCode).toBe(200);
  expect(me.json().user).toEqual({ displayName: "隔离身份", avatarUrl: null });
  expect(me.body).not.toContain(secret);
  const denied = await app.inject({
    method: "POST",
    url: path.logout,
    headers: { cookie, origin },
  });
  expect(denied.statusCode).toBe(401);
  expect(logout).not.toHaveBeenCalled();
  const out = await app.inject({
    method: "POST",
    url: path.logout,
    headers: { ...headers, cookie },
  });
  expect(out.statusCode).toBe(200);
  expect(out.cookies.some((c) => c.name === "od_session" && !c.value)).toBe(true);
  expect(logout.mock.calls[0]?.[0].cookie).toBe(secret);
  for (const value of [secret, state, "private", headers.cookie, "iss="])
    expect(logs()).not.toContain(value);
});

it("已登录、未知和失效定位均不构成私房访问证明", async () => {
  const { app, bootstrap, invitations } = setup();
  const h = await bootstrap();
  const headers = { ...h, cookie: `${h.cookie}; od_session=${secret}` };
  const located = await app.inject({
    method: "POST",
    url: path.locate,
    headers,
    payload: { version: 1, locator: "x".repeat(32) },
  });
  const ref = located.json().invitationRef;
  expect(ref).toHaveLength(43);
  const restore = (r: string) =>
    app.inject({
      method: "POST",
      url: "/api/v1/invitations/restore",
      headers: { ...headers, "x-invitation-ref": r },
    });
  const first = await restore(ref);
  expect(invitations.size).toBe(0);
  for (const res of [first, await restore(ref), await restore("y".repeat(43))]) {
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("ROOM_UNAVAILABLE");
    expect(res.json().error).toEqual(first.json().error);
  }
});
it("隔离身份禁止与独立 Discord 应用配置混用，回调和会话不能用 HEAD 消费", async () => {
  const { app, finish, bootstrap } = setup();
  const fake = {
    ...env,
    AUTH_MODE: "discord-test",
    DISCORD_CLIENT_ID: "100000000000000001",
    DISCORD_CLIENT_SECRET: "fixture-only",
    SESSION_SECRET: "a".repeat(64),
    AUTH_POLICY_VERSION: "1",
    DISCORD_GUILD_RULES: '[{"guildId":"111","roleIds":["22"]}]',
    DISCORD_REDIRECT_URI: "http://127.0.0.1:3000/api/v1/auth/discord/callback",
  };
  expect(() => readConfig(fake)).toThrow();
  const manual = { ...fake, NODE_ENV: "development" };
  for (const patch of [
    { SESSION_SECRET: "x".repeat(32) },
    { AUTH_POLICY_VERSION: "0" },
    { DISCORD_GUILD_RULES: "[]" },
    { DISCORD_GUILD_RULES: '[{"guildId":"123","roleIds":[22]}]' },
  ]) {
    expect(() => readConfig({ ...manual, ...patch })).toThrow();
  }
  const config = readConfig(manual);
  expect(config.createAdapter).toBeTypeOf("function");
  expect(JSON.stringify(config)).not.toContain(fake.DISCORD_CLIENT_SECRET);
  expect(JSON.stringify(config)).not.toContain(fake.SESSION_SECRET);
  await expect(config.createAdapter?.(undefined)).rejects.toThrow("缺少认证存储");
  const services = { async check() {}, async close() {} };
  expect(() => buildServer(config, services)).toThrow();
  expect(() =>
    buildServer(config, services, {
      kind: "fixture",
      async session() {
        return success;
      },
    }),
  ).toThrow();
  const headers = await bootstrap();
  for (const endpoint of [path.session, `${path.callback}?state=${state}&code=ignored&${issuer}`]) {
    const response = await app.inject({ method: "HEAD", url: endpoint, headers });
    expect(response.statusCode).toBe(404);
  }
  expect(finish).not.toHaveBeenCalled();
});

function barrier() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, resolve: () => release() };
}

it.each(["成功先到", "过时先到"])(
  "会话并发续期 %s，过时读取维持 401 且不覆盖后继",
  async (order) => {
    const { app, inspect } = setup();
    const old = "o".repeat(43);
    const read = (value: string) =>
      app.inject({ url: path.session, headers: { cookie: `od_session=${value}` } });
    const stale = {
      decision: { ok: false, code: "SESSION_EXPIRED" },
      cookie: { kind: "clear" },
    } as const;
    const renewed = {
      decision: success,
      cookie: { kind: "set", value: secret, expiresAt: Date.now() + 60000 },
    } as const;
    const gate = barrier();
    const started = barrier();
    const successFirst = order === "成功先到";
    inspect
      .mockImplementationOnce(async () => {
        started.resolve();
        await gate.promise;
        return successFirst ? stale : renewed;
      })
      .mockResolvedValueOnce(successFirst ? renewed : stale);
    const delayed = read(old).then((r) => r);
    await started.promise;
    const first = await read(old);
    gate.resolve();
    const last = await delayed;
    expect([first.statusCode, last.statusCode]).toEqual(successFirst ? [200, 401] : [401, 200]);
    let current = old;
    for (const res of [first, last]) {
      const session = res.cookies.find((c) => c.name === "od_session");
      if (res.statusCode === 200)
        expect(session).toMatchObject({ value: secret, httpOnly: true, sameSite: "Lax" });
      else {
        expect(res.json().error.code).toBe("SESSION_EXPIRED");
        expect(res.headers["set-cookie"]).toBeUndefined();
      }
      if (session) current = session.value;
    }
    expect(current).toBe(secret);
    expect((await read(current)).statusCode).toBe(200);
    expect((await read(old)).statusCode).toBe(401);
    expect(inspect.mock.calls.slice(0, 2).map(([input]) => input.cookie)).toEqual([old, old]);
  },
);

it("服务端明确的封禁清除仍执行，客户端声明续期成功无效", async () => {
  const { app, inspect } = setup();
  inspect.mockResolvedValueOnce({
    decision: { ok: false, code: "BANNED" },
    cookie: { kind: "clear" },
  });
  const denied = await app.inject({
    url: `${path.session}?renewed=true`,
    headers: { cookie: `od_session=${secret}`, "x-session-state": "renewed" },
  });
  expect(denied.statusCode).toBe(403);
  expect(denied.cookies).toContainEqual(expect.objectContaining({ name: "od_session", value: "" }));
  expect(inspect.mock.calls[0]?.[0]).toEqual({
    cookie: secret,
    requestId: denied.headers["x-request-id"],
  });
});

const limited = (seconds: number) => ({
  ok: false as const,
  code: "RATE_LIMITED" as const,
  retryAfterSeconds: seconds,
});
it("受保护期第 1、31、91 秒按剩余时间返回等待头，到期无残留", async () => {
  const { app, inspect } = setup();
  const start = Date.now();
  const clock = vi.spyOn(Date, "now");
  let upstream = 0;
  let blockedUntil = 0;
  inspect.mockImplementation(async () => {
    if (!blockedUntil) {
      upstream++;
      blockedUntil = Date.now() + 120000;
    }
    if (Date.now() < blockedUntil) return { decision: limited((blockedUntil - Date.now()) / 1000) };
    upstream++;
    return { decision: success };
  });
  try {
    for (const elapsed of [0, 1, 31, 91, 120]) {
      clock.mockReturnValue(start + elapsed * 1000);
      const res = await app.inject({
        url: path.session,
        headers: { cookie: `od_session=${elapsed === 31 ? "j".repeat(43) : secret}` },
      });
      expect(res.statusCode).toBe(elapsed === 120 ? 200 : 429);
      expect
        .soft(res.headers["retry-after"])
        .toBe(elapsed === 120 ? undefined : String(120 - elapsed));
      expect(res.body).not.toContain("retryAfterSeconds");
      expect(upstream).toBe(elapsed === 120 ? 2 : 1);
    }
  } finally {
    clock.mockRestore();
  }
});

it("邀请恢复只核验一次，限流保留引用，通过后原子消费，重放不再命中", async () => {
  const { app, bootstrap, inspect, bridge, storage, invitations } = setup();
  const h = await bootstrap();
  const located = await app.inject({
    method: "POST",
    url: path.locate,
    headers: h,
    payload: { version: 1, locator: "a".repeat(32) },
  });
  const headers = {
    ...h,
    cookie: `${h.cookie}; od_session=${secret}`,
    "x-invitation-ref": located.json().invitationRef,
  };
  const read = vi.spyOn(bridge, "session");
  const consume = vi.spyOn(storage, "consume");
  const restore = () => app.inject({ method: "POST", url: path.restore, headers });
  inspect.mockResolvedValueOnce({ decision: limited(1.01) });
  const wait = await restore();
  expect.soft(wait.statusCode).toBe(429);
  expect.soft(wait.headers["retry-after"]).toBe("2");
  expect.soft(consume).not.toHaveBeenCalled();
  expect.soft(invitations.size).toBe(1);
  expect.soft(read).not.toHaveBeenCalled();
  expect(inspect).toHaveBeenCalledOnce();
  const results = await Promise.all([restore(), restore(), restore()]);
  expect(inspect).toHaveBeenCalledTimes(4);
  expect(read).not.toHaveBeenCalled();
  expect(invitations.size).toBe(0);
  expect(
    (await Promise.all(consume.mock.results.map((r) => r.value))).filter(Boolean),
  ).toHaveLength(1);
  for (const res of results) {
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("ROOM_UNAVAILABLE");
  }
});

it.each([
  [1, 1],
  [0.01, 1],
  [1.01, 2],
  [1234.5, 1235],
  [0, 1],
  [-4, 1],
  [Number.NaN, 1],
  [Infinity, 1],
  [Number.MAX_VALUE, 1],
  [undefined, 1],
] as const)("限流秒数 %s 仅投影为正整数头", async (input, expected) => {
  const { app, inspect } = setup();
  inspect.mockResolvedValueOnce({
    decision: input === undefined ? { ok: false, code: "RATE_LIMITED" } : limited(input),
  });
  const res = await app.inject(path.session);
  expect(res.statusCode).toBe(429);
  expect(res.headers["retry-after"]).toBe(String(expected));
  expect(res.json().error).toEqual({
    code: "RATE_LIMITED",
    status: 429,
    message: "请求过于频繁，请稍后重试",
  });
  expect((await app.inject(path.session)).headers["retry-after"]).toBeUndefined();
});
it("授权开始限流和回调签名等待按各自截止返回，不能篡改、跨预会话或在过期后重置", async () => {
  const { app, begin, finish, bootstrap, inspect } = setup();
  const h = await bootstrap(),
    other = await bootstrap();
  begin.mockRejectedValueOnce(limited(0.7));
  const denied = await app.inject({
    method: "POST",
    url: path.begin,
    headers: h,
    payload: { version: 1, destination: "home" },
  });
  expect(denied.statusCode).toBe(429);
  expect(denied.headers["retry-after"]).toBe("1");
  const now = Date.now(),
    clock = vi.spyOn(Date, "now").mockReturnValue(now);
  try {
    finish.mockResolvedValueOnce({ decision: limited(120.2) });
    const res = await app.inject({
      url: `${path.callback}?state=${state}&code=private&${issuer}`,
      headers: h,
    });
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe(`${origin}/`);
    expect(res.headers["retry-after"]).toBeUndefined();
    const notice = res.cookies.find((c) => c.name === "od_notice");
    expect(notice?.maxAge).toBeGreaterThanOrEqual(121);
    const get = (pre = h.cookie, value = notice?.value) =>
      app.inject({ url: path.session, headers: { cookie: `${pre}; od_notice=${value}` } });
    expect((await get(other.cookie)).statusCode).toBe(401);
    expect((await get(h.cookie, `${notice?.value}x`)).statusCode).toBe(401);
    expect((await get()).headers["retry-after"]).toBe("121");
    // 乱序的短等待不能覆盖已有签名截止，更长的新等待仍要生效。
    clock.mockReturnValue(now + 10000);
    for (const [delay, expected] of [
      [2, "111"],
      [180.1, "181"],
    ] as const) {
      inspect.mockResolvedValueOnce({ decision: limited(delay) });
      expect((await get()).headers["retry-after"]).toBe(expected);
      finish.mockResolvedValueOnce({ decision: limited(delay) });
      const next = await app.inject({
        url: `${path.callback}?state=${state}&code=private&${issuer}`,
        headers: { cookie: `${h.cookie}; od_notice=${notice?.value}` },
      });
      const updated = next.cookies.find((c) => c.name === "od_notice");
      expect(updated?.maxAge).toBe(Number(expected));
      expect((await get(h.cookie, updated?.value)).headers["retry-after"]).toBe(expected);
    }
    for (const [ms, wait] of [
      [61000, "60"],
      [120199, "1"],
      [120200, undefined],
    ] as const) {
      clock.mockReturnValue(now + ms);
      const reply = await get();
      expect(reply.statusCode).toBe(wait ? 429 : 401);
      expect(reply.headers["retry-after"]).toBe(wait);
    }
  } finally {
    clock.mockRestore();
  }
});
it("恢复仅在受信核验后标记未登录，不接受前端身份，也不让迟到的过期响应擦除会话", async () => {
  const { app, bootstrap, inspect } = setup();
  const h = await bootstrap();
  const headers = { ...h, "x-invitation-ref": "r".repeat(43), "x-session-checked": "1" };
  const restore = (csrf: string) =>
    app.inject({
      method: "POST",
      url: path.restore,
      headers: { ...headers, "x-csrf-token": csrf },
      payload: { loggedIn: true },
    });
  const bad = await restore("invalid");
  expect(bad.statusCode).toBe(401);
  expect(bad.headers["x-session-checked"]).toBeUndefined();
  expect(inspect).not.toHaveBeenCalled();
  inspect.mockResolvedValueOnce({
    decision: { ok: false, code: "SESSION_EXPIRED" },
    cookie: { kind: "clear" },
  });
  for (const code of ["SESSION_EXPIRED", "UNAUTHORIZED"]) {
    const reply = await restore(h["x-csrf-token"]);
    expect(reply.statusCode).toBe(401);
    expect(reply.json().error.code).toBe(code);
    expect(reply.headers["x-session-checked"]).toBe("1");
    expect(reply.headers["set-cookie"]).toBeUndefined();
  }
});
it("恢复先核验再消费，资格拒绝统一，发送前异常可重试，发送后结果未知不可推断", async () => {
  const { app, inspect, storage, bootstrap, logs } = setup();
  const headers = await bootstrap();
  const ref = (
    await app.inject({
      method: "POST",
      url: path.locate,
      headers,
      payload: { version: 1, locator: "l".repeat(32) },
    })
  ).json().invitationRef;
  const restore = () =>
    app.inject({
      method: "POST",
      url: path.restore,
      headers: {
        ...headers,
        cookie: `${headers.cookie}; od_session=${secret}`,
        "x-invitation-ref": ref,
      },
    });
  const original = storage.consume,
    consume = vi.spyOn(storage, "consume");
  for (const code of ["BANNED", "ROLE_REQUIRED"] as const) {
    inspect.mockResolvedValueOnce({ decision: { ok: false, code } });
    expect((await restore()).json().error.code).toBe("ROOM_UNAVAILABLE");
  }
  for (const reason of ["timeout", "upstream"] as const) {
    inspect.mockResolvedValueOnce({ decision: { ok: false, code: "AUTH_UNAVAILABLE", reason } });
    const r = await restore();
    expect(r.statusCode).toBe(503);
    expect(r.json().error.code).toBe("AUTH_UNAVAILABLE");
    expect(r.body).not.toContain(reason);
  }
  expect(consume).not.toHaveBeenCalled();
  consume.mockRejectedValueOnce(new InvitationNotSent());
  expect((await restore()).json().error.code).toBe("AUTH_UNAVAILABLE");
  consume.mockImplementationOnce(async (key) => {
    expect(await original(key)).toBeTruthy();
    throw Error("private");
  });
  const lost = await restore();
  expect(lost.statusCode).toBe(500);
  expect(lost.json().error.code).toBe("INTERNAL");
  expect((await restore()).json().error.code).toBe("ROOM_UNAVAILABLE");
  for (const category of [
    "banned",
    "role",
    "timeout",
    "upstream",
    "storage_unavailable",
    "storage_unknown",
    "miss",
  ])
    expect(logs()).toContain(`"outcome":"${category}"`);
  for (const value of [ref, secret, headers.cookie, "private"]) expect(logs()).not.toContain(value);
});

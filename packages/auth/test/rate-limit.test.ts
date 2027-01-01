import { projectLogin } from "@odysseia/core/server";
import { expect, it, vi } from "vitest";
import { discord } from "../src/discord.js";
import { config, harness, random } from "./fixture.js";

const limited = (retryAfterSeconds: number) => ({
  ok: false,
  code: "RATE_LIMITED",
  retryAfterSeconds,
});
function limit(seconds: unknown, headers: Record<string, string> = {}) {
  return Response.json({ retry_after: seconds }, { status: 429, headers });
}
async function onlyB() {
  const h = harness({ ...config, qualificationMaxSeconds: 0 }),
    b = h.browser();
  h.upstream.members.set("111", []).set("222", ["22"]);
  expect((await (await b.start(random())).finish()).ok).toBe(true);
  return { ...h, b };
}
it("恢复时限流 120 秒，等待不再查资料或成员，到期恢复", async () => {
  const h = await onlyB();
  h.transport.mockClear();
  h.transport.mockResolvedValueOnce(limit(120));
  const t0 = h.clock.ms;
  const samples = [];
  for (const t of [0, 1, 31, 91, 120]) {
    h.clock.ms = t0 + t * 1000;
    const d = t === 0 ? await h.b.session() : (await h.auth.inspect(h.b.input())).decision;
    samples.push([
      t,
      d.ok ? "通过" : d.code,
      "retryAfterSeconds" in d ? d.retryAfterSeconds : 0,
      h.transport.mock.calls.length,
    ]);
  }
  expect(samples).toEqual([
    [0, "RATE_LIMITED", 120, 1],
    [1, "RATE_LIMITED", 119, 1],
    [31, "RATE_LIMITED", 89, 1],
    [91, "RATE_LIMITED", 29, 1],
    [120, "通过", 0, 4],
  ]);
});
it("A 服不符且 B 服限流，同一授权跨会话不重复核验，原席只取本人身份", async () => {
  const h = await onlyB();
  const other = h.browser();
  expect((await (await other.start()).finish()).ok).toBe(true);
  h.transport.mockClear();
  h.transport
    .mockResolvedValueOnce(Response.json(h.upstream.user))
    .mockResolvedValueOnce(Response.json({ roles: [] }))
    .mockResolvedValueOnce(limit(4.125, { "x-ratelimit-scope": "user" }));
  const a = await h.auth.inspect(h.b.input());
  h.clock.ms += 125;
  const b = await h.b.session();
  expect(h.transport).toHaveBeenCalledTimes(3);
  expect(a.decision).toEqual(limited(4.125));
  expect(b).toEqual(limited(4));
  expect(JSON.stringify(projectLogin(b, "test"))).not.toContain("retryAfter");
  expect(await other.session()).toEqual(limited(4));
  expect(h.transport).toHaveBeenCalledTimes(3);
  expect((await h.auth.originalSeat(other.input())).decision).toMatchObject({
    ok: true,
    identity: { guildId: null, roleIds: [] },
  });
  expect(await other.session()).toEqual(limited(4));
  expect(h.transport).toHaveBeenCalledTimes(4);
});
it.each(["user", "shared"])("A 服 %s 限流，B 服合格仍通过，等待期间只跳过 A", async (scope) => {
  const h = await onlyB();
  h.transport.mockClear();
  h.transport
    .mockResolvedValueOnce(Response.json(h.upstream.user))
    .mockResolvedValueOnce(limit(4, { "x-ratelimit-scope": scope }));
  for (const ms of [0, 3999, 1]) {
    h.clock.ms += ms;
    expect(await h.b.session()).toMatchObject({
      ok: true,
      identity: { guildId: "222", roleIds: ["22"] },
    });
  }
  expect(h.transport.mock.calls.map(([url]) => url.split("/@me")[1])).toEqual([
    "",
    "/guilds/111/member",
    "/guilds/222/member",
    "",
    "/guilds/222/member",
    "",
    "/guilds/111/member",
    "/guilds/222/member",
  ]);
});
it.each(["global", "unknown"])("A 服返回 %s 时不继续探查 B，也不重复完整核验", async (scope) => {
  const h = await onlyB();
  h.transport.mockClear();
  h.transport
    .mockResolvedValueOnce(Response.json(h.upstream.user))
    .mockResolvedValueOnce(
      scope === "global"
        ? Response.json(
            { global: true, retry_after: 4 },
            { status: 429, headers: { "x-ratelimit-scope": "user" } },
          )
        : limit(4),
    );
  expect(await h.b.session()).toEqual(limited(4));
  h.clock.ms += 1000;
  expect(await h.b.session()).toEqual(limited(3));
  expect(h.transport).toHaveBeenCalledTimes(2);
});
it("两名玩家并发，甲的用户级限流不影响乙，甲到期恢复", async () => {
  const { client, send, a, b, clock } = sample();
  send.mockResolvedValueOnce(limit(120, { "x-ratelimit-scope": "user" }));
  for (const t of [0, 119, 120]) {
    clock.ms = 1234 + t * 1000;
    send.mockResolvedValueOnce(Response.json({ id: t === 120 ? "41" : "42", username: "样本" }));
    const [first, second] = await Promise.allSettled([client.profile(a), client.profile(b)]);
    expect(first).toMatchObject(
      t < 120
        ? { status: "rejected", reason: { code: "RATE_LIMITED", retryAfterSeconds: 120 - t } }
        : { status: "fulfilled", value: { discordId: "41" } },
    );
    expect(second).toMatchObject({ status: "fulfilled", value: { discordId: "42" } });
    expect(send).toHaveBeenCalledTimes(t === 0 ? 2 : t === 119 ? 3 : 5);
  }
});
it("超时与普通上游故障在服务端区分，失败清理后可恢复", async () => {
  const h = await onlyB();
  h.transport.mockRejectedValueOnce(new DOMException("synthetic", "TimeoutError"));
  expect(await h.b.session()).toEqual({ ok: false, code: "AUTH_UNAVAILABLE", reason: "timeout" });
  h.transport.mockResolvedValueOnce(new Response(null, { status: 503 }));
  expect(await h.b.session()).toEqual({ ok: false, code: "AUTH_UNAVAILABLE", reason: "upstream" });
  expect((await h.b.session()).ok).toBe(true);
});
// 所有等待样例使用独立时钟和合成授权，不根据服务端响应自动重试。
it.each([
  ["3", 1, 3],
  ["1", 4.125, 4.125],
  ["0.25", null, 0.25],
  [null, 0.0001, 0.001],
  ["", 1.75, 1.75],
  ["-1", 0, 30],
  ["NaN", null, 30],
  ["Infinity", 2, 2],
  ["1e7", "2", 30],
  ["0x10", -1, 30],
  ["12345678901234567890", 2, 2],
  [null, Number.MAX_VALUE, 30],
  [null, null, 30],
  ["0", 0, 30],
] as const)("等待头 %s、响应体 %s，保守等待 %s 秒", async (header, json, seconds) => {
  const h = harness();
  const b = h.browser();
  h.transport.mockResolvedValueOnce(limit(json, header === null ? {} : { "retry-after": header }));
  const a = await b.start();
  expect(await h.auth.complete(a.callback)).toEqual(limited(seconds));
  h.clock.ms += seconds * 1000 - 1;
  expect(await (await b.start()).finish()).toEqual(limited(0.001));
  expect(h.transport).toHaveBeenCalledTimes(1);
  expect(h.sessions.size + h.accounts.size).toBe(0);
  h.clock.ms++;
  expect((await (await b.start()).finish()).ok).toBe(true);
});
it.each([
  ["2.6", 2.6],
  [null, 30],
])("异常 JSON，等待头 %s", async (header, seconds) => {
  const h = harness();
  h.transport.mockResolvedValueOnce(
    new Response("{", { status: 429, headers: header ? { "retry-after": String(header) } : {} }),
  );
  expect(await (await h.browser().start()).finish()).toEqual(limited(Number(seconds)));
});
const player = { discordId: "42", displayName: "隔离玩家", avatarUrl: null };
function sample() {
  const clock = { ms: 1234 };
  const send = vi.fn(async (url: string, _options: RequestInit) =>
    url.endsWith("/@me")
      ? Response.json({ id: "42", username: "样本" })
      : Response.json({ roles: ["12"] }),
  );
  const client = discord(config, random(), send, () => clock.ms);
  return { send, client, clock, a: random(), b: random() };
}
it("两服共享限流，其他授权也省去资料请求，首个可用服到期即恢复", async () => {
  const { client, send, a, b, clock } = sample();
  const shared = { "x-ratelimit-scope": "shared" };
  send
    .mockResolvedValueOnce(limit(6, shared))
    .mockResolvedValueOnce(limit(1, { ...shared, "retry-after": "2.125" }));
  await expect(client.qualify(player, a)).rejects.toMatchObject({
    code: "RATE_LIMITED",
    retryAfterSeconds: 2.125,
  });
  clock.ms += 2124;
  await expect(client.profile(b, true)).rejects.toMatchObject({ retryAfterSeconds: 0.001 });
  expect(send).toHaveBeenCalledTimes(2);
  clock.ms++;
  await expect(client.profile(b, true)).resolves.toMatchObject({ discordId: "42" });
  send.mockResolvedValueOnce(Response.json({ roles: ["22"] }));
  await expect(client.qualify(player, b)).resolves.toMatchObject({ guildId: "222" });
  expect(send).toHaveBeenCalledTimes(4);
});
it("读取全局限流的响应体时已到期，本次仍终止，下次显式核验才恢复", async () => {
  const { client, send, a, clock } = sample();
  const response = limit(0.01, { "x-ratelimit-scope": "user" });
  vi.spyOn(response, "json").mockImplementationOnce(async () => {
    clock.ms += 10;
    return { global: true, retry_after: 0.01 };
  });
  send.mockResolvedValueOnce(response);
  await expect(client.qualify(player, a)).rejects.toMatchObject({ code: "RATE_LIMITED" });
  expect(send).toHaveBeenCalledTimes(1);
  await expect(client.qualify(player, a)).resolves.toMatchObject({ guildId: "111" });
  expect(send).toHaveBeenCalledTimes(2);
});
it("A 服局部等待不能盖过 B 服明确撤权", async () => {
  const { client, send, a } = sample();
  send
    .mockResolvedValueOnce(limit(5, { "x-ratelimit-scope": "user" }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }));
  await expect(client.qualify(player, a)).rejects.toMatchObject({ code: "SESSION_EXPIRED" });
  expect(send).toHaveBeenCalledTimes(2);
});
it("到期的等待在下次访问时清理，时钟回拨也不复活旧记录", async () => {
  const { client, send, clock, a, b } = sample();
  send.mockResolvedValueOnce(limit(1, { "x-ratelimit-scope": "user" }));
  await expect(client.profile(a)).rejects.toMatchObject({ retryAfterSeconds: 1 });
  clock.ms += 1000;
  await client.profile(b);
  clock.ms--;
  await expect(client.profile(a)).resolves.toMatchObject({ discordId: "42" });
  expect(send).toHaveBeenCalledTimes(3);
});
it("同一授权乱序到达的短 429 不覆盖长等待", async () => {
  const { client, send, clock, a } = sample();
  let resolve!: (response: Response) => void;
  const slow = new Promise<Response>((done) => {
    resolve = done;
  });
  send.mockImplementationOnce(() => slow).mockResolvedValueOnce(limit(12.125));
  const first = client.profile(a);
  await expect(client.profile(a)).rejects.toMatchObject({ retryAfterSeconds: 12.125 });
  clock.ms += 125;
  resolve(limit(1));
  await expect(first).rejects.toMatchObject({ retryAfterSeconds: 12 });
  clock.ms += 1000;
  await expect(client.profile(a)).rejects.toMatchObject({ retryAfterSeconds: 11 });
  expect(send).toHaveBeenCalledTimes(2);
});
it.each(["global", "header", "body"])(
  "全局信号 %s 约束同授权所有路由，不连带独立授权",
  async (source) => {
    const { client, send, a, b } = sample();
    const headers = new Headers();
    headers.set("retry-after", "5");
    if (source === "header") headers.set("x-ratelimit-global", "true");
    if (source === "global") headers.set("x-ratelimit-scope", "global");
    send.mockResolvedValueOnce(
      Response.json({ retry_after: 10, global: source === "body" }, { status: 429, headers }),
    );
    await expect(client.profile(a)).rejects.toMatchObject({ code: "RATE_LIMITED" });
    await expect(client.qualify(player, a)).rejects.toMatchObject({ code: "RATE_LIMITED" });
    await expect(client.profile(b)).resolves.toMatchObject({ discordId: "42" });
    expect(send).toHaveBeenCalledTimes(2);
  },
);
it("共享成员限制跨授权，但同桶不同服务器按主要资源隔离", async () => {
  const { client, send, a, b } = sample();
  // 第一人只在第二服命中 429，另一人仍可由第一服独立核验。
  send
    .mockResolvedValueOnce(
      Response.json({ roles: [] }, { headers: { "x-ratelimit-bucket": "bucket" } }),
    )
    .mockResolvedValueOnce(
      limit(3, { "x-ratelimit-scope": "shared", "x-ratelimit-bucket": "bucket" }),
    );
  await expect(client.qualify(player, a)).rejects.toMatchObject({ code: "RATE_LIMITED" });
  await expect(client.qualify({ ...player, discordId: "43" }, b)).resolves.toMatchObject({
    guildId: "111",
  });
  send.mockResolvedValueOnce(Response.json({ roles: [] }));
  await expect(client.qualify({ ...player, discordId: "43" }, b)).rejects.toMatchObject({
    retryAfterSeconds: 3,
  });
  expect(send).toHaveBeenCalledTimes(4);
});
it.each(["user", "shared", "unknown"])("%s 路由隔离和跨账号影响", async (scope) => {
  const { client, send, a, b } = sample();
  send.mockResolvedValueOnce(limit(5, scope === "unknown" ? {} : { "x-ratelimit-scope": scope }));
  await expect(client.profile(a)).rejects.toMatchObject({ code: "RATE_LIMITED" });
  if (scope === "user") await expect(client.profile(b)).resolves.toMatchObject({ discordId: "42" });
  else await expect(client.profile(b)).rejects.toMatchObject({ code: "RATE_LIMITED" });
  await expect(client.qualify(player, b)).resolves.toMatchObject({ guildId: "111" });
  expect(send).toHaveBeenCalledTimes(scope === "user" ? 3 : 2);
});
it("Basic 同桶跨路径共享且不影响独立 Bearer，吊销异常保留秒数", async () => {
  const h = await onlyB();
  h.transport.mockClear();
  h.transport.mockResolvedValueOnce(
    new Response(null, { status: 200, headers: { "x-ratelimit-bucket": "both" } }),
  );
  await h.auth.disconnect(h.b.input());
  const b = h.browser();
  h.transport.mockResolvedValueOnce(
    Response.json(h.upstream.grant, { headers: { "x-ratelimit-bucket": "both" } }),
  );
  expect((await (await b.start()).finish()).ok).toBe(true);
  h.transport.mockResolvedValueOnce(
    limit(3, { "x-ratelimit-bucket": "both", "x-ratelimit-scope": "user" }),
  );
  expect(await (await h.browser().start()).finish()).toEqual(limited(3));
  expect((await b.session()).ok).toBe(true);
  const calls = h.transport.mock.calls.length;
  await expect(h.auth.disconnect(b.input())).rejects.toMatchObject({
    code: "RATE_LIMITED",
    retryAfterSeconds: 3,
  });
  expect(h.transport).toHaveBeenCalledTimes(calls);
  expect((await b.session()).ok).toBe(false);
});
it("仅 B 服合格，资料在途时注销或变更账户版本不能签发", async () => {
  for (const kind of ["logout", "version", "ban"]) {
    const h = await onlyB();
    h.transport.mockClear();
    h.transport.mockImplementationOnce(async () => {
      if (kind === "logout") await h.auth.logout(h.b.input());
      if (kind === "version") h.status.authVersion++;
      if (kind === "ban") h.status.banned = true;
      return Response.json(h.upstream.user);
    });
    const results = await Promise.all([h.b.session(), h.b.session()]);
    expect(results.every((d) => !d.ok)).toBe(true);
    h.status.banned = false;
    expect((await h.b.session()).ok).toBe(false);
  }
});

it("只有桶重置秒数可用时仍保留精度", async () => {
  const { client, send, a } = sample();
  send.mockResolvedValueOnce(limit(null, { "X-RateLimit-Reset-After": "9.125" }));
  await expect(client.profile(a)).rejects.toMatchObject({ retryAfterSeconds: 9.125 });
});
it("仅 B 服合格，inspect 逐路由只查一次，同会话在途合并，跨会话与后续请求独立", async () => {
  const h = await onlyB();
  const counts = () =>
    ["/token", "/@me", "/111/member", "/222/member"].map(
      (suffix) => h.transport.mock.calls.filter(([url]) => url.endsWith(suffix)).length,
    );
  const read = () => h.auth.inspect(h.b.input());
  expect(counts()).toEqual([1, 1, 1, 1]);
  expect((await read()).decision.ok).toBe(true);
  expect((await h.b.session()).ok).toBe(true);
  expect(counts()).toEqual([1, 3, 3, 3]);
  h.transport.mockClear();
  expect((await read()).decision.ok).toBe(true);
  expect(counts()).toEqual([0, 1, 1, 1]);
  h.transport.mockClear();
  expect((await Promise.all([read(), read()])).every((r) => r.decision.ok)).toBe(true);
  expect(counts()).toEqual([0, 1, 1, 1]);
  const second = h.browser();
  expect((await (await second.start()).finish()).ok).toBe(true);
  h.transport.mockClear();
  const results = await Promise.all([read(), read(), h.auth.inspect(second.input())]);
  expect(results.every((r) => r.decision.ok)).toBe(true);
  expect(counts()).toEqual([0, 2, 2, 2]);
  expect(h.transport).toHaveBeenCalledTimes(6);
  h.upstream.members.set("222", []);
  expect((await read()).decision).toEqual({ ok: false, code: "ROLE_REQUIRED" });
  expect(counts()).toEqual([0, 3, 3, 3]);
  expect(h.transport).toHaveBeenCalledTimes(9);
});
it("两页共享在途成员超时，下一次独立重查两服", async () => {
  const h = await onlyB();
  h.transport.mockClear();
  h.transport
    .mockResolvedValueOnce(Response.json(h.upstream.user))
    .mockResolvedValueOnce(Response.json({ roles: [] }))
    .mockRejectedValueOnce(new DOMException("synthetic", "TimeoutError"));
  const failed = { ok: false, code: "AUTH_UNAVAILABLE", reason: "timeout" };
  expect(await Promise.all([h.b.session(), h.b.session()])).toEqual([failed, failed]);
  expect(h.transport).toHaveBeenCalledTimes(3);
  expect((await h.b.session()).ok).toBe(true);
  expect(h.transport).toHaveBeenCalledTimes(6);
});

it("已收到限流头时不等待响应体才拦截，解码时间从剩余秒数扣除", async () => {
  const { client, send, a, clock } = sample();
  const response = limit(8, { "retry-after": "6", "x-ratelimit-scope": "user" });
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started!: () => void;
  const reading = new Promise<void>((resolve) => {
    started = resolve;
  });
  vi.spyOn(response, "json").mockImplementationOnce(async () => {
    started();
    await waiting;
    return { retry_after: 8 };
  });
  send.mockResolvedValueOnce(response);
  const first = client.profile(a);
  await reading;
  clock.ms += 1000;
  const second = client.profile(a);
  release();
  const [initial, repeated] = await Promise.allSettled([first, second]);
  expect(send).toHaveBeenCalledTimes(1);
  expect(repeated).toMatchObject({ status: "rejected", reason: { retryAfterSeconds: 5 } });
  expect(initial).toMatchObject({ status: "rejected", reason: { retryAfterSeconds: 7 } });
});

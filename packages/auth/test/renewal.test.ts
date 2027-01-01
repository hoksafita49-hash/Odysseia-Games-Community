import { createHash } from "node:crypto";
import type { SessionReply } from "@odysseia/core/server";
import { expect, it, vi } from "vitest";
import { config, harness, random, recheck } from "./fixture.js";

const expired = { decision: { ok: false, code: "SESSION_EXPIRED" } };
const digest = (raw: string) => createHash("sha256").update(raw).digest("hex");

async function ready(settings = config) {
  const h = harness(settings);
  const a = h.browser();
  expect((await (await a.start()).finish()).ok).toBe(true);
  h.clock.ms += 16 * 60_000;
  return { ...h, a };
}

function issued(reply: SessionReply) {
  if (!reply.decision.ok || reply.cookie?.kind !== "set") throw Error("未签发后继");
  return reply.cookie;
}

it.each([true, false])("共享同名 Cookie，200 先到为 %s，多次并发只有一个写入者", async (first) => {
  const { a, auth, clock } = await ready();
  let jar: string | undefined = a.cookie();
  for (const n of [2, 8, 4]) {
    const old = a.input(jar);
    const replies = await Promise.all(Array.from({ length: n }, () => auth.inspect(old)));
    const wins = replies.filter((r) => r.decision.ok);
    const losses = replies.filter((r) => !r.decision.ok);
    expect(wins).toHaveLength(1);
    expect(losses).toHaveLength(n - 1);
    for (const { cookie } of first ? [...wins, ...losses] : [...losses, ...wins]) {
      if (cookie) jar = cookie.kind === "set" ? cookie.value : undefined;
    }
    expect((await auth.session({ ...old, cookie: jar })).ok).toBe(true);
    for (const loss of losses) expect(loss).toEqual(expired);
    expect(await auth.inspect(old)).toEqual(expired);
    expect((await auth.session(old)).ok).toBe(false);
    clock.ms += 16 * 60_000;
  }
  await auth.logout(a.input());
  expect((await a.session(jar)).ok).toBe(false);
});

it("在途旧请求收到上游 401 不追撤已完成的重新登录", async () => {
  const { a, auth, transport, browser } = await ready(recheck);
  const b = browser(a.cookie());
  const next = await b.start();
  transport.mockImplementationOnce(async () => {
    await next.finish();
    return new Response(null, { status: 401 });
  });
  const late = await auth.inspect(a.input());
  expect((await b.session()).ok).toBe(true);
  expect(late).toEqual(expired);
});

async function pendingRefresh(h: Awaited<ReturnType<typeof ready>>) {
  const refresh = h.auth.refreshOnline;
  if (!refresh) throw Error("缺少在线复核");
  let release!: (response: Response) => void;
  const pending = new Promise<Response>((done) => {
    release = done;
  });
  let started!: () => void;
  const reading = new Promise<void>((done) => {
    started = done;
  });
  h.transport.mockImplementationOnce(() => {
    started();
    return pending;
  });
  const late = refresh(h.a.cookie());
  await reading;
  return () => {
    release(new Response(null, { status: 401 }));
    return late;
  };
}
it.each(["普通续签", "再续签", "独立重登"])("后台 401 追及同凭据的%s边界", async (event) => {
  const h = await ready({ ...config, qualificationRefreshSeconds: 60 });
  const loss = vi.fn();
  h.auth.onLoss?.(loss);
  const reject = await pendingRefresh(h);
  let cookie = issued(await h.auth.inspect(h.a.input())).value;
  if (event === "再续签") {
    h.clock.ms += 16 * 60_000;
    cookie = issued(await h.auth.inspect(h.a.input(cookie))).value;
  }
  const previous = digest(cookie);
  if (event === "独立重登") {
    h.upstream.grant.access_token = random();
    const next = h.browser(cookie);
    expect((await (await next.start()).finish()).ok).toBe(true);
    cookie = next.cookie();
  }
  expect(h.auth.qualified?.(cookie)).toBe(true);
  expect(await reject()).toBeUndefined();
  expect(loss).toHaveBeenCalledExactlyOnceWith({ revoked: previous });
  h.transport.mockClear();
  expect(h.auth.qualified?.(cookie)).toBe(event === "独立重登");
  if (event === "独立重登") {
    expect((await h.a.session(cookie)).ok).toBe(true);
  } else {
    expect(await h.auth.inspect(h.a.input(cookie))).toEqual(expired);
    expect(await h.auth.originalSeat(h.a.input(cookie))).toEqual(expired);
  }
  expect(h.transport).not.toHaveBeenCalled();
});

it("普通续签已写入但尚未返回时确认 401，不交付后继或留下有效记录", async () => {
  const h = await ready({ ...config, qualificationRefreshSeconds: 60 });
  const reject = await pendingRefresh(h);
  const rotate = h.store.rotate;
  let committed = false;
  vi.spyOn(h.store, "rotate").mockImplementationOnce(async (key, next) => {
    committed = await rotate(key, next);
    await reject();
    return committed;
  });
  const result = await h.auth.inspect(h.a.input());
  expect(result.decision).toEqual(expired.decision);
  expect(result.cookie?.kind).toBeUndefined();
  expect(committed).toBe(true);
  expect(h.sessions.size).toBe(0);
});

it("上游 401 已确认、条件失效写入仍在途时，不能从旧摘要再发起续签", async () => {
  const h = await ready({ ...config, qualificationRefreshSeconds: 60 });
  const reject = await pendingRefresh(h);
  const revoke = h.store.revokeUpstream;
  if (!revoke) throw Error("缺少条件失效");
  let result: SessionReply | undefined;
  const loss = vi.fn();
  h.auth.onLoss?.(() => {
    throw Error("模拟监听器故障");
  });
  h.auth.onLoss?.(loss);
  let beforeWrite = false;
  vi.spyOn(h.store, "revokeUpstream").mockImplementationOnce(async (key) => {
    beforeWrite = loss.mock.calls.length === 1 && h.sessions.has(key);
    result = await h.auth.inspect(h.a.input());
    return revoke(key);
  });
  h.transport.mockClear();
  await reject();
  expect(beforeWrite).toBe(true);
  expect(loss).toHaveBeenCalledExactlyOnceWith({ revoked: digest(h.a.cookie()) });
  expect(result?.decision).toEqual(expired.decision);
  expect(result?.cookie?.kind).toBeUndefined();
  expect(h.sessions.size).toBe(0);
  expect(h.transport).not.toHaveBeenCalled();
});
it("重新授权的旧摘要在签发前被轮换，只拒绝该回调，不清后继，不重试签发", async () => {
  const { a, auth, store } = await ready();
  const { callback } = await a.start();
  const issue = store.issue;
  let successor = "";
  const spy = vi.spyOn(store, "issue").mockImplementationOnce(async (input) => {
    successor = issued(await auth.inspect(a.input())).value;
    return issue(input);
  });
  const finish = () => auth.finish({ ...callback, ...a.input() });
  expect(await finish()).toEqual(expired);
  expect(await finish()).toEqual({ decision: { ok: false, code: "UNAUTHORIZED" } });
  expect(spy).toHaveBeenCalledTimes(1);
  expect((await a.session(successor)).ok).toBe(true);
});

it.each(["注销", "封禁", "撤权"])("轮换提交前%s，禁止交付后继", async (reason) => {
  const { a, auth, status, store } = await ready();
  const rotate = store.rotate;
  vi.spyOn(store, "rotate").mockImplementationOnce(async (hash, next) => {
    if (reason === "注销") await auth.logout(a.input());
    if (reason === "封禁") status.banned = true;
    if (reason === "撤权") status.authVersion++;
    return rotate(hash, next);
  });
  expect(await auth.inspect(a.input())).toEqual(expired);
  status.banned = false;
  expect((await a.session()).ok).toBe(false);
});

it("轮换提交后即使成功响应迟到，封禁和解封也不恢复旧链", async () => {
  const { a, auth, status } = await ready();
  const next = issued(await auth.inspect(a.input()));
  status.banned = true;
  status.banned = false;
  expect((await a.session(next.value)).ok).toBe(false);
  expect((await a.session()).ok).toBe(false);
});

it("过期后携残留 Cookie 新授权，不能沿用已失效的链", async () => {
  const { a, clock, store, browser, auth } = await ready();
  clock.ms += 14 * 60_000;
  expect(await store.read(digest(a.cookie()))).toBeNull();
  expect(await auth.inspect(a.input())).toEqual(expired);
  const b = browser(a.cookie());
  expect((await (await b.start()).finish()).ok).toBe(true);
  await auth.logout(a.input());
  expect((await b.session()).ok).toBe(true);
});

it("上游暂时不可用只拒绝本次请求，不写 Cookie，不撤销", async () => {
  const { a, auth, transport } = await ready(recheck);
  transport.mockRejectedValueOnce(Error("离线"));
  expect(await auth.inspect(a.input())).toEqual({
    decision: { ok: false, code: "AUTH_UNAVAILABLE", reason: "upstream" },
  });
  expect((await a.session()).ok).toBe(true);
});

it("新签 Cookie 在空闲截止时自然过期，数据库绝对上限不随续期延长", async () => {
  const { a, auth, store, clock } = await ready();
  const next = issued(await auth.inspect(a.input()));
  const row = await store.read(digest(next.value));
  expect(next.expiresAt).toBe(clock.ms + 30 * 60_000);
  expect(row?.idleUntil).toBe(next.expiresAt);
  expect(row?.expiresAt).toBeGreaterThan(next.expiresAt);
});

it("事务开始时旧链尚未过期，签发时遇到注销或过期不能改走无前序登录", async () => {
  const { a, auth, clock } = await ready();
  clock.ms += 13 * 60_000;
  const { callback } = await a.start();
  await auth.logout(a.input());
  clock.ms += 60_000;
  expect(await auth.finish({ ...callback, ...a.input() })).toEqual(expired);
});

it("残留摘要无法通过改写到期时间跳过旧链检查", async () => {
  const { a, auth } = await ready();
  const bad = Buffer.from(a.cookie(), "base64url");
  bad.fill(0, 0, 6);
  const { callback } = await a.start();
  expect(await auth.finish({ ...callback, ...a.input(bad.toString("base64url")) })).toEqual(
    expired,
  );
  expect((await a.session()).ok).toBe(true);
});

it("旧存储上游确定失效后即使删除失败，也不泄露或复活旧凭据", async () => {
  const { a, auth, store, transport } = await ready(recheck);
  transport.mockResolvedValueOnce(new Response(null, { status: 401 }));
  delete store.revokeUpstream;
  vi.spyOn(store, "revoke").mockRejectedValueOnce(Error("存储暂不可用"));
  expect(await auth.inspect(a.input())).toEqual({
    decision: { ok: false, code: "AUTH_UNAVAILABLE" },
  });
  expect(await auth.inspect(a.input())).toEqual(expired);
  expect(await store.read(digest(a.cookie()))).toBeNull();
});

it("已轮换的前序即使查无记录也不能省略，回调失败不影响现有后继", async () => {
  const { a, auth, store } = await ready();
  const next = issued(await auth.inspect(a.input()));
  const { callback } = await a.start();
  const spy = vi.spyOn(store, "issue");
  expect(await auth.finish({ ...callback, ...a.input() })).toEqual(expired);
  expect(spy).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ previousHash: digest(a.cookie()) }),
  );
  expect((await a.session(next.value)).ok).toBe(true);
});

it("解封后保留旧 Cookie，必须完整重新授权，旧版本始终不能访问", async () => {
  const { a, auth, browser, status, store } = await ready();
  status.banned = true;
  expect(await auth.inspect(a.input())).toEqual(expired);
  expect(await (await browser(a.cookie()).start()).finish()).toMatchObject({ code: "BANNED" });
  status.banned = false;
  expect(await auth.inspect(a.input())).toEqual(expired);
  const issue = vi.spyOn(store, "issue");
  const b = browser(a.cookie());
  const login = await b.start();
  expect((await login.finish()).ok).toBe(true);
  expect(b.cookie() === a.cookie()).toBe(false);
  expect(await login.finish()).toEqual({ ok: false, code: "UNAUTHORIZED" });
  expect(issue).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ previousHash: digest(a.cookie()), expected: { ...status } }),
  );
  expect(await auth.inspect(a.input())).toEqual(expired);
  expect(await auth.rotate(a.input())).toEqual(expired);
  expect((await b.session()).ok).toBe(true);
  await auth.logout(a.input());
  expect((await b.session()).ok).toBe(false);
});

it("失效前序不能跨账户重签，篡改原 Cookie 也不能省略前序", async () => {
  const { a, auth, status, upstream } = await ready();
  status.authVersion++;
  const bad = Buffer.from(a.cookie(), "base64url");
  bad[6] = (bad[6] ?? 0) ^ 1;
  for (const cookie of [bad.toString("base64url"), a.cookie()]) {
    if (cookie === a.cookie()) upstream.user.id = "90";
    const { callback } = await a.start();
    expect(await auth.finish({ ...callback, ...a.input(cookie) })).toEqual(expired);
  }
});

it.each(["退出", "再封禁", "变更版本"])("解封重登提交前%s，旧快照不得补签", async (event) => {
  const { a, status, store, auth } = await ready();
  status.banned = true;
  status.banned = false;
  const issue = store.issue;
  const spy = vi.spyOn(store, "issue").mockImplementationOnce(async (input) => {
    if (event === "退出") await auth.logout(a.input());
    if (event === "再封禁") status.banned = true;
    if (event === "变更版本") status.authVersion++;
    return issue(input);
  });
  const { callback } = await a.start();
  const result = await auth.finish({ ...callback, ...a.input() });
  expect(result.decision.ok).toBe(false);
  expect(result.cookie).toBeUndefined();
  expect(spy).toHaveBeenCalledTimes(1);
  status.banned = false;
  expect(await auth.inspect(a.input())).toEqual(expired);
});

it("解封后仍须符合身份组，两个全新授权竞争同一前序只能签发一次", async () => {
  const { a, auth, store, status, upstream } = await ready();
  status.banned = true;
  status.banned = false;
  upstream.members.set("111", []);
  const spy = vi.spyOn(store, "issue");
  const rejected = await a.start();
  expect(await auth.finish({ ...rejected.callback, ...a.input() })).toEqual({
    decision: { ok: false, code: "ROLE_REQUIRED" },
  });
  expect(spy).not.toHaveBeenCalled();
  upstream.members.set("111", ["12"]);
  const starts = await Promise.all([a.start(), a.start()]);
  const results = await Promise.all(
    starts.map(({ callback }) => auth.finish({ ...callback, ...a.input() })),
  );
  const winner = results.find((r) => r.decision.ok);
  if (!winner) throw Error("缺少签发结果");
  expect(results.filter((r) => !r.decision.ok)).toEqual([expired]);
  expect(spy).toHaveBeenCalledTimes(2);
  expect((await a.session(issued(winner).value)).ok).toBe(true);
  expect(await auth.inspect(a.input())).toEqual(expired);
});

it.each(["账户", "版本"])("重登返回的%s与已核验快照不同，不交付 Cookie", async (field) => {
  const { a, auth, status, store } = await ready();
  vi.spyOn(store, "issue").mockImplementationOnce(async ({ session }) => ({
    accountId: field === "账户" ? "other" : status.accountId,
    authVersion: field === "版本" ? status.authVersion + 1 : status.authVersion,
    expiresAt: session.expiresAt,
  }));
  const { callback } = await a.start();
  expect(await auth.finish({ ...callback, ...a.input() })).toEqual({
    decision: { ok: false, code: "AUTH_UNAVAILABLE" },
  });
});

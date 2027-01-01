import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { createWebOAuth } from "../src/index.js";
import { config, harness, random, recheck, userId } from "./fixture.js";

it.each([false, true])("有效资格复用至本次会话，次服命中 %s", async (second) => {
  const h = harness(config);
  if (second) h.upstream.members.set("111", 404).set("222", ["22"]);
  const a = h.browser();
  const login = await (await a.start(random())).finish();
  if (!login.ok) throw Error("登录失败");
  expect(h.transport).toHaveBeenCalledTimes(second ? 4 : 3);
  h.transport.mockClear();
  const expected = { ...login.identity };
  login.identity.displayName = "调用方修改";
  expect(await a.session()).toMatchObject({ identity: expected });
  expect(await h.auth.inspect(a.input())).toMatchObject({ decision: { identity: expected } });
  expect(await h.auth.invite(a.input(), async () => true)).toMatchObject({ ok: true });
  expect(await h.auth.originalSeat(a.input())).toMatchObject({
    decision: { identity: { ...expected, guildId: null, roleIds: [] } },
  });
  expect(h.transport).not.toHaveBeenCalled();
  h.status.banned = true;
  expect((await a.session()).ok).toBe(false);
  expect(h.transport).not.toHaveBeenCalled();
});

it.each([config, recheck])("同户确认撤组，旧窗口待接管资格失效 %#", async (settings) => {
  const h = harness(settings);
  const a = h.browser();
  await (await a.start()).finish();
  expect(h.auth.qualified?.(a.cookie())).toBe(true);
  const loss = vi.fn();
  const unsubscribe = h.auth.onLoss?.(loss);
  h.upstream.members.set("111", []);
  expect(await (await h.browser().start()).finish()).toMatchObject({ code: "ROLE_REQUIRED" });
  await h.auth.refreshOnline?.(a.cookie());
  expect(loss).toHaveBeenCalledExactlyOnceWith({ role: userId });
  unsubscribe?.();
  expect(h.auth.qualified?.(a.cookie())).toBe(false);
  expect(await a.session()).toMatchObject({ code: "ROLE_REQUIRED" });
  expect(loss).toHaveBeenCalledTimes(1);
  expect((await h.auth.originalSeat(a.input())).decision).toMatchObject({
    ok: true,
    identity: { guildId: null, roleIds: [] },
  });
  expect(h.auth.qualified?.(a.cookie())).toBe(false);
});

it("撤组后同一窗口的新核验不复用旧成员请求，迟到成功不能覆盖恢复后的新组", async () => {
  const h = harness(recheck);
  const a = h.browser(),
    b = h.browser();
  for (const page of [a, b]) expect((await (await page.start()).finish()).ok).toBe(true);
  let renewed: ReturnType<typeof a.session> | undefined;
  let removed: Awaited<ReturnType<typeof b.session>> | undefined;
  h.transport
    .mockResolvedValueOnce(Response.json(h.upstream.user))
    .mockImplementationOnce(async () => {
      h.upstream.members.set("111", []);
      removed = await b.session();
      h.upstream.members.set("222", ["22"]);
      renewed = a.session();
      return Response.json({ roles: ["12"] });
    });
  const old = await a.session();
  expect(removed).toEqual({ ok: false, code: "ROLE_REQUIRED" });
  expect(old).toEqual(removed);
  expect(await renewed).toMatchObject({ ok: true, identity: { guildId: "222", roleIds: ["22"] } });
  expect(h.auth.qualified?.(a.cookie())).toBe(true);
});

it.each(["复读", "签发", "续签", "提权"])(
  "同户撤组发生在%s等待中，旧成功不能交付或写回资格",
  async (stage) => {
    const h = harness({ ...config, qualificationRefreshSeconds: 60 });
    const a = h.browser();
    const b = h.browser();
    for (const page of [a, b]) expect((await (await page.start()).finish()).ok).toBe(true);
    h.clock.ms += 16 * 60_000;
    const refresh = h.auth.refreshOnline;
    if (!refresh) throw Error("缺少在线复核");
    const loss = vi.fn();
    h.auth.onLoss?.(loss);
    const withdraw = async () => {
      h.upstream.members.set("111", []);
      await refresh(b.cookie());
    };
    let late: string | undefined;
    let cookie: string | undefined;
    let successor: string | undefined;
    if (stage === "签发") {
      const issue = h.store.issue;
      vi.spyOn(h.store, "issue").mockImplementationOnce(async (input) => {
        const issued = await issue(input);
        await withdraw();
        return issued;
      });
      const reply = await h.auth.finish({
        ...(await a.start()).callback,
        cookie: undefined,
        requestId: "test",
      });
      late = reply.decision.ok ? "通过" : reply.decision.code;
      cookie = reply.cookie?.kind;
    } else if (stage === "续签" || stage === "提权") {
      const rotate = h.store.rotate;
      vi.spyOn(h.store, "rotate").mockImplementationOnce(async (old, next) => {
        const changed = await rotate(old, next);
        await withdraw();
        return changed;
      });
      const reply =
        stage === "续签" ? await h.auth.inspect(a.input()) : await h.auth.rotate(a.input());
      late = reply.decision.ok ? "通过" : reply.decision.code;
      cookie = reply.cookie?.kind;
      if (reply.cookie?.kind === "set") successor = reply.cookie.value;
    } else {
      const read = h.store.read;
      vi.spyOn(h.store, "read")
        .mockImplementationOnce(read)
        .mockImplementationOnce(async (key) => {
          const row = await read(key);
          await withdraw();
          return row;
        });
      expect(await refresh(a.cookie())).toBeUndefined();
    }
    expect(h.auth.qualified?.(a.cookie())).toBe(false);
    expect(h.auth.qualified?.(b.cookie())).toBe(false);
    if (stage !== "复读") expect(late).toBe("ROLE_REQUIRED");
    expect(cookie).toBe(stage === "续签" ? "set" : undefined);
    expect(loss).toHaveBeenCalledExactlyOnceWith({ role: userId });
    expect(h.sessions.size).toBe(stage === "提权" ? 1 : 2);
    if (stage === "续签") {
      if (!successor) throw Error("普通换签未交付后继");
      expect(h.auth.qualified?.(successor)).toBe(false);
      expect(await a.session()).toMatchObject({ code: "SESSION_EXPIRED" });
      expect(await a.session(successor)).toMatchObject({ code: "ROLE_REQUIRED" });
      expect((await h.auth.originalSeat(a.input(successor))).decision).toMatchObject({
        ok: true,
        identity: { guildId: null, roleIds: [] },
      });
      expect(h.auth.qualified?.(successor)).toBe(false);
    }
    expect((await h.auth.originalSeat(b.input())).decision).toMatchObject({
      ok: true,
      identity: { guildId: null, roleIds: [] },
    });
    h.upstream.members.set("111", ["12"]);
    expect((await b.session()).ok).toBe(true);
  },
);
it("同服任一允许组即通过，换服、改名仍为同一账户", async () => {
  const h = harness(),
    a = h.browser(),
    b = h.browser();
  await (await a.start()).finish();
  h.upstream.members.set("111", 404).set("222", ["22"]);
  h.upstream.user.username = "已更名";
  expect(await (await b.start()).finish()).toMatchObject({
    identity: { guildId: "222", roleIds: ["22"], displayName: "已更名" },
  });
  expect([...h.accounts]).toEqual([userId]);
  expect((await a.session()).ok).toBe(true);
});
it("不拼接跨服身份组，全部未加入与无组都明确拒绝", async () => {
  for (const roles of [["22"], [], 404] as const) {
    const h = harness();
    h.upstream.members
      .set("111", typeof roles === "number" ? roles : [...roles])
      .set("222", ["11"]);
    expect(await (await h.browser().start()).finish()).toEqual({
      ok: false,
      code: "ROLE_REQUIRED",
    });
    expect(h.accounts.size).toBe(0);
    expect(h.sessions.size).toBe(0);
  }
});
it("空规则默认拒绝，可信开发者可免组，不能绕过封禁", async () => {
  const h = harness({ ...config, rules: [] });
  expect(await (await h.browser().start()).finish()).toMatchObject({ code: "ROLE_REQUIRED" });
  h.upstream.user.id = "90";
  expect(await (await h.browser().start()).finish()).toMatchObject({
    identity: { guildId: null, roleIds: [] },
  });
  h.status.banned = true;
  expect(await (await h.browser().start()).finish()).toMatchObject({ code: "BANNED" });
});
it("返回错用户、非法 ID、丢失字段不能建户", async () => {
  for (const id of ["0", "01", "18446744073709551616", "test"]) {
    const h = harness();
    h.upstream.user.id = id;
    expect((await (await h.browser().start()).finish()).ok).toBe(false);
    expect(h.accounts.size).toBe(0);
  }
  const h = harness();
  h.transport
    .mockResolvedValueOnce(Response.json(h.upstream.grant))
    .mockResolvedValueOnce(Response.json(h.upstream.user))
    .mockResolvedValueOnce(Response.json({ roles: ["12"], user: { id: "90" } }));
  expect((await (await h.browser().start()).finish()).ok).toBe(false);
  expect(h.accounts.size).toBe(0);
});
it("部分服务不可用时只放行已确认组合，未知不伪装为明确拒绝", async () => {
  const h = harness();
  h.upstream.members.set("111", 503).set("222", []);
  expect(await (await h.browser().start()).finish()).toMatchObject({ code: "AUTH_UNAVAILABLE" });
  expect(h.accounts.size).toBe(0);
  h.upstream.members.set("222", ["22"]);
  expect((await (await h.browser().start()).finish()).ok).toBe(true);
});
it("组撤销阻止普通准入，原席仍需有效认证，封禁立即停发", async () => {
  const h = harness(recheck),
    a = h.browser();
  await (await a.start()).finish();
  h.upstream.members.clear();
  h.upstream.members.set("111", []).set("222", 404);
  expect(await a.session()).toMatchObject({ code: "ROLE_REQUIRED" });
  expect(await h.auth.originalSeat(a.input())).toMatchObject({
    decision: { ok: true, identity: { roleIds: [] } },
  });
  h.status.banned = true;
  expect(await h.auth.originalSeat(a.input())).toMatchObject({
    decision: { code: "SESSION_EXPIRED" },
  });
  h.status.banned = false;
  expect(await a.session()).toMatchObject({ code: "SESSION_EXPIRED" });
});
it("登录和提权轮换，旧 Cookie、重复注销与续期竞争", async () => {
  const h = harness(),
    a = h.browser();
  await (await a.start()).finish();
  const b = h.browser(a.cookie());
  await (await b.start()).finish();
  expect(await a.session()).toMatchObject({ code: "SESSION_EXPIRED" });
  const result = await h.auth.rotate(b.input());
  if (result.cookie?.kind !== "set") throw Error("未轮换");
  const current = b.input(result.cookie.value);
  expect((await b.session()).ok).toBe(false);
  h.clock.ms += 16 * 60_000;
  const replies = await Promise.all([h.auth.inspect(current), h.auth.inspect(current)]);
  const cookies = replies.flatMap((r) => (r.cookie?.kind === "set" ? [r.cookie.value] : []));
  expect(cookies).toHaveLength(1);
  const renewed = b.input(cookies[0]);
  await h.auth.logout(renewed);
  await h.auth.logout(renewed);
  expect(await h.auth.session(renewed)).toMatchObject({ code: "SESSION_EXPIRED" });
  expect(h.sessions.size).toBe(0);
});
it("网络等待期间注销，迟到的身份结果不能复活会话", async () => {
  const h = harness(recheck),
    a = h.browser();
  await (await a.start()).finish();
  h.transport.mockImplementationOnce(async () => {
    await h.auth.logout(a.input());
    return Response.json(h.upstream.user);
  });
  expect(await a.session()).toMatchObject({ code: "SESSION_EXPIRED" });
  expect(h.sessions.size).toBe(0);
});
it("空闲和令牌到期取更早者，到点不再请求上游", async () => {
  for (const ttl of [60, 86400]) {
    const h = harness(),
      a = h.browser();
    h.upstream.grant.expires_in = ttl;
    await (await a.start()).finish();
    h.clock.ms += Math.min(ttl, 1800) * 1000;
    h.transport.mockClear();
    expect(await a.session()).toMatchObject({ code: "SESSION_EXPIRED" });
    expect(h.transport).not.toHaveBeenCalled();
  }
});
it("认证版本变更、上游授权失效与网络抖动分开处理", async () => {
  const h = harness(recheck),
    a = h.browser();
  await (await a.start()).finish();
  h.transport.mockRejectedValueOnce(Error(h.refresh));
  expect(await a.session()).toEqual({ ok: false, code: "AUTH_UNAVAILABLE", reason: "upstream" });
  expect((await a.session()).ok).toBe(true);
  h.status.authVersion++;
  expect(await a.session()).toMatchObject({ code: "SESSION_EXPIRED" });
  const b = h.browser();
  await (await b.start()).finish();
  h.transport.mockResolvedValueOnce(new Response(null, { status: 401 }));
  expect(await h.auth.originalSeat(b.input())).toMatchObject({
    decision: { code: "SESSION_EXPIRED" },
  });
  // 版本失效的行可等有界清理，读取和轮换必须已被拒绝。
  expect((await a.session()).ok).toBe(false);
  expect((await b.session()).ok).toBe(false);
});
it("签发锁内遇到封禁，拒绝建户或交付 Cookie", async () => {
  const h = harness(),
    a = h.browser();
  const issue = h.store.issue;
  vi.spyOn(h.store, "issue").mockImplementation(async (input) => {
    h.status.banned = true;
    return issue(input);
  });
  expect(await (await a.start()).finish()).toMatchObject({ code: "BANNED" });
  expect(h.accounts.size).toBe(0);
  expect(a.cookie()).toBe("");
});
it("上游吊销失败也不恢复本地会话，错误脱敏", async () => {
  const h = harness(),
    a = h.browser();
  await (await a.start()).finish();
  h.transport.mockRejectedValueOnce(Error(h.access));
  await expect(h.auth.disconnect(a.input())).rejects.toThrow("AUTH_UNAVAILABLE");
  expect(h.transport.mock.calls.at(-1)?.[0]).toBe("https://discord.com/api/oauth2/token/revoke");
  expect((await a.session()).ok).toBe(false);
});
it("state 摘要、预会话摘要与密文独立，目的地和密文篡改均失败", async () => {
  const h = harness(),
    a = h.browser(),
    start = await a.start();
  for (const tx of h.pending.values()) {
    expect(tx.stateHash).toMatch(/^[0-9a-f]{64}$/);
    expect(tx.preSessionHash).not.toBe(a.preSession);
    tx.destination = "invite";
  }
  expect((await start.finish()).ok).toBe(false);
  expect(h.transport).not.toHaveBeenCalled();
  await (await a.start()).finish();
  expect(JSON.stringify([...h.sessions])).not.toContain(h.access);
  for (const s of h.sessions.values()) s.payloadBox = random();
  expect((await a.session()).ok).toBe(false);
});
it("配置改变不能复用原事务", async () => {
  const h = harness(),
    a = await h.browser().start();
  const other = createWebOAuth({
    kind: "fixture",
    key: h.key,
    transport: h.transport,
    store: h.store,
    config: { ...config, clientId: "102" },
    now: () => h.clock.ms,
  });
  expect(await other.complete(a.callback)).toMatchObject({ code: "UNAUTHORIZED" });
  expect(h.transport).not.toHaveBeenCalled();
});
it("无独立证明的五类私房返回同一公开结果，合法引用另验且只消费一次", async () => {
  const h = harness(),
    a = h.browser(),
    ref = random();
  await (await a.start(ref)).finish();
  for (const reason of ["未知", "过期", "撤销", "无权", "已满"]) {
    const proof = async () => {
      throw Error(reason);
    };
    expect(await h.auth.invite(a.input(), proof)).toEqual({
      ok: false,
      version: 1,
      requestId: "test",
      error: { status: 403, code: "ROOM_UNAVAILABLE", message: "邀请不可用或无权加入" },
    });
  }
  const proof = vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false);
  expect(await h.auth.invite(a.input(), proof)).toEqual({ ok: true, returnTo: "/invite" });
  expect(proof).toHaveBeenCalledWith(
    createHash("sha256").update(`${a.preSession}:${ref}`).digest("hex"),
    userId,
  );
  expect(await h.auth.invite(a.input(), proof)).toMatchObject({
    error: { code: "ROOM_UNAVAILABLE" },
  });
});

it.each(["轮换", "重签"])("%s 后旧摘要普通读取不影响后继，显式注销覆盖整条链", async (method) => {
  const h = harness(),
    a = h.browser();
  await (await a.start()).finish();
  const b = h.browser(a.cookie());
  const sessionId = h.sessions.values().next().value?.sessionId;
  expect(sessionId).toBeTruthy();
  const lost = vi.fn();
  h.auth.onLoss?.(lost);
  let successor: string;
  if (method === "轮换") {
    const next = await h.auth.rotate(a.input());
    if (next.cookie?.kind !== "set") throw Error("未轮换");
    successor = next.cookie.value;
  } else {
    expect((await (await b.start()).finish()).ok).toBe(true);
    successor = b.cookie();
  }
  expect((await a.session()).ok).toBe(false);
  expect((await a.session(successor)).ok).toBe(true);
  expect(lost).not.toHaveBeenCalled();
  await h.auth.logout(a.input());
  await h.auth.logout(a.input());
  expect(lost).toHaveBeenCalledExactlyOnceWith({
    revoked: createHash("sha256").update(successor).digest("hex"),
    sessionId,
  });
  expect((await a.session(successor)).ok).toBe(false);
  expect(h.sessions.size).toBe(0);
});
it("预会话引用必须与目的地一起出现，不能拿授权成功替代访问证明", async () => {
  const h = harness(),
    b = h.browser();
  await expect(
    h.auth.begin({ request: { version: 1, destination: "invite" }, preSession: b.preSession }),
  ).rejects.toThrow();
  await (await b.start()).finish();
  const proof = vi.fn().mockResolvedValue(true);
  expect(await h.auth.invite(b.input(), proof)).toMatchObject({
    error: { code: "ROOM_UNAVAILABLE" },
  });
  expect(proof).not.toHaveBeenCalled();
});

it("显式设置八小时上限，持续活动仍在绝对截止时失效", async () => {
  const h = harness({ ...config, sessionMaxSeconds: 8 * 3600 }),
    a = h.browser();
  await (await a.start()).finish();
  let current = a.input();
  for (let i = 0; i < 23; i++) {
    h.clock.ms += 1_200_000;
    const renewed = await h.auth.inspect(current);
    expect(renewed.decision.ok).toBe(true);
    if (renewed.cookie?.kind === "set") current = a.input(renewed.cookie.value);
  }
  h.clock.ms += 1_200_000;
  expect(await h.auth.session(current)).toMatchObject({ code: "SESSION_EXPIRED" });
});
it("无 Cookie 不请求上游，锁内版本冲突不交付新凭据", async () => {
  const h = harness();
  expect(await h.auth.session({ cookie: undefined, requestId: "id" })).toEqual({
    ok: false,
    code: "UNAUTHORIZED",
  });
  expect(h.transport).not.toHaveBeenCalled();
  const a = h.browser();
  await (await a.start()).finish();
  const issue = h.store.issue;
  vi.spyOn(h.store, "issue").mockImplementationOnce(async (input) => {
    h.status.authVersion++;
    return issue(input);
  });
  const b = h.browser();
  expect(await (await b.start()).finish()).toMatchObject({ code: "SESSION_EXPIRED" });
  expect(b.cookie()).toBe("");
});

it("同会话过期并发只查一次，之后复用本次成功结果", async () => {
  const h = harness({ ...config, qualificationMaxSeconds: 60 }),
    b = h.browser();
  await (await b.start()).finish();
  h.clock.ms += 60_000;
  h.transport.mockClear();
  const results = await Promise.all([b.session(), b.session(), b.session()]);
  expect(results.every((x) => x.ok)).toBe(true);
  expect(h.transport).toHaveBeenCalledTimes(2);
  await b.session();
  expect(h.transport).toHaveBeenCalledTimes(2);
});
it.each([401, 403, 503])("后台复核 %i 不续登录、不延长资格", async (response) => {
  const h = harness({ ...config, qualificationRefreshSeconds: 60, qualificationMaxSeconds: 120 });
  const a = h.browser();
  await (await a.start()).finish();
  const until = h.clock.ms + 120_000;
  const refresh = h.auth.refreshOnline;
  if (!refresh) throw Error("未安装在线复核");
  const loss = vi.fn();
  h.auth.onLoss?.(loss);
  h.transport.mockClear();
  await refresh(a.cookie());
  expect(h.transport).not.toHaveBeenCalled();
  h.clock.ms += 60_000;
  if (response === 403) h.upstream.members.set("111", []);
  else h.transport.mockResolvedValueOnce(new Response(null, { status: response }));
  expect(await Promise.all([refresh(a.cookie()), refresh(a.cookie())])).toEqual([
    undefined,
    undefined,
  ]);
  if (response === 503) expect(loss).not.toHaveBeenCalled();
  else
    expect(loss).toHaveBeenCalledExactlyOnceWith(
      response === 403
        ? { role: userId }
        : { revoked: createHash("sha256").update(a.cookie()).digest("hex") },
    );
  expect(h.transport).toHaveBeenCalledTimes(response === 403 ? 3 : 1);
  expect(h.auth.qualified?.(a.cookie())).toBe(response === 503);
  if (response === 401) expect(await a.session()).toMatchObject({ code: "SESSION_EXPIRED" });
  if (response === 403) expect(await a.session()).toMatchObject({ code: "ROLE_REQUIRED" });
  if (response !== 503) return;
  h.clock.ms = until - 1;
  expect((await a.session()).ok).toBe(true);
  expect(h.transport).toHaveBeenCalledTimes(1);
  h.clock.ms++;
  h.upstream.members.set("111", []);
  expect(await a.session()).toMatchObject({ code: "ROLE_REQUIRED" });
});
it("七天登录上限和短凭据分别生效，换签不延长上一次资格", async () => {
  for (const ttl of [3700, 8 * 86400]) {
    const h = harness({ ...config, qualificationMaxSeconds: 1200 });
    h.upstream.grant.expires_in = ttl;
    const a = h.browser();
    await (await a.start()).finish();
    expect([...h.sessions.values()][0]?.expiresAt).toBe(h.clock.ms + Math.min(ttl, 604800) * 1000);
    h.clock.ms += 960_000;
    const next = await h.auth.inspect(a.input());
    if (next.cookie?.kind !== "set") throw Error("未续期");
    const current = next.cookie.value;
    h.transport.mockClear();
    expect((await a.session(current)).ok).toBe(true);
    expect(h.transport).not.toHaveBeenCalled();
    h.clock.ms += 240_000;
    h.upstream.members.set("111", []);
    expect(await a.session(current)).toMatchObject({ code: "ROLE_REQUIRED" });
    expect(await a.session()).toMatchObject({ code: "SESSION_EXPIRED" });
  }
});
it.each(["写入前", "写入后回执前"])("重签%s注销，旧摘要不能签出新会话", async (when) => {
  const h = harness(),
    a = h.browser();
  await (await a.start()).finish();
  const b = h.browser(a.cookie()),
    next = await b.start();
  if (when === "写入前") await h.auth.logout(a.input());
  else {
    const issue = h.store.issue;
    h.store.issue = async (input) => {
      const result = await issue(input);
      expect(h.sessions.has(input.session.sessionHash)).toBe(true);
      await h.auth.logout(a.input());
      return result;
    };
  }
  expect(await next.finish()).toMatchObject({ code: "SESSION_EXPIRED" });
  expect(h.sessions.size).toBe(0);
  expect(b.cookie()).toBe("");
  expect(await h.auth.inspect(a.input())).toEqual({
    decision: { ok: false, code: "SESSION_EXPIRED" },
  });
});

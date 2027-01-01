import { expect, it, vi } from "vitest";
import { harness, random, recheck, userId } from "./fixture.js";

const expired = { decision: { ok: false, code: "SESSION_EXPIRED" } };
const unauthorized = { decision: { ok: false, code: "UNAUTHORIZED" } };
async function login() {
  const h = harness(recheck),
    page = h.browser();
  h.upstream.members.set("111", []).set("222", ["22"]);
  expect((await (await page.start()).finish()).ok).toBe(true);
  const old = page.input();
  const begin = async () => {
    const { callback } = await page.start();
    return () => h.auth.finish({ ...callback, ...old });
  };
  async function withdraw() {
    h.transport.mockResolvedValueOnce(new Response(null, { status: 401 }));
    expect(await h.auth.inspect(old)).toEqual(expired);
    expect(h.sessions.size).toBe(0);
    h.clock.ms++;
    h.upstream.grant.access_token = random();
    h.transport.mockClear();
  }
  return { ...h, old, begin, withdraw, page };
}
it("B4 仅 B 服赋组，撤权后原预会话和残留 Cookie 首次完整授权即恢复同户", async () => {
  const h = await login();
  await h.withdraw();
  const rejectOld = async () => {
    expect(await h.auth.inspect(h.old)).toEqual(expired);
    expect(await h.auth.rotate(h.old)).toEqual(expired);
    expect(await h.auth.originalSeat(h.old)).toEqual(expired);
    expect((await h.auth.session(h.old)).ok).toBe(false);
  };
  await rejectOld();
  expect(h.transport).not.toHaveBeenCalled();
  const issue = vi.spyOn(h.store, "issue");
  const finish = await h.begin();
  const result = await finish();
  expect(h.transport.mock.calls.map(([url]) => url.split("/").slice(-2).join("/"))).toEqual([
    "oauth2/token",
    "users/@me",
    "111/member",
    "222/member",
  ]);
  expect(issue).toHaveBeenCalledTimes(1);
  expect(result.decision).toMatchObject({
    ok: true,
    identity: { discordId: userId, guildId: "222" },
  });
  if (result.cookie?.kind !== "set") throw Error("未签出新会话");
  expect(h.accounts.size).toBe(1);
  expect(h.sessions.size).toBe(1);
  expect(await finish()).toEqual(unauthorized);
  await rejectOld();
  expect(h.transport).toHaveBeenCalledTimes(4);
  const next = h.page.input(result.cookie.value);
  expect((await h.auth.session(next)).ok).toBe(true);
  await h.auth.logout(h.old);
  expect(await h.auth.inspect(next)).toEqual(expired);
});

it("同毫秒先发起后撤权，旧授权和客户端自报序号均无效，后发授权通过", async () => {
  const h = await login();
  const { callback } = await h.page.start();
  await h.withdraw();
  h.clock.ms--;
  const forged = { ...callback, ...h.old, authorizationOrder: "999999999999" };
  expect(await h.auth.finish(forged)).toEqual(expired);
  expect(await h.auth.finish(forged)).toEqual(unauthorized);
  expect((await (await h.begin())()).decision.ok).toBe(true);
});
it("上游撤权后仅接受同户、同版本及仍有准入角色的新授权", async () => {
  const h = await login();
  await h.withdraw();
  h.upstream.user.id = "43";
  expect(await (await h.begin())()).toEqual(expired);
  expect(h.accounts.size).toBe(1);
  h.upstream.user.id = userId;
  h.upstream.members.set("222", []);
  expect((await (await h.begin())()).decision).toEqual({ ok: false, code: "ROLE_REQUIRED" });
  h.upstream.members.set("222", ["22"]);
  h.status.banned = true;
  expect((await (await h.begin())()).decision).toEqual({ ok: false, code: "BANNED" });
  h.status.banned = false;
  expect(await (await h.begin())()).toEqual(expired);
  expect(h.sessions.size).toBe(0);
});
it("撤权后两次独立授权竞争同一前序，只有一位胜者，迟到拒绝不清 Cookie", async () => {
  const h = await login();
  await h.withdraw();
  const first = await h.begin(),
    second = await h.begin();
  const replies = await Promise.all([first(), second()]);
  const win = replies.find((r) => r.decision.ok);
  expect(replies.filter((r) => !r.decision.ok)).toEqual([expired]);
  if (win?.cookie?.kind !== "set") throw Error("没有唯一胜者");
  expect(h.sessions.size).toBe(1);
  expect(await h.auth.inspect(h.old)).toEqual(expired);
  expect((await h.page.session(win.cookie.value)).ok).toBe(true);
});
it.each(["注销", "封禁", "版本变化", "到期"])(
  "上游撤权后签发锁前%s，不省略前序重试",
  async (event) => {
    const h = await login();
    await h.withdraw();
    const issue = h.store.issue;
    const spy = vi.spyOn(h.store, "issue").mockImplementationOnce(async (input) => {
      if (event === "注销") await h.auth.logout(h.old);
      if (event === "封禁") h.status.banned = true;
      if (event === "版本变化") h.status.authVersion++;
      if (event === "到期") h.clock.ms += 30 * 60_000;
      return issue(input);
    });
    const finish = await h.begin();
    const r = await finish();
    expect(r.decision.ok).toBe(false);
    expect(r.cookie).toBeUndefined();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(h.sessions.size).toBe(0);
  },
);
it.each(["同凭据轮换", "新凭据重登"])("原席迟到的 401 按凭据边界失效：%s", async (event) => {
  const h = await login();
  let next = "";
  h.transport.mockImplementationOnce(async () => {
    if (event === "新凭据重登") h.upstream.grant.access_token = random();
    const rotated = event === "同凭据轮换" ? await h.auth.rotate(h.old) : await (await h.begin())();
    if (rotated.cookie?.kind === "set") next = rotated.cookie.value;
    return new Response(null, { status: 401 });
  });
  expect(await h.auth.originalSeat(h.old)).toEqual(expired);
  expect(next.length).toBeGreaterThan(0);
  if (event === "新凭据重登") expect((await h.page.session(next)).ok).toBe(true);
  else expect(await h.auth.inspect(h.page.input(next))).toEqual(expired);
  expect(await h.auth.inspect(h.old)).toEqual(expired);
});
it("升级前已删记录没有同户依据，签名截止前不补签，截止后另启新事务", async () => {
  const h = await login();
  h.sessions.clear();
  const issue = vi.spyOn(h.store, "issue");
  expect(await (await h.begin())()).toEqual(expired);
  expect(issue).toHaveBeenCalledTimes(1);
  expect(h.sessions.size).toBe(0);
  h.clock.ms += 30 * 60_000;
  expect((await (await h.begin())()).decision.ok).toBe(true);
  expect(h.accounts.size).toBe(1);
  expect(await h.auth.inspect(h.old)).toEqual(expired);
});
it("上游资料身份不一致，失效旧会话但不作为上游 401 换新依据", async () => {
  const h = await login();
  h.transport.mockResolvedValueOnce(Response.json({ id: "43", username: "异户" }));
  expect(await h.auth.inspect(h.old)).toEqual(expired);
  expect(await (await h.begin())()).toEqual(expired);
  expect(h.sessions.size).toBe(0);
});

it("撤权后缺失序号时保留前序且拒绝，不采信外部传值", async () => {
  const h = await login();
  await h.withdraw();
  const issue = vi.spyOn(h.store, "issue");
  const { callback } = await h.page.start();
  for (const tx of h.pending.values()) delete tx.authorizationOrder;
  const input = { ...callback, ...h.old, authorizationOrder: "99999999999999999" };
  expect(await h.auth.finish(input)).toEqual(expired);
  expect(issue).toHaveBeenCalledTimes(1);
  const call = issue.mock.calls[0]?.[0];
  expect(typeof call?.previousHash).toBe("string");
  expect(call && "authorizationOrder" in call).toBe(false);
  expect(h.sessions.size).toBe(0);
});
it("成员查询 401 也按当前摘要失效，完整重登保留存储端大整数序号", async () => {
  const h = await login();
  h.transport
    .mockResolvedValueOnce(Response.json(h.upstream.user))
    .mockResolvedValueOnce(new Response(null, { status: 401 }));
  expect(await h.auth.inspect(h.old)).toEqual(expired);
  expect(await h.auth.originalSeat(h.old)).toEqual(expired);
  const issue = vi.spyOn(h.store, "issue");
  const finish = await h.begin();
  const order = "9007199254740993";
  for (const tx of h.pending.values()) tx.authorizationOrder = order;
  expect((await finish()).decision.ok).toBe(true);
  const input = issue.mock.calls[0]?.[0];
  expect(input && "authorizationOrder" in input && input.authorizationOrder).toBe(order);
});
it("上游撤权写入结果未知时拒绝本次请求，不重试、不追撤或清理后继", async () => {
  const h = await login();
  const invalidate = h.store.revokeUpstream;
  if (!invalidate) throw Error("测试缺少撤权能力");
  const logout = vi.spyOn(h.store, "revoke");
  const rotate = vi.spyOn(h.store, "rotate");
  const mark = vi.spyOn(h.store, "revokeUpstream").mockImplementationOnce(async (key) => {
    await invalidate(key);
    throw Error("模拟响应丢失");
  });
  h.transport.mockResolvedValueOnce(new Response(null, { status: 401 }));
  expect(await h.auth.inspect(h.old)).toEqual({
    decision: { ok: false, code: "AUTH_UNAVAILABLE" },
  });
  expect(await h.auth.inspect(h.old)).toEqual(expired);
  expect(mark).toHaveBeenCalledTimes(1);
  expect(logout).not.toHaveBeenCalled();
  expect(rotate).not.toHaveBeenCalled();
});

it("资料在途时封禁与上游 401 重叠，解封后不能按普通版本落后替换撤权记录", async () => {
  const h = await login();
  h.transport.mockImplementationOnce(async () => {
    h.status.banned = true;
    return new Response(null, { status: 401 });
  });
  expect(await h.auth.inspect(h.old)).toEqual(expired);
  h.status.banned = false;
  expect(await (await h.begin())()).toEqual(expired);
  expect(h.sessions.size).toBe(0);
});

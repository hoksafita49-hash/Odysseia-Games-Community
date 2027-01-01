import { expect, it } from "vitest";
import { createWebOAuth, type WebConfig } from "../src/index.js";
import { config, harness, userId } from "./fixture.js";

const origin = "https://beta.example.invalid";
function beta(): WebConfig {
  return {
    clientId: config.clientId,
    policyVersion: 1,
    rules: config.rules,
    appOrigin: origin,
    redirectUri: `${origin}/api/v1/auth/discord/callback`,
  };
}

it("远程内测只接受身份组策略，拒绝空规则、开发者例外和过时的个人名单", () => {
  for (const override of [
    { rules: [] },
    { rules: [{ guildId: "111", roleIds: [] }] },
    { developerId: "90" },
    { privateBetaDiscordIds: [userId] },
  ])
    expect(() => harness({ ...beta(), ...override })).toThrow("认证配置无效");
});

it("同一成员在两个浏览器独立授权，其他符合身份组的成员无须登记，封禁立即生效", async () => {
  const h = harness(beta());
  const desktop = h.browser(),
    mobile = h.browser(),
    friend = h.browser();
  for (const page of [desktop, mobile]) {
    expect((await (await page.start()).finish()).ok).toBe(true);
  }
  expect(desktop.cookie()).not.toBe(mobile.cookie());
  h.upstream.user.id = "18446744073709551614";
  expect((await (await friend.start()).finish()).ok).toBe(true);
  expect(h.accounts.size).toBe(2);
  expect(h.sessions.size).toBe(3);
  h.transport.mockClear();
  for (const page of [desktop, mobile, friend]) expect((await page.session()).ok).toBe(true);
  h.status.banned = true;
  for (const page of [desktop, mobile]) {
    expect(await page.session()).toEqual({ ok: false, code: "SESSION_EXPIRED" });
  }
  expect(h.transport).not.toHaveBeenCalled();
  h.upstream.user.id = userId;
  expect(await (await h.browser().start()).finish()).toEqual({ ok: false, code: "BANNED" });
});

it.each([userId, "90"])("成员 %s 须同服命中指定组，撤组后只可证明原席身份", async (id) => {
  const h = harness({ ...beta(), qualificationMaxSeconds: 0 });
  h.upstream.user.id = id;
  const page = h.browser();
  h.upstream.members.set("111", ["22"]).set("222", ["11"]);
  expect(await (await page.start()).finish()).toEqual({ ok: false, code: "ROLE_REQUIRED" });
  expect(h.sessions.size).toBe(0);
  expect(h.accounts.size).toBe(0);
  h.upstream.members.set("222", ["22"]);
  expect(await (await page.start()).finish()).toMatchObject({
    ok: true,
    identity: { discordId: id, guildId: "222", roleIds: ["22"] },
  });
  expect(await h.auth.originalSeat(page.input())).toMatchObject({
    decision: { ok: true, identity: { guildId: null, roleIds: [] } },
  });
  h.upstream.members.set("222", []);
  expect(await page.session()).toEqual({ ok: false, code: "ROLE_REQUIRED" });
  expect(await h.auth.originalSeat(page.input())).toMatchObject({
    decision: { ok: true, identity: { discordId: id, guildId: null, roleIds: [] } },
  });
  expect((await h.auth.rotate(page.input())).decision).toEqual({
    ok: false,
    code: "ROLE_REQUIRED",
  });
});

it("服务器或身份组范围改变时拒绝原会话和在途授权，不能沿用旧资格", async () => {
  const h = harness(beta());
  const first = h.browser();
  expect((await (await first.start()).finish()).ok).toBe(true);
  const { callback } = await h.browser().start();
  const next = createWebOAuth({
    kind: "fixture",
    config: { ...beta(), rules: [{ guildId: "222", roleIds: ["22"] }] },
    key: h.key,
    store: h.store,
    transport: h.transport,
    now: () => h.clock.ms,
  });
  h.transport.mockClear();
  expect(await next.session(first.input())).toEqual({ ok: false, code: "SESSION_EXPIRED" });
  expect(await next.finish({ ...callback, cookie: undefined, requestId: "test" })).toEqual({
    decision: { ok: false, code: "UNAUTHORIZED" },
  });
  expect(h.transport).not.toHaveBeenCalled();
});

it("内测身份组服务不可用时不签新会话，原席仍需独立核实本人", async () => {
  const h = harness({ ...beta(), qualificationMaxSeconds: 0 });
  const page = h.browser();
  expect((await (await page.start()).finish()).ok).toBe(true);
  h.upstream.members.set("111", 503);
  expect(await h.auth.rotate(page.input())).toMatchObject({
    decision: { ok: false, code: "AUTH_UNAVAILABLE" },
  });
  expect((await page.session()).ok).toBe(false);
  expect(await h.auth.originalSeat(page.input())).toMatchObject({
    decision: { ok: true, identity: { guildId: null, roleIds: [] } },
  });
  h.transport.mockResolvedValueOnce(new Response(null, { status: 503 }));
  expect(await h.auth.originalSeat(page.input())).toMatchObject({
    decision: { ok: false, code: "AUTH_UNAVAILABLE" },
  });
  h.upstream.members.set("111", ["11"]);
  expect((await page.session()).ok).toBe(true);
});

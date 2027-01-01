import { expect, it, vi } from "vitest";
import { createWebOAuth, type WebConfig } from "../src/index.js";
import { harness, random } from "./fixture.js";

function remote(name: string): WebConfig {
  const appOrigin = `https://${name}.example.invalid`;
  return {
    appOrigin,
    redirectUri: `${appOrigin}/api/v1/auth/discord/callback`,
    clientId: "101",
    rules: [{ guildId: "111", roleIds: ["12"] }],
    policyVersion: 1,
  };
}

// 故意复用替身和合成密钥，单独核对源绑定。部署仍须分库、分密钥。
function pair(other = remote("production")) {
  const trial = harness(remote("trial"));
  const production = createWebOAuth({
    kind: "fixture",
    config: other,
    store: trial.store,
    transport: trial.transport,
    key: trial.key,
    now: () => trial.clock.ms,
  });
  return { trial, production };
}

it("同一应用不同源的错误回调不换码、不消费原邀请授权", async () => {
  const { trial, production } = pair();
  const page = trial.browser();
  const login = await page.start(random());
  expect(login.url.searchParams.get("redirect_uri")).toBe(remote("trial").redirectUri);
  const reply = await production.finish({
    ...login.callback,
    cookie: undefined,
    requestId: "other",
  });
  expect(reply.decision).toEqual({ ok: false, code: "UNAUTHORIZED" });
  expect(trial.transport).not.toHaveBeenCalled();
  expect(trial.pending.size).toBe(1);
  expect(await login.finish()).toMatchObject({ ok: true, target: "invite" });
  expect(await login.finish()).toMatchObject({ ok: false });
});

it.each([
  ["同应用异源", remote("production")],
  ["同源异服", { ...remote("trial"), rules: [{ guildId: "222", roleIds: ["12"] }] }],
  ["同源异应用", { ...remote("trial"), clientId: "102" }],
] as const)(
  "%s 会话不读账户、不续签、不复核、不认原席或邀请，注销不追到另一环境",
  async (_, other) => {
    const { trial, production } = pair(other);
    const page = trial.browser();
    expect((await (await page.start(random())).finish()).ok).toBe(true);
    const read = vi.spyOn(trial.store, "read");
    const revoke = vi.spyOn(trial.store, "revoke");
    const authorize = vi.fn(async () => true);
    trial.transport.mockClear();
    const input = page.input();
    expect(production.qualified?.(page.cookie())).toBe(false);
    await production.refreshOnline?.(page.cookie());
    for (const check of [production.inspect, production.originalSeat, production.rotate]) {
      expect((await check(input)).decision).toEqual({ ok: false, code: "SESSION_EXPIRED" });
    }
    expect((await production.invite(input, authorize)).ok).toBe(false);
    await production.logout(input);
    expect(read).not.toHaveBeenCalled();
    expect(revoke).not.toHaveBeenCalled();
    expect(authorize).not.toHaveBeenCalled();
    expect(trial.transport).not.toHaveBeenCalled();
    expect((await page.session()).ok).toBe(true);
    await trial.auth.logout(input);
    expect((await page.session()).ok).toBe(false);
  },
);

it("同一合成用户两服分别准入，后台撤组与换签注销只影响本服", async () => {
  const trial = harness(remote("trial"));
  const production = harness({
    ...remote("production"),
    qualificationRefreshSeconds: 1,
    rules: [{ guildId: "222", roleIds: ["12"] }],
  });
  const a = trial.browser(),
    b = production.browser();
  expect(await (await a.start()).finish()).toMatchObject({
    ok: true,
    identity: { guildId: "111" },
  });
  // 另一服已有相同角色号，不能用来满足本服准入。
  expect(await (await b.start()).finish()).toMatchObject({ ok: false, code: "ROLE_REQUIRED" });
  expect(production.accounts.size).toBe(0);
  production.upstream.members.set("222", ["12"]);
  expect(await (await b.start()).finish()).toMatchObject({
    ok: true,
    identity: { guildId: "222" },
  });
  expect(trial.accounts.size).toBe(1);
  expect(production.accounts.size).toBe(1);
  trial.transport.mockClear();
  production.upstream.members.set("222", []);
  production.clock.ms += 1000;
  await production.auth.refreshOnline?.(b.cookie());
  expect(production.auth.qualified?.(b.cookie())).toBe(false);
  expect(trial.auth.qualified?.(a.cookie())).toBe(true);
  expect((await a.session()).ok).toBe(true);
  expect(trial.transport).not.toHaveBeenCalled();
  const rotated = await trial.auth.rotate(a.input());
  if (rotated.cookie?.kind !== "set") throw Error("同源换签失败");
  await trial.auth.logout(a.input());
  expect((await a.session(rotated.cookie.value)).ok).toBe(false);
  expect(production.sessions.size).toBe(1);
});

it("新授权不得将另一环境的 Cookie 作为前序会话替换", async () => {
  const { trial, production } = pair();
  const page = trial.browser();
  expect((await (await page.start()).finish()).ok).toBe(true);
  trial.transport.mockClear();
  const preSession = random();
  const { authorizationUrl } = await production.begin({
    request: { version: 1, destination: "home" },
    preSession,
  });
  const params = new URL(authorizationUrl).searchParams;
  expect(params.get("redirect_uri")).toBe(remote("production").redirectUri);
  const result = await production.finish({
    ...page.input(),
    preSession,
    state: params.get("state") ?? "",
    result: { code: random() },
  });
  expect(result.decision.ok).toBe(false);
  expect(result.cookie).toBeUndefined();
  expect(trial.transport).not.toHaveBeenCalled();
  expect((await page.session()).ok).toBe(true);
});

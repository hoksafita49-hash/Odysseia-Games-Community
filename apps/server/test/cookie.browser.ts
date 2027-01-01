import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { webPaths } from "@odysseia/core";
import type { SessionReply, WebAuthBridge } from "@odysseia/core/server";
import { buildServer, readConfig } from "@odysseia/server";
import { chromium } from "@playwright/test";

function barrier() {
  let signal = () => {};
  const ready = new Promise<void>((resolve) => {
    signal = resolve;
  });
  return { ready, signal: () => signal() };
}

// 只模拟服务端在竞争时给出的两种决定。由真实浏览器处理 Set-Cookie，不能把胜者值手工写回。
for (const successFirst of [true, false]) {
  test(`Chromium 共享 Cookie：${successFirst ? "续期" : "旧读取"}先到`, {
    timeout: 30000,
  }, async (t) => {
    const old = randomBytes(32).toString("base64url");
    const next = randomBytes(32).toString("base64url");
    const expired: SessionReply = {
      decision: { ok: false, code: "SESSION_EXPIRED" },
      cookie: { kind: "clear" },
    };
    const renewed: SessionReply = {
      decision: {
        ok: true,
        target: "home",
        identity: {
          discordId: "123",
          displayName: "测试",
          avatarUrl: null,
          guildId: null,
          roleIds: [],
          policyVersion: 1,
        },
      },
      cookie: { kind: "set", value: next, expiresAt: Date.now() + 60000 },
    };
    const first = barrier(),
      release = barrier();
    let requests = 0;
    const unused = async (): Promise<never> => {
      throw Error("未预期的鉴权请求");
    };
    const bridge: WebAuthBridge = {
      kind: "fixture",
      begin: unused,
      complete: unused,
      finish: unused,
      session: unused,
      logout: unused,
      async inspect({ cookie }) {
        if (cookie === next) return { decision: renewed.decision };
        if (cookie !== old || ++requests > 2) return expired;
        if (requests === 1) {
          first.signal();
          await release.ready;
          return successFirst ? expired : renewed;
        }
        return successFirst ? renewed : expired;
      },
    };
    const config = readConfig({
      NODE_ENV: "test",
      LOCAL_PG_PASSWORD: randomBytes(24).toString("hex"),
      LOCAL_REDIS_PASSWORD: randomBytes(24).toString("hex"),
    });
    const app = buildServer(config, { async check() {}, async close() {} }, bridge);
    t.after(async () => {
      release.signal();
      await app.close();
    });
    const origin = await app.listen({ host: config.host, port: 0 });
    const browser = await chromium.launch({
      channel: process.env.WEB_BROWSER === "chrome" ? "chrome" : "chromium",
    });
    t.after(() => browser.close());
    t.diagnostic(browser.version());
    const context = await browser.newContext();
    await context.addCookies([
      { url: origin, name: "od_session", value: old, httpOnly: true, sameSite: "Lax" },
    ]);
    const tabs = await Promise.all([context.newPage(), context.newPage()] as const);
    await Promise.all(tabs.map((page) => page.goto(`${origin}/health`)));
    // 不让浏览器缓存把两个相同 URL 的读取串行化。服务端不使用查询参数判定身份。
    const read = (tab: 0 | 1) =>
      tabs[tab].evaluate(
        async (path) => (await fetch(path, { cache: "no-store" })).status,
        `${webPaths.session}?tab=${tab}`,
      );
    const delayed = read(0);
    await first.ready;
    const early = await read(1);
    release.signal();
    assert.deepEqual([early, await delayed], successFirst ? [200, 401] : [401, 200]);
    assert.equal(requests, 2);
    const cookies = (await context.cookies(origin)).filter((c) => c.name === "od_session");
    assert.equal(cookies.length, 1);
    assert.ok(cookies[0]?.httpOnly && cookies[0].value === next, "后继 Cookie 丢失");
    assert.equal(await read(0), 200);
  });
}

test("同源浏览器可读取限流退避秒数，其他响应无残留头", { timeout: 30000 }, async (t) => {
  const config = readConfig({
    NODE_ENV: "test",
    LOCAL_PG_PASSWORD: randomBytes(24).toString("hex"),
    LOCAL_REDIS_PASSWORD: randomBytes(24).toString("hex"),
  });
  let blocked = true;
  const app = buildServer(
    config,
    { async check() {}, async close() {} },
    {
      kind: "fixture",
      async session() {
        return blocked
          ? { ok: false, code: "RATE_LIMITED", retryAfterSeconds: 2.25 }
          : { ok: false, code: "UNAUTHORIZED" };
      },
    },
  );
  t.after(() => app.close());
  const origin = await app.listen({ host: config.host, port: 0 });
  const browser = await chromium.launch({
    channel: process.env.WEB_BROWSER === "chrome" ? "chrome" : "chromium",
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(`${origin}/health`);
  const read = () =>
    page.evaluate(async (url) => {
      const response = await fetch(url, { cache: "no-store", credentials: "same-origin" });
      return [response.status, response.headers.get("Retry-After")];
    }, webPaths.session);
  assert.deepEqual(await read(), [429, "3"]);
  blocked = false;
  assert.deepEqual(await read(), [401, null]);
});

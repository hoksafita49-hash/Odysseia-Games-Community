import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { Writable } from "node:stream";
import { createWebOAuth } from "@odysseia/auth";
import { webPaths as path } from "@odysseia/core";
import { migrate, openPool } from "@odysseia/database";
import { buildServer, connectServices, readConfig } from "@odysseia/server";
import { viewports } from "../phase1/fixtures.ts";
import { authorized, callbackParams } from "../phase1/issuer.mjs";
import { api, loopback, site } from "../phase1/loopback.mjs";
import { checkout, fresh, roomTables } from "./migrations.mjs";
import { roomUpgrade } from "./socket-proxy.mjs";

assert.match(process.env.Y03_PROJECT ?? "", /^ody-y03-qa11-[a-f0-9]{16}$/);
const config = readConfig(process.env);
const pg = Number(process.env.Y03_PG),
  cache = Number(process.env.Y03_CACHE);
assert.ok(
  Number.isInteger(pg) &&
    pg >= 31000 &&
    pg < 39000 &&
    Number.isInteger(cache) &&
    cache >= 39000 &&
    cache < 47000,
);
config.database.port = pg;
config.redis.port = cache;
assert.ok(
  config.mode === "test" &&
    config.oauth.mode === "isolated" &&
    config.database.host === "127.0.0.1" &&
    config.database.database === "odysseia_test" &&
    config.redis.host === "127.0.0.1",
);
const random = () => randomBytes(32).toString("base64url");
const authorize = "https://discord.com/oauth2/authorize";
const identities = Array.from("甲乙丙丁", (name, i) => ({
  id: String(8200000000000100 + i),
  username: `测试玩家${name}`,
}));
const lostRole = new Set(),
  revoked = new Set();
const attempts = new Map(),
  access = new Map();
const db = openPool(config.database);
const services = connectServices(config);
const bridge = createWebOAuth({
  kind: "fixture",
  key: randomBytes(32),
  store: services.auth,
  now: Date.now,
  config: {
    loopback: true,
    clientId: config.oauth.clientId,
    redirectUri: api + path.callback,
    appOrigin: site,
    policyVersion: 1,
    rules: [
      { guildId: "101", roleIds: ["201"] },
      { guildId: "102", roleIds: ["202"] },
    ],
  },
  async transport(url, options) {
    const base = "https://discord.com/api";
    if (url === `${base}/oauth2/token`) {
      const form = new URLSearchParams(options.body),
        code = form.get("code");
      const pending = attempts.get(code);
      assert.ok(
        pending &&
          pending.proof ===
            createHash("sha256").update(form.get("code_verifier")).digest("base64url"),
      );
      attempts.delete(code);
      const token = random();
      access.set(`Bearer ${token}`, pending.identity);
      return Response.json({
        access_token: token,
        scope: "identify guilds.members.read",
        expires_in: 7200,
        token_type: "Bearer",
      });
    }
    const identity = access.get(options.headers.Authorization);
    assert.ok(identity);
    if (revoked.has(identity.id)) return new Response(null, { status: 401 });
    if (url === `${base}/v10/users/@me`) return Response.json(identity);
    if (url === `${base}/v10/users/@me/guilds/101/member`) return Response.json({ roles: [] });
    if (url === `${base}/v10/users/@me/guilds/102/member`)
      return Response.json({ roles: lostRole.has(identity.id) ? [] : ["202"] });
    throw Error("未知上游");
  },
});
const app = buildServer(
  config,
  services,
  bridge,
  new Writable({
    write(_chunk, _enc, done) {
      done();
    },
  }),
);
let front, browser;
async function player(identity, index) {
  const [width, height] = viewports[[0, 1, 2, 4][index]];
  const touch = width < 1000;
  const ctx = await browser.newContext({
    viewport: { width, height },
    hasTouch: touch,
    isMobile: touch,
    serviceWorkers: "block",
  });
  ctx.setDefaultTimeout(8000);
  const page = await ctx.newPage(),
    errors = [];
  page.on("pageerror", () => errors.push("页面异常"));
  let redirects = 0;
  await ctx.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if ([site, api].includes(url.origin)) return route.continue();
    if (url.origin + url.pathname !== authorize) return route.abort();
    redirects++;
    return route.fulfill({ contentType: "text/html", body: "<title>合成上游</title>" });
  });
  const session = () => ctx.request.get(front.target + path.session, { maxRedirects: 0 });
  const self = async () => {
    const res = await session();
    assert.equal(res.status(), 200);
    assert.ok((await res.json()).user.displayName === identity.username);
  };
  function issue(url) {
    assert.equal(url.origin + url.pathname, authorize);
    const p = url.searchParams;
    assert.equal(p.get("code_challenge_method"), "S256");
    assert.equal(p.get("redirect_uri"), api + path.callback);
    const grant = authorized(p.get("state"), random());
    attempts.set(grant.code, { identity, proof: p.get("code_challenge") });
    return callbackParams(grant);
  }
  async function login() {
    await page.goto(site);
    const button = page.getByRole("button", { name: "使用 Discord 登录", exact: true });
    if (touch) await button.tap();
    else await button.press("Enter");
    await page.waitForURL(`${authorize}**`);
    const params = issue(new URL(page.url()));
    const response = await page.goto(`${api + path.callback}?${params}`);
    assert.equal((await response.request().redirectedFrom().response()).status(), 303);
    assert.ok(page.url() === `${site}/`);
    await page.getByText(identity.username, { exact: true }).first().waitFor();
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1 && !document.cookie,
      ),
    );
    await self();
    assert.equal(redirects, 1);
    assert.deepEqual(errors, []);
    console.log("Y03 玩家", index + 1, `${width}×${height}`, "本人 200");
  }
  const post = (url, data, headers = {}) =>
    ctx.request.post(front.target + url, {
      headers: { origin: site, ...headers },
      data,
      maxRedirects: 0,
    });
  async function request(url, data, ref) {
    const pre = await post(path.bootstrap);
    assert.equal(pre.status(), 200);
    return post(url, data, {
      "x-csrf-token": (await pre.json()).csrfToken,
      ...(ref ? { "x-invitation-ref": ref } : {}),
    });
  }
  async function authorizeHome() {
    const begin = await request(path.begin, { version: 1, destination: "home" });
    assert.equal(begin.status(), 200);
    const url = new URL((await begin.json()).authorizationUrl);
    const params = issue(url);
    const reply = await ctx.request.get(`${front.target + path.callback}?${params}`, {
      maxRedirects: 0,
    });
    assert.equal(reply.status(), 303);
    assert.equal(reply.headers().location, `${site}/`);
    await self();
  }
  async function locate(locator) {
    const res = await request(path.locate, { version: 1, locator });
    assert.equal(res.status(), 200);
    const ref = (await res.json()).invitationRef;
    assert.ok(ref && ref !== locator);
    return ref;
  }
  return {
    page,
    touch,
    uid: identity.id,
    role: (allowed) => (allowed ? lostRole.delete(identity.id) : lostRole.add(identity.id)),
    revoke: () => revoked.add(identity.id),
    ctx,
    login,
    self,
    session,
    errors,
    authorizeHome,
    locate,
    post,
    restore: (ref) => request(path.restore, { version: 1 }, ref),
  };
}
try {
  const room = process.argv[2] !== "--login";
  const expected = checkout();
  await fresh(db, migrate, expected);
  if (room) {
    await db.query("SELECT upstream_revoked_order FROM web_session LIMIT 0");
    await db.query("SELECT authorization_order FROM oauth_transaction LIMIT 0");
    for (const name of roomTables) await db.query(`SELECT 1 FROM ${name} LIMIT 0`);
    console.log(`Y03 迁移 001-${expected.version} 重跑 0 结构通过`);
  }
  await services.check();
  assert.equal((await db.query("SELECT id FROM account")).rowCount, 0);
  if (process.argv[2] === "--preclose") {
    const { preclose } = await import("./preclose.mjs");
    await preclose(config, db);
  } else {
    front = await loopback(app, undefined, roomUpgrade);
    browser = await front.launch();
    console.log("Y03 浏览器", browser.version());
    const players = await Promise.all(identities.map(player));

    if (room) {
      const { bluffEngine } = await import("@odysseia/bluff-deck");
      assert.equal(typeof bluffEngine?.init, "function");
      console.log("Y03 真实引擎入口已加载");
      if (process.argv[2] === "--room") {
        const { runRoom } = await import("./room.mjs");
        await runRoom(players, front.target, db);
      } else {
        const { runWeb } = await import("./web.mjs");
        await runWeb(players, db);
      }
    } else await Promise.all(players.map((p) => p.login()));
    assert.equal(attempts.size, 0);
    assert.equal(access.size, 4);
    const records = await db.query("SELECT account_id FROM web_session");
    if (process.argv[2] === "--review") {
      assert.equal((await db.query("SELECT id FROM account")).rowCount, 4);
      console.log("Y03 专项完成");
    } else {
      assert.equal(records.rowCount, 4);
      assert.equal(new Set(records.rows.map((r) => r.account_id)).size, 4);
      assert.equal((await db.query("SELECT id FROM account")).rowCount, 4);
      const cookies = await Promise.all(players.map((p) => p.ctx.cookies(site)));
      for (const name of ["od_session", "od_pre"]) {
        const values = cookies.map(
          (list) => list.find((c) => c.name === name && c.httpOnly)?.value,
        );
        assert.ok(values.every(Boolean) && new Set(values).size === 4);
      }
      if (room)
        console.log(process.argv[2] === "--network" ? "Y03 网络专项完成" : "Y03 房间验证通过");
      else {
        await players[2].page.setViewportSize({ width: 844, height: 390 });
        await Promise.all(
          players.map(async (p) => {
            await p.page.reload();
            await p.self();
          }),
        );
        await players[0].page.getByRole("button", { name: "退出登录", exact: true }).click();
        await players[0].page.getByRole("heading", { name: "欢迎入席" }).waitFor();
        assert.equal((await players[0].session()).status(), 401);
        await Promise.all(players.slice(1).map((p) => p.self()));
        assert.equal((await db.query("SELECT account_id FROM web_session")).rowCount, 3);
        for (const p of players) assert.deepEqual(p.errors, []);
        console.log("Y03 四个上下文独立 会话 4 退出后 3");
        console.log("Y03 四人登录通过");
      }
    }
  }
} finally {
  await browser?.close();
  await front?.close();
  await app.close();
  await db.end();
}

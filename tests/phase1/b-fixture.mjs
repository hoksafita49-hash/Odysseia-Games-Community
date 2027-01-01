import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { Writable } from "node:stream";
import { createWebOAuth } from "@odysseia/auth";
import { webPaths as path } from "@odysseia/core";
import { openPool } from "@odysseia/database";
import { buildServer, connectServices, readConfig } from "@odysseia/server";
import { authorized, callbackParams, cancelled } from "./issuer.mjs";
import { api, loopback, site } from "./loopback.mjs";

export const random = () => randomBytes(32).toString("base64url");
const digest = (value) => createHash("sha256").update(value).digest("hex");
export const authorize = "https://discord.com/oauth2/authorize";

export async function fixture({ offset = 0 } = {}) {
  assert.match(process.env.QA_PROJECT ?? "", /^odysseia-qa11-[a-f0-9]{16}$/);
  const config = readConfig(process.env);
  assert.ok(
    config.mode === "test" &&
      config.oauth.mode === "isolated" &&
      config.database.database === "odysseia_test" &&
      config.database.host === "127.0.0.1" &&
      config.database.port === 55511 &&
      config.redis.host === "127.0.0.1" &&
      config.redis.port === 56511,
  );
  const db = openPool(config.database);
  const services = connectServices(config);
  // 用服务端已有客户端让指定测试键在 Redis 内真实到期。
  const { createClient } = createRequire(import.meta.resolve("@odysseia/server"))("@redis/client");
  const cache = createClient({
    socket: { host: config.redis.host, port: config.redis.port, reconnectStrategy: false },
    password: config.redis.password,
  });
  cache.on("error", () => {});
  let now = Date.now(),
    serial = offset;
  const byToken = new Map(),
    challenges = new Map(),
    saved = new Map();
  const state = {
    calls: [],
    wire: 0,
    deliveries: [],
    reads: 0,
    attempts: 0,
    hits: 0,
    exchanges: 0,
    fault: null,
    respond: null,
    revoked: false,
  };
  const original = services.invitations;
  services.invitations = {
    ...original,
    async save(key, value) {
      await original.save(key, value);
      saved.set(value, key);
    },
    async consume(key) {
      state.attempts++;
      if (state.fault === "before") {
        // 使用同一公开装配创建断链样本，握手即断开，真实 GETDEL 不可能发出。
        const offline = createServer((socket) => socket.destroy()).listen(0, "127.0.0.1");
        await once(offline, "listening");
        const broken = connectServices({
          ...config,
          redis: { ...config.redis, port: offline.address().port },
        });
        try {
          return await broken.invitations.consume(key);
        } finally {
          offline.close();
          await broken.close();
        }
      }
      const value = await original.consume(key);
      if (value !== null) {
        assert.ok(saved.get(value) === key);
        state.hits++;
      }
      if (state.fault === "after") throw Error("消费结果未知");
      return value;
    },
  };
  function challenge(raw, id, cancel = false) {
    const url = new URL(raw);
    assert.equal(url.origin + url.pathname, authorize);
    const p = url.searchParams;
    assert.equal(p.get("redirect_uri"), api + path.callback);
    const attempt = authorized(p.get("state"), random());
    if (cancel) return callbackParams(cancelled(attempt));
    challenges.set(attempt.code, { id, proof: p.get("code_challenge") });
    return callbackParams(attempt);
  }
  async function transport(url, options) {
    const base = "https://discord.com/api";
    if (url === `${base}/oauth2/token`) {
      const form = new URLSearchParams(options.body);
      const record = challenges.get(form.get("code"));
      assert.ok(
        record &&
          record.proof ===
            createHash("sha256").update(form.get("code_verifier")).digest("base64url"),
      );
      challenges.delete(form.get("code"));
      const token = random();
      byToken.set(`Bearer ${token}`, record.id);
      state.exchanges++;
      return Response.json({
        access_token: token,
        scope: "identify guilds.members.read",
        expires_in: 7200,
        token_type: "Bearer",
      });
    }
    const id = byToken.get(options.headers.Authorization);
    const endpoints = ["", "/guilds/101/member", "/guilds/102/member"];
    const index = endpoints.findIndex((suffix) => url === `${base}/v10/users/@me${suffix}`);
    assert.ok(id && index !== -1);
    state.calls.push({ id, index });
    const result = await state.respond?.(id, index);
    if (result) return result;
    return index === 0
      ? Response.json({ id, username: "隔离乙服" })
      : Response.json({ roles: index === 2 && !state.revoked ? ["202"] : [] });
  }
  const bridge = createWebOAuth({
    kind: "fixture",
    key: randomBytes(32),
    store: {
      ...services.auth,
      async consumeTransaction(...args) {
        const tx = await services.auth.consumeTransaction(...args);
        state.onConsumed?.(tx);
        return tx;
      },
      async issue(input) {
        const result = await services.auth.issue(input);
        state.onIssue?.(input, result);
        return result;
      },
      read(key) {
        state.reads++;
        if (state.fault === "read") throw Error("消费前读取故障");
        return services.auth.read(key);
      },
    },
    now: () => now,
    transport,
    config: {
      loopback: true,
      clientId: config.oauth.clientId,
      redirectUri: api + path.callback,
      appOrigin: site,
      policyVersion: 1,
      // B4 专门制造上游撤权和并发响应，每次都要访问合成上游。
      qualificationMaxSeconds: 0,
      rules: [
        { guildId: "101", roleIds: ["201"] },
        { guildId: "102", roleIds: ["202"] },
      ],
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
  // 在真实 Redis 命中之后截断本次 HTTP 连接，或让网关仅改状态而保留原错误码。
  app.addHook("onSend", async (req, reply, payload) => {
    if (req.url === path.session) await state.onSession?.(reply.statusCode);
    if (req.url === path.restore && state.hits) {
      if (state.fault === "drop" || state.fault === "once") {
        state.deliveries.push(req.headers["x-qa-attempt"]);
        if (state.fault === "drop" || state.deliveries.length === 1) req.raw.socket.destroy();
      }
      if (state.fault === "partial") {
        reply.hijack();
        reply.raw.writeHead(403, {
          "content-type": "application/json",
          "content-length": String(Buffer.byteLength(payload)),
        });
        reply.raw.write("{", () => reply.raw.destroy());
      }
      if ([429, 503].includes(state.fault)) reply.code(state.fault);
    }
    return payload;
  });
  let front, browser;
  async function close() {
    await browser?.close();
    await front?.close();
    await app.close();
    if (cache.isOpen) cache.destroy();
    await db.end();
  }
  try {
    await services.check();
    await cache.connect();
    front = await loopback(app, (url) => {
      if (url === path.restore) state.wire++;
    });
    browser = await front.launch();
  } catch (error) {
    await close();
    throw error;
  }
  const contexts = [];
  async function client(id = String(8100000000000000 + ++serial)) {
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
      serviceWorkers: "block",
    });
    contexts.push(ctx);
    ctx.setDefaultTimeout(4500);
    let authViews = 0;
    await ctx.route("**/*", (route) => {
      const u = new URL(route.request().url());
      if ([api, site].includes(u.origin)) return route.continue();
      if (u.origin + u.pathname === authorize) {
        authViews++;
        return route.fulfill({ contentType: "text/html", body: "<title>离线授权</title>" });
      }
      return route.abort();
    });
    const post = (url, data, headers = {}) =>
      ctx.request.post(front.target + url, {
        headers: { origin: site, ...headers },
        data,
        maxRedirects: 0,
        timeout: 8000,
      });
    const pre = await post(path.bootstrap);
    assert.equal(pre.status(), 200);
    const csrf = (await pre.json()).csrfToken;
    const headers = (ref, token = csrf) => ({
      "x-csrf-token": token,
      ...(ref ? { "x-invitation-ref": ref } : {}),
    });
    const session = () =>
      ctx.request.get(front.target + path.session, { maxRedirects: 0, timeout: 8000 });
    async function locate() {
      const locator = random();
      const res = await post(path.locate, { version: 1, locator }, headers());
      assert.equal(res.status(), 200);
      const ref = (await res.json()).invitationRef;
      assert.ok(ref && ref !== locator);
      return { ref, locator };
    }
    const begin = (ref) =>
      post(path.begin, { version: 1, destination: ref ? "invite" : "home" }, headers(ref));
    async function login(ref) {
      const start = await begin(ref);
      assert.equal(start.status(), 200);
      const params = challenge((await start.json()).authorizationUrl, id);
      const reply = await ctx.request.get(`${front.target + path.callback}?${params}`, {
        maxRedirects: 0,
      });
      assert.equal(reply.status(), 303);
      assert.equal(reply.headers().location, site + (ref ? "/invite" : "/"));
      assert.equal((await session()).status(), 200);
    }
    return {
      ctx,
      id,
      session,
      login,
      locate,
      begin,
      logout: () => post(path.logout, undefined, headers()),
      async prepare(identity = id) {
        const start = await begin();
        assert.equal(start.status(), 200);
        const params = challenge((await start.json()).authorizationUrl, identity);
        return () =>
          ctx.request.get(`${front.target + path.callback}?${params}`, {
            maxRedirects: 0,
            timeout: 12000,
          });
      },
      views: () => authViews,
      callback: (raw, cancel = false) => `${api + path.callback}?${challenge(raw, id, cancel)}`,
      restore: (ref, token) => post(path.restore, { version: 1 }, headers(ref, token)),
      ban: async () =>
        assert.equal(
          (
            await db.query(
              "UPDATE account SET banned_until=now()+interval '1 hour' WHERE discord_id=$1",
              [id],
            )
          ).rowCount,
          1,
        ),
    };
  }
  function key(locator) {
    const key = saved.get(digest(locator));
    assert.ok(key);
    return key;
  }
  return {
    client,
    db,
    target: front.target,
    bridge,
    store: services.auth,
    state,
    close,
    advance: (ms) => {
      now += ms;
    },
    async reset() {
      for (const ctx of contexts.splice(0)) await ctx.close();
      Object.assign(state, {
        calls: [],
        wire: 0,
        deliveries: [],
        reads: 0,
        attempts: 0,
        hits: 0,
        exchanges: 0,
        fault: null,
        respond: null,
        onSession: null,
        onConsumed: null,
        onIssue: null,
        revoked: false,
      });
      now += 180000;
    },
    async present(locator) {
      return (await original.lookup(key(locator))) === digest(locator);
    },
    async expire(locator) {
      assert.ok(await cache.pExpire(`invite:${key(locator)}`, 1));
    },
  };
}

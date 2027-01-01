// 仅一次性本机集成用例。真实认证桥，合成上游和进程内存储；不调用 connectServices。
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import { createWebOAuth } from "@odysseia/auth";
import { buildServer, readConfig } from "@odysseia/server";
import { freeMount } from "../free-v2-15/mount.mjs";
import { authorized, callbackParams } from "../phase1/issuer.mjs";
import { freePlan, withFreeRoom } from "./free-private.mjs";

export const need = (ok, label) => {
  if (!ok) throw Error(label);
};
const opaque = () => randomBytes(32).toString("base64url");

// 只支持每个独立上下文一次全新授权。续签、旧链和换号不在本例中，拒绝模拟成功。
function memory() {
  const tx = new Map(),
    accounts = new Map(),
    sessions = new Map();
  const refs = new Map(),
    receipts = new Map();
  const changes = [];
  let order = 0;
  const auth = {
    async insertTransaction(t) {
      need(!tx.has(t.stateHash), "事务重复");
      tx.set(t.stateHash, { ...t, authorizationOrder: String(++order) });
    },
    async consumeTransaction(key, pre) {
      const t = tx.get(key);
      if (!t || pre !== t.preSessionHash || t.expiresAt <= Date.now()) return null;
      tx.delete(key);
      return t;
    },
    async account(id) {
      return accounts.get(id) ?? null;
    },
    async issue({ discordId, expected, previousHash, session }) {
      if (
        previousHash !== undefined ||
        expected ||
        accounts.has(discordId) ||
        sessions.has(session.sessionHash)
      )
        return "SESSION_EXPIRED";
      const a = { accountId: randomUUID(), authVersion: 1, banned: false };
      accounts.set(discordId, a);
      sessions.set(session.sessionHash, {
        ...session,
        sessionId: session.sessionHash,
        discordId,
        accountId: a.accountId,
        authVersion: 1,
      });
      return { accountId: a.accountId, authVersion: 1, expiresAt: session.expiresAt };
    },
    async read(key) {
      const s = sessions.get(key);
      return s && Date.now() < Math.min(s.idleUntil, s.expiresAt) ? s : null;
    },
    async rotate() {
      return false;
    },
    async revoke(key) {
      return sessions.delete(key) ? { sessionId: key, sessionHash: key } : null;
    },
  };
  const invitations = {
    async save(key, value) {
      need(!refs.has(key), "邀请重复");
      refs.set(key, value);
    },
    async lookup(key) {
      return refs.get(key) ?? null;
    },
    async consume(key) {
      const v = refs.get(key);
      refs.delete(key);
      return v ?? null;
    },
  };
  const rooms = {
    async load() {
      return [];
    },
    async receipt(owner, id) {
      return receipts.get(owner + ":" + id) ?? null;
    },
    async save(change) {
      const row = structuredClone(change);
      need(
        row.record.revision === changes.length + 1 &&
          (!changes.length || row.record.id === changes[0].record.id),
        "单房日志不连续",
      );
      for (const r of row.receipts) {
        const key = r.owner + ":" + r.actionId;
        need(!receipts.has(key), "回执重复");
        receipts.set(key, r.digest);
      }
      changes.push(row);
    },
  };
  return {
    changes,
    accounts,
    services: {
      auth,
      invitations,
      rooms,
      async check() {},
      async close() {
        for (const map of [tx, accounts, sessions, refs, receipts]) map.clear();
        changes.length = 0;
      },
    },
  };
}

function fixture(config, store, identities) {
  const grants = new Map(),
    access = new Map();
  const redirect = config.oauth.redirectUri;
  function issue(index, href) {
    const url = new URL(href),
      p = url.searchParams;
    need(
      Number.isInteger(index) &&
        identities[index] &&
        url.origin + url.pathname === "https://discord.com/oauth2/authorize" &&
        p.get("redirect_uri") === redirect &&
        p.get("client_id") === config.oauth.clientId &&
        p.get("state") &&
        p.get("code_challenge_method") === "S256",
      "合成授权入口",
    );
    const grant = authorized(p.get("state"), opaque());
    grants.set(grant.code, { proof: p.get("code_challenge"), identity: identities[index] });
    return redirect + "?" + callbackParams(grant);
  }
  const bridge = createWebOAuth({
    kind: "fixture",
    key: randomBytes(32),
    now: Date.now,
    store,
    config: {
      loopback: true,
      clientId: config.oauth.clientId,
      appOrigin: config.origin,
      redirectUri: redirect,
      policyVersion: 1,
      rules: [{ guildId: "102", roleIds: ["202"] }],
    },
    async transport(url, options) {
      const base = "https://discord.com/api";
      if (url === base + "/oauth2/token") {
        const form = new URLSearchParams(options.body),
          code = form.get("code"),
          g = grants.get(code);
        grants.delete(code);
        need(
          g &&
            g.proof === createHash("sha256").update(form.get("code_verifier")).digest("base64url"),
          "授权证明",
        );
        const token = opaque();
        access.set("Bearer " + token, g.identity);
        return Response.json({
          access_token: token,
          scope: "identify guilds.members.read",
          expires_in: 7200,
          token_type: "Bearer",
        });
      }
      const who = access.get(options.headers.Authorization);
      need(who, "合成授权失效");
      if (url === base + "/v10/users/@me") return Response.json(who);
      if (url === base + "/v10/users/@me/guilds/102/member")
        return Response.json({ roles: ["202"] });
      throw Error("拒绝非合成上游");
    },
  });
  return { bridge, issue };
}

// 默认只开一个回环随机端口。浏览器宿主可显式传入 tests/phase1 的 loopback 和 roomUpgrade。
async function direct(app) {
  return { target: await app.listen({ host: "127.0.0.1", port: 0 }), async close() {} };
}
export async function withTable(game, run, { loopback = direct, roomUpgrade } = {}) {
  const plan = freePlan(game);
  const installed =
    game === "x1"
      ? await import("@odysseia/xiangqi")
      : game === "d1"
        ? await import("@odysseia/doudizhu")
        : await import("@odysseia/mahjong");
  const config = readConfig({
    NODE_ENV: "test",
    AUTH_MODE: "isolated",
    LOCAL_PG_PASSWORD: randomBytes(24).toString("hex"),
    LOCAL_REDIS_PASSWORD: randomBytes(24).toString("hex"),
  });
  // 仅匹配隔离计划的类型与保留区间，所有存储直接注入内存，不会按地址创建连接。
  config.database.port = 31000;
  config.redis.port = 39000;
  const { services, changes, accounts } = memory();
  const { bridge, issue } = fixture(config, services.auth, plan.identities);
  const quiet = new Writable({
    write(_data, _encoding, done) {
      done();
    },
  });
  const mount = freeMount({
    config,
    services,
    bridge,
    installed,
    buildServer: (c, s, b, _stream, engine, factory) =>
      buildServer(c, s, b, quiet, engine, factory),
  });
  let app;
  return withFreeRoom(
    {
      game,
      config,
      bridge,
      loopback,
      roomUpgrade: roomUpgrade ?? (() => {}),
      async mount(...args) {
        const result = await mount(...args);
        app = result.app;
        return result;
      },
    },
    (front) =>
      run({ front, app, plan, issue, changes, accounts, installed, origin: config.origin }),
  );
}

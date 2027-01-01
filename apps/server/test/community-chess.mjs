// 仅限双层 Worker 的本机双席专项。合成上游与内存日志，业务路由和四桌均使用正式模块。
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import cookie from "@fastify/cookie";
import { createWebOAuth } from "@odysseia/auth";
import { webPaths as api } from "@odysseia/core";
import * as d1 from "@odysseia/doudizhu";
import * as mj from "@odysseia/mahjong";
import * as x1 from "@odysseia/xiangqi";
import Fastify from "fastify";
import { mountRooms } from "../dist/realtime.js";
import { registerWeb } from "../dist/web.js";
import { assembleFour } from "../four/runtime.mjs";

const site = "https://games.example.invalid";
const clientId = "100000000000000001";
const redirectUri = site + api.callback;
const users = [
  { id: "18446744073709551615", username: "棋主", code: "sample-host" },
  { id: "18446744073709551614", username: "棋友", code: "sample-guest" },
];
const digest = (value, encoding = "hex") => createHash("sha256").update(value).digest(encoding);

async function four() {
  const engines = {
    d1: d1.doudizhuEngine,
    x1: x1.xiangqi,
    m1: mj.standardEngine,
    m2: mj.sichuanEngine,
  };
  const plans = {
    d1: [3, "D1-R0.3", { mode: "free", clock: "standard" }],
    x1: [2, "X1", { clock: "standard" }],
    m1: [4, "M1-R0.3", { mode: "free", timing: "standard" }],
    m2: [4, "M2-R0.3", { mode: "free", timing: "standard" }],
  };
  return assembleFour({
    installed: { d1, x1, m1: mj, m2: mj },
    loadFreeEngine: (game) => engines[game],
    freePlan(game) {
      const [count, ruleVersion, options] = plans[game];
      return { game, count, ruleVersion, input: (gameId) => ({ gameId, ruleVersion, ...options }) };
    },
  });
}

function fixture(app) {
  const accounts = new Map();
  const sessions = new Map();
  const access = new Map();
  const receipts = new Map();
  const logs = [];
  const redirects = [];
  let secureSessions = 0;
  let transaction, challenge, invitation;
  let located = 0;
  let consumed = 0;
  const auth = {
    async insertTransaction(value) {
      assert.ok(!transaction);
      transaction = value;
    },
    async consumeTransaction(state, pre) {
      if (
        !transaction ||
        state !== transaction.stateHash ||
        pre !== transaction.preSessionHash ||
        transaction.expiresAt <= Date.now()
      )
        return null;
      const tx = transaction;
      transaction = undefined;
      return tx;
    },
    async account(id) {
      return accounts.get(id) ?? null;
    },
    async issue({ discordId, expected, previousHash, session }) {
      if (
        expected !== null ||
        previousHash !== undefined ||
        sessions.has(session.sessionHash) ||
        users[accounts.size]?.id !== discordId
      )
        return "SESSION_EXPIRED";
      const account = { accountId: randomUUID(), authVersion: 1, banned: false };
      accounts.set(discordId, account);
      const record = { ...session, sessionId: session.sessionHash, discordId, ...account };
      sessions.set(session.sessionHash, record);
      return record;
    },
    async read(hash) {
      const item = sessions.get(hash);
      return item && Date.now() < Math.min(item.idleUntil, item.expiresAt) ? item : null;
    },
    async rotate() {
      return false;
    },
    async revoke(hash) {
      return sessions.delete(hash) ? { sessionId: hash, sessionHash: hash } : null;
    },
  };
  const invitations = {
    async save(key, value) {
      const room = logs.at(-1)?.record.snapshot;
      assert.ok(!located && room?.locator && digest(room.locator) === value);
      located++;
      invitation = { key, value };
    },
    async lookup(key) {
      return invitation?.key === key ? invitation.value : null;
    },
    async consume(key) {
      if (!invitation || invitation.key !== key) return null;
      const { value } = invitation;
      invitation = undefined;
      consumed++;
      return value;
    },
  };
  const rooms = {
    async load() {
      assert.equal(logs.length, 0);
      return [];
    },
    async receipt(owner, id) {
      return receipts.get(`${owner}:${id}`) ?? null;
    },
    async save(change) {
      const { record, event, receipts: updates } = change;
      assert.ok(
        event.game === "x1" &&
          record.snapshot.format === "free-v2/x1" &&
          record.id === record.snapshot.id &&
          record.revision === record.snapshot.revision &&
          record.revision === logs.length + 1 &&
          (!logs.length || logs[0].record.id === record.id),
      );
      const keys = updates.map((r) => `${r.owner}:${r.actionId}`);
      assert.ok(new Set(keys).size === keys.length && keys.every((k) => !receipts.has(k)));
      logs.push(structuredClone(change));
      for (const [i, r] of updates.entries()) receipts.set(keys[i], r.digest);
    },
  };

  const bridge = createWebOAuth({
    kind: "fixture",
    store: auth,
    key: randomBytes(32),
    config: {
      clientId,
      appOrigin: site,
      redirectUri,
      policyVersion: 1,
      rules: [
        { guildId: "111", roleIds: ["11"] },
        { guildId: "222", roleIds: ["22"] },
      ],
    },
    async transport(url, options) {
      const base = "https://discord.com/api";
      if (url === `${base}/oauth2/token`) {
        const form = new URLSearchParams(String(options.body));
        const verifier = form.get("code_verifier");
        const user = users[access.size];
        assert.ok(
          user &&
            options.method === "POST" &&
            form.get("grant_type") === "authorization_code" &&
            form.get("code") === user.code &&
            form.get("redirect_uri") === redirectUri &&
            verifier &&
            digest(verifier, "base64url") === challenge,
        );
        challenge = undefined;
        const token = randomBytes(32).toString("base64url");
        access.set(`Bearer ${token}`, user);
        return Response.json({
          access_token: token,
          token_type: "Bearer",
          expires_in: 3600,
          scope: "identify guilds.members.read",
        });
      }
      const user = access.get(options.headers.Authorization);
      assert.ok(user);
      if (url === `${base}/v10/users/@me`)
        return Response.json({ id: user.id, username: user.username });
      if (url === `${base}/v10/users/@me/guilds/111/member`)
        return Response.json({ roles: ["11"] });
      throw Error("拒绝非合成上游");
    },
  });
  app.addHook("onSend", async (req, reply, body) => {
    const path = req.routeOptions.url;
    if (path === api.begin && reply.statusCode === 200) {
      const params = new URL(JSON.parse(body).authorizationUrl).searchParams;
      assert.ok(!challenge && params.get("code_challenge_method") === "S256");
      challenge = params.get("code_challenge");
    }
    if (path === api.callback) redirects.push([reply.statusCode, reply.getHeader("location")]);
    return body;
  });
  app.addHook("onResponse", async (req, reply) => {
    if (req.routeOptions.url !== api.callback) return;
    // Fastify 直接用 writeHead 发送，原生响应不一定缓存这些头。
    const cookies = [reply.getHeader("set-cookie")].flat();
    const issued = cookies.filter((line) => line?.startsWith("od_session="));
    if (issued.length !== 1) return;
    const flags = issued[0]
      .toLowerCase()
      .split(";")
      .slice(1)
      .map((item) => item.trim());
    if (
      ["secure", "httponly", "samesite=lax", "path=/"].every((flag) => flags.includes(flag)) &&
      !flags.some((flag) => flag.startsWith("domain="))
    )
      secureSessions++;
  });

  function verify() {
    assert.ok(!transaction && !challenge && !invitation && located === 1 && consumed === 1);
    assert.equal(sessions.size, 0, "两席须全部注销");
    assert.deepEqual(redirects, [
      [303, `${site}/`],
      [303, `${site}/invite`],
    ]);
    assert.equal(secureSessions, 2);
    const ids = users.map(({ id }) => accounts.get(id)?.accountId);
    assert.ok(accounts.size === 2 && ids.every(Boolean) && new Set(ids).size === 2);
    const events = (kind) => logs.filter((row) => row.event.kind === kind);
    assert.equal(events("create").length, 1);
    assert.equal(events("join").length, 1);
    const seats = events("join")[0].record.snapshot.members;
    assert.ok(
      seats.length === 2 &&
        users.every((user, seat) =>
          seats.some(
            (m) => m.id === ids[seat] && m.seat === seat && m.displayName === user.username,
          ),
        ),
    );
    const moves = events("act");
    const again = events("again");
    assert.equal(moves.length, 23);
    assert.equal(again.length, 2);
    const game = moves[0].event.gameId;
    const end = x1.xiangqi.finish(x1.xiangqi.restore(moves.at(-1).record.snapshot.snapshot));
    assert.ok(
      game &&
        moves.every((m) => m.event.gameId === game) &&
        end.gameId === game &&
        end.plies === 23 &&
        end.reason === "checkmate",
    );
    assert.ok(
      again[0].event.gameId === game &&
        again[1].event.gameId &&
        again[1].event.gameId !== game &&
        again[1].event.seq === 1,
    );
  }
  // 若进程中断仅提供运行计数，不记录请求、房间、身份或棋谱。
  function counts() {
    return [
      redirects.length,
      secureSessions,
      accounts.size,
      located,
      consumed,
      logs.length,
      logs.filter((row) => row.event.kind === "act").length,
      logs.filter((row) => row.event.kind === "again").length,
      sessions.size,
    ].join("/");
  }
  return { bridge, services: { auth, invitations, rooms }, verify, counts };
}

export async function withChess(run) {
  assert.ok(process.env.NODE_ENV === "test" && typeof run === "function", "仅限本机双席专项");
  const { factory } = await four();
  const app = Fastify({ logger: false, forceCloseConnections: true });
  let progress;
  try {
    app.register(cookie);
    const { services, bridge, verify, counts } = fixture(app);
    progress = counts;
    const rooms = mountRooms(
      app,
      {
        mode: "test",
        host: "127.0.0.1",
        origin: site,
        oauth: { mode: "isolated" },
      },
      services,
      bridge,
      undefined,
      factory,
    );
    const csrf = registerWeb(
      app,
      {
        mode: "community",
        origin: site,
        oauth: { mode: "discord-production", clientId, redirectUri },
      },
      services,
      bridge,
      rooms.join,
    );
    rooms.initialize(csrf);
    await app.listen({ host: "127.0.0.1", port: 0 });
    const address = app.server.address();
    assert.ok(address?.address === "127.0.0.1" && address.port > 0 && address.port !== 3061);
    const result = await run(address.port);
    verify();
    return result;
  } catch {
    if (progress) console.error("合成回调/签发/人数/定位/受理/事件/着数/再开/未注销", progress());
    throw Error("象棋双席回环专项未通过");
  } finally {
    await app.close();
    assert.ok(!app.server.listening && app.server.address() === null);
  }
}

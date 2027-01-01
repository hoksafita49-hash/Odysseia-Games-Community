// 复用 check-ready.mjs 的隔离装配和 four-confirm 的终局内核。仅在独立 Node 24 测试进程运行。
// NODE_ENV=test node --permission --allow-fs-read=. tests/free-v2-11/check-ordinary.mjs
// 0 为全部普通操作零外呼，1 为有效路径仍外呼，2 为夹具或功能失败。只打印无身份计数与毫秒。

import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes, randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { readFileSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import { setImmediate as flush } from "node:timers/promises";

let stage = "setup";
function fail(error) {
  const at = String(error?.stack).match(/(?:check-ordinary\.mjs|fixed:\/[\w./-]+):\d+:\d+/)?.[0];
  console.log(JSON.stringify({ status: "blocked", stage, at }));
  process.exit(2);
}
process.on("uncaughtException", fail);
process.on("unhandledRejection", fail);
assert(process.env.NODE_ENV === "test" && process.permission && process.argv.length === 2);
assert(!process.permission.has("net"));
globalThis.fetch = () => {
  throw Error("禁止外连");
};

const source = (path) =>
  readFileSync(new URL(`../../${path}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const tableTest = source("apps/server/test/four-confirm.test.mjs");
const hash = source("apps/server/src/rooms.ts")
  .split("\n")
  .find((l) => l.startsWith("export const hash ="));
const table = tableTest.slice(
  tableTest.indexOf("function table("),
  tableTest.indexOf("const create ="),
);
assert(hash && table.startsWith("function table("));
const src = {
  "apps/server/src/rooms.ts":
    'import {createHash} from "node:crypto";\n' +
    hash +
    '\nexport class PrivateRooms { constructor(){throw Error("非四桌");} }',
  "apps/server/src/community.ts": 'export function verifyCommunity(){throw Error("仅限合成");}',
  "apps/server/src/services.ts":
    'export class InvitationNotSent extends Error {} export function connectServices(){throw Error("禁连")}',
  "apps/server/src/config.ts": 'export function readConfig(){throw Error("禁读")}',
  "@fastify/cookie": "export default {}",
  fastify:
    "function server(){return globalThis.createFakeApp()} server.LogController=class{}; export default server",
  // 延后虚拟截止，允许每局进行一次普通行动。房间仍自行判定版本、授权、计时与再开。
  "apps/server/four/launch-port.mjs":
    table +
    `
    export function launchPort(plan) {
      const {port} = table([plan.game,plan.count]);
      return {...port, version:s=>s.stateVersion,
        init:(gameId,{now})=>({state:{gameId,stateVersion:1,deadline:now+60000}}),
        act:(s,_,c)=>c.action==="sample" ? {state:{...s,stateVersion:s.stateVersion+1}} : null,
        timeout:s=>({state:{...s,stateVersion:s.stateVersion+1,deadline:null}})};
    }`,
  "fake-engine": `
    const unused=()=>{throw Error("未授权的对局入口")};
    const stub=Object.fromEntries("init snapshot restore project timer finish timeout leave reduce act".split(" ").map(k=>[k,unused]));
    export const xiangqi=stub,doudizhuEngine=stub,standardEngine=stub,sichuanEngine=stub,
      doudizhuFreeRoom=stub,m1Free=stub,sichuanFreeRoom=stub,projectXiangqiFrame=unused,reduceXiangqiAct=unused;`,
  "socket.io": `export class Server {
    constructor(){globalThis.fakeIO=this;this.engine={close(){}}}
    use(fn){this.admit=fn}
    on(name,fn){if(name!=="connection") throw Error();this.open=fn}
    disconnectSockets(){}
  }`,
};
globalThis.createFakeApp = () => {
  const routes = new Map();
  const bind = (path, ...args) => routes.set(path, args.at(-1));
  return {
    server: {},
    routes,
    get: bind,
    post: bind,
    parseCookie: (cookie) => cookie,
    addHook(name, fn) {
      this[name] = fn;
    },
    register() {},
    setErrorHandler() {},
    setNotFoundHandler() {},
  };
};
const aliases = {
  "@odysseia/core": "packages/core/src/index.ts",
  "@odysseia/core/server": "packages/core/src/server.ts",
  "@odysseia/core/room": "packages/core/src/room.ts",
  "@odysseia/core/room-social": "packages/core/src/room-social.ts",
  "@odysseia/core/web-lobby": "packages/core/src/web-lobby.ts",
  "@odysseia/doudizhu": "fake-engine",
  "@odysseia/xiangqi": "fake-engine",
  "@odysseia/mahjong": "fake-engine",
};
registerHooks({
  resolve(id, ctx, next) {
    if (id.startsWith("node:")) return next(id, ctx);
    const path = id.startsWith(".")
      ? new URL(id, ctx.parentURL).pathname.slice(1).replace(/\.js$/, ".ts")
      : (aliases[id] ?? id);
    if (!Object.hasOwn(src, path)) {
      assert(
        /^(apps\/server\/(src|four)|packages\/(auth|core)\/src)\/[\w-]+\.(ts|mjs)$/.test(path),
      );
      src[path] = source(path);
    }
    return { url: `fixed:/${path}`, shortCircuit: true };
  },
  load(url, ctx, next) {
    if (!url.startsWith("fixed:")) return next(url, ctx);
    const path = url.slice(7);
    return {
      format: "module",
      source: path.endsWith(".ts")
        ? stripTypeScriptTypes(src[path], { mode: "transform" })
        : src[path],
      shortCircuit: true,
    };
  },
});
const { webPaths } = await import("@odysseia/core");
const { createWebOAuth } = await import("packages/auth/src/index.ts");
const { buildFourServer } = await import("apps/server/src/four.ts");
const { sessionChecks } = await import("apps/server/src/session-checks.ts");
const { roomEvents } = await import("@odysseia/core/room");
const time = 1900000000000;
let clock = time;
Date.now = () => clock;
const config = Object.freeze({
  host: "127.0.0.1",
  port: 3000,
  origin: "http://127.0.0.1:5173",
  mode: "development",
  oauth: Object.freeze({
    mode: "discord-test",
    clientId: "111",
    redirectUri: "http://127.0.0.1:3000/api/v1/auth/discord/callback",
  }),
  database: Object.freeze({ host: "127.0.0.1", port: 55531, database: "odysseia_y005_9bbb7b2e" }),
  redis: Object.freeze({ host: "127.0.0.1", port: 56531 }),
  createAdapter() {
    throw Error();
  },
});

const counts = { x1: 2, d1: 3, m1: 4, m2: 4 };
const context = new AsyncLocalStorage();
const traces = [];
const ms = (value) => Math.round(value * 1000) / 1000;
const sum = (rows) => ({
  calls: rows.reduce((n, r) => n + r.calls, 0),
  ms: ms(rows.reduce((n, r) => n + r.ms, 0)),
});
const id = () => randomUUID();

async function scenario(game, match) {
  clock = time;
  const rows = [],
    persons = Array.from({ length: counts[game] }, (_, i) => ({
      accountId: id(),
      discordId: String(9001 + i),
      i,
      access: randomBytes(32).toString("base64url"),
      cookies: {},
    }));
  const checks = sessionChecks(),
    records = new Map(),
    invites = new Map(),
    writes = [];
  const result = { game, match, seats: persons.length, rows };
  traces.push(result);
  let active;
  async function measure(op, number, fn) {
    clock += 10;
    stage = [game, match, op, number].join("/");
    const row = { op, number, calls: 0, token: 0, profile: 0, first: 0, second: 0, deferred: 0 };
    rows.push(row);
    active = row;
    const then = performance.now();
    const value = await context.run(row, fn);
    row.ms = ms(performance.now() - then);
    await flush();
    active = undefined;
    return value;
  }
  let tx;
  const auth = {
    async insertTransaction(t) {
      tx = t;
    },
    async consumeTransaction(key, pre) {
      if (tx?.stateHash !== key || tx.preSessionHash !== pre) return null;
      const current = tx;
      tx = null;
      return current;
    },
    async account(d) {
      const u = persons.find((u) => u.discordId === d);
      return u && { accountId: u.accountId, authVersion: 1, banned: false };
    },
    async issue({ discordId, session }) {
      const row = {
        ...session,
        sessionId: session.sessionHash,
        discordId,
        ...(await this.account(discordId)),
      };
      records.set(session.sessionHash, row);
      return row;
    },
    async read(k) {
      return records.get(k) ?? null;
    },
    async revoke(k) {
      if (!records.delete(k)) return null;
      checks.invalidate(k);
      return { sessionId: k, sessionHash: k };
    },
  };
  const transport = async (url, options) => {
    // 同时刻由脉冲率先建队时，执行资格请求的异步上下文归脉冲。按唯一在途操作归集。
    const row = context.getStore() ?? active;
    if (!row) fail(Error());
    row.calls++;
    if (row.ms !== undefined) row.deferred++;
    const path = new URL(url).pathname;
    if (path === "/api/oauth2/token") {
      row.token++;
      const u = persons[Number(new URLSearchParams(options.body).get("code"))];
      return Response.json({
        access_token: u.access,
        expires_in: 7200,
        scope: "identify guilds.members.read",
        token_type: "Bearer",
      });
    }
    const u = persons.find((p) => options.headers.Authorization === `Bearer ${p.access}`);
    assert(u);
    if (path === "/api/v10/users/@me") {
      row.profile++;
      return Response.json({ id: u.discordId, username: `合成席${u.i}` });
    }
    const first = path === "/api/v10/users/@me/guilds/111/member";
    assert(first || path === "/api/v10/users/@me/guilds/222/member");
    row[first ? "first" : "second"]++;
    return Response.json({ roles: match === (first ? 1 : 2) ? ["11"] : [] });
  };
  const bridge = createWebOAuth({
    kind: "fixture",
    transport,
    store: auth,
    key: randomBytes(32),
    config: {
      clientId: "111",
      appOrigin: config.origin,
      redirectUri: config.oauth.redirectUri,
      loopback: true,
      policyVersion: 1,
      rules: [
        { guildId: "111", roleIds: ["11"] },
        { guildId: "222", roleIds: ["11"] },
      ],
    },
  });
  const journal = {
    load: async () => [],
    async receipt(owner, key) {
      return (
        writes.flatMap((w) => w.receipts).find((r) => r.owner === owner && r.actionId === key)
          ?.digest ?? null
      );
    },
    async save(w) {
      writes.push(structuredClone(w));
    },
  };
  const invitations = {
    async save(key, value) {
      invites.set(key, value);
    },
    async consume(key) {
      const value = invites.get(key);
      invites.delete(key);
      return value ?? null;
    },
  };
  const services = {
    auth,
    sessionChecks: checks,
    rooms: journal,
    invitations,
    async check() {},
    async close() {},
  };
  // fixture 只替换上游传输。四桌入口和 mountRooms 必须消费同一正式绑定。
  const { app } = await buildFourServer(config, services, { ...bridge, kind: "discord" });
  await app.onReady();
  const request = async (u, name, body, extra = {}) => {
    const path = webPaths[name];
    const req = {
      id: id(),
      cookies: u.cookies,
      body,
      log: { info() {} },
      headers: { origin: config.origin, "x-csrf-token": u.csrf },
      ...extra,
    };
    const reply = {
      request: req,
      code(n) {
        this.status = n;
        return this;
      },
      header() {
        return this;
      },
      send() {
        assert(this.status === 303);
        return this;
      },
      setCookie(k, v) {
        u.cookies[k] = v;
      },
      clearCookie(k) {
        delete u.cookies[k];
      },
    };
    const result = await app.routes.get(path)(req, reply);
    assert(name === "callback" ? reply.status === 303 && u.cookies.od_session : result.ok);
    return result;
  };
  const connect = async (u, invitationIntent) => {
    const peer = new EventEmitter();
    Object.assign(peer, {
      connected: true,
      request: { headers: { cookie: { ...u.cookies } } },
      handshake: { auth: { csrfToken: u.csrf, invitationIntent } },
      disconnect() {
        this.connected = false;
        this.emit("disconnect");
      },
      send(c) {
        return new Promise((resolve) => {
          assert(peer.emit(roomEvents.command, c, resolve));
        });
      },
    });
    const initial = once(peer, roomEvents.state);
    await new Promise((resolve, reject) => fakeIO.admit(peer, (e) => (e ? reject(e) : resolve())));
    fakeIO.open(peer);
    await initial;
    u.peer = peer;
  };
  const host = persons[0];
  async function send(u, cmd) {
    const result = await u.peer.send(cmd);
    if (
      !result.ok &&
      [
        "RATE_LIMITED",
        "UNAUTHORIZED",
        "BAD_COMMAND",
        "STALE",
        "ROOM_UNAVAILABLE",
        "UNAVAILABLE",
      ].includes(result.code)
    )
      stage += `/${result.code}`;
    assert(result.ok);
    return result.room;
  }
  const sync = () => send(host, { type: "sync" });
  try {
    for (const u of persons) {
      await measure("login", u.i + 1, async () => {
        u.csrf = (await request(u, "bootstrap")).csrfToken;
        const { authorizationUrl } = await request(u, "begin", { version: 1, destination: "home" });
        const state = new URL(authorizationUrl).searchParams.get("state");
        const query = new URLSearchParams({ state, code: String(u.i), iss: "https://discord.com" });
        await request(u, "callback", undefined, { url: `${webPaths.callback}?${query}` });
      });
    }
    await measure("lobby", 1, () => request(host, "session"));
    await measure("refresh", 1, async () => {
      host.csrf = (await request(host, "bootstrap")).csrfToken;
      await request(host, "session");
    });
    await measure("handshake", 1, () => connect(host));
    const made = await measure("create", 1, () =>
      send(host, { type: "create", mode: "free", game, preset: "standard", actionId: id() }),
    );
    assert(made.phase === "waiting" && made.locator);
    for (const u of persons.slice(1)) {
      const { invitationIntent } = await measure("session", u.i + 1, () =>
        request(u, "session", undefined, { headers: { "x-invitation-ref": "seat" } }),
      );
      assert(typeof invitationIntent === "string" && invitationIntent.length === 43);
      // 与正式大厅一致，先在同一连接确认空席，兑换后只读确认结果。
      await measure("handshake", u.i + 1, async () => {
        u.csrf = (await request(u, "bootstrap")).csrfToken;
        await connect(u, invitationIntent);
      });
      const seat = () => send(u, { type: "sync" });
      assert((await measure("checkSeat", u.i + 1, seat)) === null);
      const { invitationRef } = await measure("locate", u.i + 1, () =>
        request(u, "locate", { version: 1, locator: made.locator }),
      );
      await measure("restoreSeat", u.i + 1, () =>
        request(u, "restore", undefined, {
          headers: {
            origin: config.origin,
            "x-csrf-token": u.csrf,
            "x-invitation-ref": `${invitationRef}.${invitationIntent}`,
          },
        }),
      );
      assert(invites.size === 0);
      const joined = await measure("confirmSeat", u.i + 1, seat);
      assert(joined.roomId === made.roomId && joined.self === u.i && joined.phase === "waiting");
    }
    let room = await measure("sync", 0, sync);
    const games = new Set();
    for (let n = 0; n < 4; n++) {
      const type = n ? "again" : "ready";
      const before = room;
      // 末席轮换。整桌总数已含最后一次点击，未开局前不得提前切换。
      for (let i = 0; i < persons.length; i++) {
        const u = persons[(i + n) % persons.length];
        room = await measure(type + n, i + 1, () =>
          send(u, {
            type,
            actionId: id(),
            roomId: before.roomId,
            gameId: before.gameId,
            readyEpoch: before.readyEpoch,
            ...(n ? {} : { ready: true }),
          }),
        );
        assert(room.roomId === made.roomId);
        if (i < persons.length - 1)
          assert(room.phase === before.phase && room.gameId === before.gameId);
      }
      assert(room.phase === "playing" && room.gameId && !games.has(room.gameId));
      games.add(room.gameId);
      if (!n) {
        await measure("disconnect", 1, async () => {
          host.peer.disconnect();
          await flush();
        });
        clock += 5000;
        await measure("reconnect", 1, () => connect(host));
        const current = await measure("resumeSync", 1, sync);
        assert(
          current.phase === "playing" &&
            current.gameId === room.gameId &&
            current.roomId === made.roomId,
        );
      }
      const played = await measure("act", n + 1, () =>
        send(host, {
          type: "act",
          actionId: id(),
          roomId: made.roomId,
          gameId: room.gameId,
          expectedVersion: 1,
          action: "sample",
        }),
      );
      assert(
        played.phase === "playing" && played.gameId === room.gameId && played.stateVersion === 2,
      );
      clock += 60001;
      room = await measure("settleSync", n + 1, sync);
      assert(room.phase === "finished" && room.gameId === played.gameId);
    }
    assert(games.size === 4);
    for (const u of persons.toReversed()) {
      const left = await measure("leave", u.i + 1, () =>
        send(u, { type: "leave", actionId: id(), roomId: made.roomId, gameId: room.gameId }),
      );
      assert(!left);
    }
    assert(writes.flatMap((w) => w.receipts).length === 1 + 5 * persons.length + 4);
  } finally {
    await app.preClose();
    await app.onClose();
    await flush();
  }
}

// 使用真实单调钟测从调用到回执的耗时，虚拟房间时钟推进不计入毫秒数。
setTimeout(() => fail(Error()), 15000).unref();
for (const game of Object.keys(counts)) for (const match of [1, 2]) await scenario(game, match);
await flush();
// 等已排队的异步工作排空后再判定，不能把点击触发的异步核验算作零外呼。
process.once("beforeExit", () => {
  for (const sample of traces) {
    const { rows, seats } = sample;
    const login = rows.filter((r) => r.op === "login");
    assert(
      login.length === seats &&
        login.every(
          (r) => r.token === 1 && r.profile === 1 && r.first === 1 && r.second === sample.match - 1,
        ),
    );
    assert(rows.every((r) => r.calls === r.token + r.profile + r.first + r.second));
    sample.login = sum(login);
    sample.ordinary = sum(rows.filter((r) => r.op !== "login"));
    sample.rounds = ["ready0", "again1", "again2", "again3"].map((op) => {
      const clicks = rows.filter((r) => r.op === op);
      assert(clicks.length === seats);
      return { op, ...sum(clicks), last: sum(clicks.slice(-1)) };
    });
  }
  const passed = traces.every((x) => x.ordinary.calls === 0);
  console.log(JSON.stringify({ status: passed ? "pass" : "ordinary-http", samples: traces }));
  process.exitCode = passed ? 0 : 1;
});

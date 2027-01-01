// NODE_ENV=test ODYSSEIA_FENGHUO_QA=temporary。默认全内存。--dist 校验编译产物。
// 仅临时专库控制器可加 --dist --storage，并以两行标准输入传入 PG、Redis 临时密码。
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { after, test } from "node:test";
import { roomEvents } from "@odysseia/core/room";
import Fastify from "fastify";
import { io } from "socket.io-client";

const loopback = process.argv.includes("--loopback");
const clients = new Set();
let endpoint;

const built = process.argv.includes("--dist");
const storage = process.argv.includes("--storage");
function parameters() {
  assert.ok(process.env.NODE_ENV === "test" && process.env.ODYSSEIA_FENGHUO_QA === "temporary");
  assert.ok(
    process.argv.slice(2).every((v) => v === "--dist" || v === "--storage" || v === "--loopback"),
  );
  if (!storage) return { postgresPassword: "a".repeat(48), redisPassword: "b".repeat(48) };
  assert.ok(built && !process.stdin.isTTY);
  const input = readFileSync(0, "utf8");
  assert.ok(/^(?:[a-f0-9]{48}\r?\n){2}$/.test(input));
  const [postgresPassword, redisPassword] = input.split(/\r?\n/);
  return { postgresPassword, redisPassword };
}
const secrets = parameters();
const fetchBefore = globalThis.fetch;
let outbound = 0;
globalThis.fetch = async () => {
  outbound++;
  throw Error("七款合成验证禁止外部请求");
};
const four = ["d1", "x1", "m1", "m2"];
const six = [...four, "fuse", "fog"];
const seven = [...six, "fh5", "fh8"];
let check,
  enter,
  probes = 0,
  opened = 0,
  ended = 0,
  unavailable = false;
class Wire {
  engine = { close() {} };
  use(callback) {
    check = callback;
  }
  on(event, callback) {
    assert.equal(event, "connection");
    enter = callback;
  }
  disconnectSockets() {}
}
async function connect({ cookies, csrfToken, invitationIntent }, catalog, flags = {}) {
  const peer = new EventEmitter();
  const cookie = Object.entries(cookies)
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
  if (loopback) {
    const socket = io(endpoint, {
      auth: { csrfToken, invitationIntent, catalog, publicView: 1, ...flags },
      extraHeaders: { cookie, origin: localSevenConfig(secrets).origin },
      transports: ["websocket"],
      forceNew: true,
      reconnection: false,
      timeout: 5000,
    });
    clients.add(socket);
    await new Promise((resolve, reject) => {
      socket.once("connect", resolve);
      socket.once("connect_error", reject);
    });
    socket.send = (command) => socket.timeout(5000).emitWithAck(roomEvents.command, command);
    socket.sync = () => socket.send({ type: "sync" });
    return socket;
  }
  peer.request = { headers: { cookie } };
  peer.handshake = { auth: { csrfToken, invitationIntent, catalog, publicView: 1, ...flags } };
  peer.connected = true;
  peer.disconnect = () => {
    if (!peer.connected) return;
    peer.connected = false;
    peer.emit("disconnect", "server namespace disconnect");
  };
  peer.send = (command) =>
    new Promise((resolve) => {
      assert.ok(peer.connected && peer.emit(roomEvents.command, command, resolve));
    });
  peer.sync = () => peer.send({ type: "sync" });
  await new Promise((resolve, reject) =>
    check(peer, (error) => (error ? reject(error) : resolve())),
  );
  enter(peer);
  assert.ok(peer.connected);
  return peer;
}

// --loopback 走本机临时端口及真实 WebSocket 传输，默认不监听。
// 仅替换存储边界，保留服务装配、会话失效、入口、实时网关及引擎本身。
const accounts = new Map(),
  sessions = new Map(),
  transactions = new Map();
const redis = new Map(),
  records = new Map(),
  receipts = new Map();
function account(id) {
  if (!accounts.has(id))
    accounts.set(id, { accountId: randomUUID(), authVersion: 1, banned: false });
  return accounts.get(id);
}
const memory = {
  openPool(options) {
    opened++;
    assert.deepEqual(
      [options.host, options.port, options.database],
      ["127.0.0.1", 55571, "odysseia_fenghuo_test"],
    );
    return {
      async query(sql, [ids]) {
        assert.match(sql, /^SELECT discord_id FROM account/);
        const rows = ids.map((id) => ({
          discord_id: [...accounts].find(([, v]) => v.accountId === id)[0],
        }));
        return { rows };
      },
      async end() {
        ended++;
      },
    };
  },
  createClient({ socket }) {
    assert.deepEqual([socket.host, socket.port], ["127.0.0.1", 56571]);
    return {
      on() {},
      async connect() {
        this.isOpen = this.isReady = true;
      },
      destroy() {
        this.isOpen = this.isReady = false;
      },
      ping: async () => "PONG",
      async set(key, value, options) {
        if (options.NX && redis.has(key)) return null;
        redis.set(key, value);
        return "OK";
      },
      get: async (key) => redis.get(key) ?? null,
      async getDel(key) {
        const value = await this.get(key);
        redis.delete(key);
        return value;
      },
    };
  },
  async checkFenghuoSchema() {
    probes++;
    if (unavailable) throw Error("合成库尚未迁移到 008");
  },
  roomJournal(_db, catalog) {
    assert.equal(catalog, "seven");
    return {
      load: async () => structuredClone([...records.values()]),
      receipt: async (owner, id) => receipts.get(owner + id) ?? null,
      async save({ record, members, receipts: writes }) {
        assert.equal(record.revision, (records.get(record.id)?.revision ?? 0) + 1);
        if (members.length) records.set(record.id, structuredClone(record));
        else records.delete(record.id);
        for (const r of writes) receipts.set(r.owner + r.actionId, r.digest);
      },
    };
  },
  ensureAccount: async (_db, { discordId }) => account(discordId),
  createAuthStore() {
    return {
      async insertTransaction(value) {
        transactions.set(value.stateHash, value);
      },
      async consumeTransaction(state, pre) {
        const value = transactions.get(state);
        if (value?.preSessionHash !== pre) return null;
        transactions.delete(state);
        return value;
      },
      account: async (id) => accounts.get(id) ?? null,
      async issue({ discordId, session }) {
        const row = { ...account(discordId), ...session, discordId, sessionId: randomUUID() };
        sessions.set(row.sessionHash, row);
        return row;
      },
      read: async (id) => sessions.get(id) ?? null,
    };
  },
};
const key = Symbol.for("odysseia.fenghuo.qa");
function quiet(options) {
  return Fastify({ ...options, logger: false });
}
quiet.LogController = Fastify.LogController;
globalThis[key] = { Wire, memory, quiet };
const imports = {
  ...(!loopback ? { "socket.io": "export const Server = qa.Wire" } : {}),
  fastify: "export default qa.quiet",
  ...(!storage
    ? {
        "@odysseia/database":
          "export const {openPool,createAuthStore,ensureAccount} = qa.memory; export const purgeExpiredAuth = async () => {}; export const checkSchema = () => {throw Error('不应使用旧库')}",
        "@odysseia/database/party": "export const {checkFenghuoSchema} = qa.memory",
        "@odysseia/database/rooms": "export const {roomJournal} = qa.memory",
        "@redis/client": "export const {createClient} = qa.memory",
      }
    : {}),
};
const root = new URL(built ? "../dist/" : "../src/", import.meta.url);
const hooks = registerHooks({
  resolve(name, context, next) {
    if (context.parentURL?.startsWith(root.href)) {
      if (name === "@odysseia/bot/authorization" || name === "./discord-socket.js")
        throw Error("隔离测试禁止加载真实策略和通信通道");
      if (
        Object.hasOwn(imports, name) &&
        (name === "socket.io" || name === "fastify" || /\/services\.[jt]s$/.test(context.parentURL))
      ) {
        const code = `const qa=globalThis[Symbol.for("odysseia.fenghuo.qa")];${imports[name]}`;
        return { shortCircuit: true, url: `data:text/javascript,${encodeURIComponent(code)}` };
      }
      if (!built && name.startsWith("./") && name.endsWith(".js"))
        return next(`${name.slice(0, -3)}.ts`, context);
    }
    return next(name, context);
  },
});
after(() => {
  hooks.deregister();
  delete globalThis[key];
  globalThis.fetch = fetchBefore;
  assert.equal(outbound, 0);
});
const load = (name) => import(new URL(`${name}.${built ? "js" : "ts"}`, root).href);
const { prepareLocalSeven } = await load("seven");
const { connectServices, localSevenConfig } = await load("services");
const { buildFourServer, buildSixServer, buildSevenServer } = await load("four");

test("七款配置固定，拒绝外部身份、替换连接、混用旧服及伪造认证桥", async () => {
  const config = localSevenConfig(secrets);
  assert.ok(
    Object.isFrozen(config) &&
      Object.isFrozen(config.oauth) &&
      Object.isFrozen(config.database) &&
      Object.isFrozen(config.redis),
  );
  assert.equal(config.mode, "test");
  assert.equal(config.oauth.mode, "isolated");
  assert.equal(config.createAdapter, undefined);
  assert.throws(() => connectServices(config, "six"), /不匹配/);
  assert.throws(() => connectServices({ ...config }, "seven"), /一次性/);
  await assert.rejects(prepareLocalSeven({ ...secrets, clientId: "103" }), /仅接收/);
  await assert.rejects(prepareLocalSeven(secrets, {}), /其他装配/);
  for (const build of [buildFourServer, buildSixServer, buildSevenServer])
    await assert.rejects(
      build(config, { catalog: "seven" }, { kind: "fixture" }),
      /不匹配|绑定不符/,
    );
  assert.equal(opened, 0);
});
if (!storage)
  test("缺少测试许可或 008 时，在装入房间前拒绝并回收", async () => {
    delete process.env.ODYSSEIA_FENGHUO_QA;
    try {
      await assert.rejects(prepareLocalSeven(secrets), /临时测试环境/);
    } finally {
      process.env.ODYSSEIA_FENGHUO_QA = "temporary";
    }
    const mode = process.env.AUTH_MODE;
    try {
      process.env.AUTH_MODE = "discord-test";
      await assert.rejects(prepareLocalSeven(secrets), /临时测试环境/);
    } finally {
      if (mode === undefined) delete process.env.AUTH_MODE;
      else process.env.AUTH_MODE = mode;
    }
    assert.equal(opened, 0);
    unavailable = true;
    try {
      await assert.rejects(prepareLocalSeven(secrets), /008/);
    } finally {
      unavailable = false;
    }
    assert.deepEqual([opened, probes, ended], [1, 1, 1]);
  });
async function withApp(fn) {
  const { app, qa, host, port } = await prepareLocalSeven(secrets);
  try {
    assert.equal(host, "127.0.0.1");
    assert.equal(port, 3000);
    await app.ready();
    assert.equal(app.server.listening, false);
    await assert.rejects(prepareLocalSeven(secrets), /已有服务/);
    assert.equal((await app.inject({ method: "GET", url: "/ready" })).statusCode, 200);
    if (loopback) endpoint = await app.listen({ host, port: 0 });
    await fn(qa);
  } finally {
    for (const client of clients) client.disconnect();
    clients.clear();
    await app.close();
    assert.equal(opened, ended);
  }
}
test("本机合成登录和真实组队目录，旧四款、六款与七款客户端分别同步", async () => {
  await withApp(async (qa) => {
    const user = await qa.login(31);
    assert.equal(qa.requests(), 3);
    assert.deepEqual((await qa.request(31, { op: "panel" })).games, seven);
    await assert.rejects(qa.login(32), /编号/);
    await assert.rejects(qa.request(31, { op: "panel", actorId: "103" }), /外部身份/);
    for (const [catalog, expected] of [
      [undefined, four],
      ["four", four],
      ["six", six],
      ["seven", seven],
    ]) {
      const peer = await connect(user, catalog);
      const reply = await peer.sync();
      assert.equal(reply.ok, true);
      assert.equal(reply.viaDiscord, true);
      if (catalog === "seven") {
        assert.equal(reply.webLobby, true);
        assert.equal(reply.roomSocial, true);
        const send = (event, payload) =>
          new Promise((resolve) => {
            assert(peer.emit(event, payload, (answer) => setImmediate(resolve, answer)));
          });
        const { areas, selected } = await send("web:areas", {});
        assert.equal(areas.length, 1);
        assert.equal(areas[0].id, selected);
        const { state } = await send("web:lobby", { areaId: selected, input: { type: "state" } });
        assert.deepEqual(
          state.games.map((g) => g.game),
          seven,
        );
        assert.deepEqual(
          state.games.slice(-2).map((g) => g.capacity),
          [5, 8],
        );
        assert.deepEqual(state.via, ["web"]);
        assert.equal(state.canRecruit, false);
      } else {
        assert.equal(reply.webLobby, undefined);
        if (loopback)
          await assert.rejects(peer.timeout(200).emitWithAck("web:lobby", {}), /timed out/);
        else assert.equal(peer.listenerCount("web:lobby"), 0);
      }
      assert.deepEqual(
        reply.offers.map((v) => v.game),
        expected,
      );
      peer.disconnect();
    }
    assert.equal(qa.requests(), 3);
  });
});
async function sync(peer) {
  const result = await peer.sync();
  assert.equal(result.ok, true, result.code);
  return result.room;
}
async function submit(peer, room, type, fields = {}) {
  const command = {
    type,
    roomId: room.roomId,
    gameId: room.gameId,
    actionId: randomUUID(),
    ...fields,
  };
  const result = await peer.send(command);
  assert.equal(result.ok, true, result.code);
  return { room: result.room, command };
}
async function pickHero(peer) {
  const room = await sync(peer);
  const op = room.frame.view.self.actions[0];
  const action = {
    type: op.type,
    key: op.key,
    cards: op.ids.slice(0, op.minCards),
    targets: op.targets.slice(0, op.minTargets),
  };
  return submit(peer, room, "act", { expectedVersion: room.stateVersion, action });
}
test("八人网页私桌一次留七席，全员站内接受、等候聊天、选将自动停聊", async () => {
  await withApp(async (qa) => {
    const ids = [29, 16, 17, 18, 19, 27, 28, 30];
    const users = await Promise.all(ids.map((id) => qa.login(id)));
    const before = qa.requests();
    const peers = [];
    for (const user of users) {
      const peer = await connect(user, "seven");
      assert.equal(await sync(peer), null);
      const ask = (event, data) =>
        new Promise((resolve) => {
          assert(peer.emit(event, data, (answer) => setImmediate(resolve, answer)));
        });
      const { selected: areaId } = await ask("web:areas", {});
      const state = async (input = { type: "state" }) => {
        const answer = await ask("web:lobby", { areaId, input });
        assert.equal(answer.ok, true, answer.code);
        return answer.state;
      };
      const messages = [],
        history = [];
      peer.on("room:talk", (message) => messages.push(message));
      peer.on("room:history", (entry) => history.push(entry));
      peers.push({ peer, ask, state, history, messages });
      await state();
    }
    const host = peers[0];
    const game = "fh8";
    const created = await host.state({
      type: "create",
      actionId: randomUUID(),
      game,
      mode: "friends",
    });
    const { roomId } = created.seat;
    const { results } = await host.state({ type: "search", query: "合成玩家" });
    const targetIds = results.players.map((p) => p.id);
    assert.equal(targetIds.length, 7);
    const team = await host.state({
      type: "invite",
      actionId: randomUUID(),
      roomId,
      targetIds,
      via: "web",
    });
    assert.equal(team.outgoing.length, 7);
    for (const guest of peers.slice(1)) {
      const [invite] = (await guest.state()).inbox;
      assert.equal(invite.game, "烽火三国（八人）");
      const joined = await guest.state({
        type: "accept",
        actionId: randomUUID(),
        inviteId: invite.inviteId,
      });
      assert.equal(joined.seat.roomId, roomId);
    }
    const speak = (room, phase) => ({
      roomId,
      gameId: room.gameId,
      phase,
      actionId: randomUUID(),
      input: { type: "text", text: "大家好呀！" },
    });
    const room = await sync(host.peer);
    assert.equal(room.members.length, 8);
    assert.deepEqual(await host.ask("room:social", speak(room, "waiting")), { ok: true });
    for (const { peer, messages } of peers) {
      assert.equal(messages.length, 1);
      const current = await sync(peer);
      await submit(peer, current, "ready", { ready: true, readyEpoch: current.readyEpoch });
    }
    const playing = await sync(host.peer);
    assert.equal(playing.frame.view.stage, "lord");
    assert.equal((await peers[6].ask("room:social", speak(playing, "playing"))).code, "FORBIDDEN");
    const lord = playing.frame.view.lord;
    await pickHero(peers[lord].peer);
    assert.equal((await sync(host.peer)).frame.view.stage, "choose");
    assert.equal((await peers[7].ask("room:social", speak(playing, "playing"))).code, "FORBIDDEN");
    for (const { history, messages } of peers) {
      assert.equal(history.at(-1).canText, false);
      assert.equal(messages.length, 1);
    }
    for (const [seat, { peer }] of peers.entries()) if (seat !== lord) await pickHero(peer);
    const next = await sync(host.peer);
    assert.equal(next.gameId, playing.gameId);
    for (const { history } of peers) assert.equal(history.at(-1).canText, true);
    assert.deepEqual(await peers[6].ask("room:social", speak(next, "playing")), { ok: true });
    for (const { messages } of peers) assert.equal(messages.length, 2);
    for (const { peer } of peers) await submit(peer, await sync(peer), "leave");
    assert.equal(qa.requests(), before);
  });
});
test("七款宿主仍支持旧四款和六款客户端同桌象棋，换桌受各页能力限制", async () => {
  await withApp(async (qa) => {
    const game = "x1";
    const first = await qa.request(20, { op: "create", game, recruit: true });
    assert.equal(first.status, "ok");
    const teamId = first.teamId;
    const second = await qa.request(21, { op: "publicJoin", game, teamId });
    assert.equal(second.status, "ok");
    const players = [await qa.login(20), await qa.login(21)];
    const peers = [await connect(players[0], "four"), await connect(players[1], "six")];
    for (const [i, t] of [first, second].entries()) {
      assert.equal(await qa.restore(players[i], t.link), true);
      const room = await sync(peers[i]);
      assert.equal(room.game, game);
    }
    for (const peer of peers) {
      const room = await sync(peer);
      await submit(peer, room, "ready", { readyEpoch: room.readyEpoch, ready: true });
    }
    const match = await sync(peers[0]);
    assert.equal(match.phase, "playing");
    await submit(peers[0], match, "act", {
      expectedVersion: match.stateVersion,
      action: { type: "resign" },
    });
    for (const i of [0, 1]) {
      const room = await sync(peers[i]);
      assert.equal(room.phase, "finished");
      const rejected = await peers[i].send({
        type: "change",
        roomId: room.roomId,
        gameId: room.gameId,
        actionId: randomUUID(),
        readyEpoch: room.readyEpoch,
        game: "fh8",
        accept: true,
      });
      assert.equal(rejected.code, "ROOM_UNAVAILABLE");
      assert.equal((await sync(peers[i])).game, game);
    }
    for (const i of [0, 1]) {
      peers[i].disconnect();
      peers[i] = await connect(players[i], "seven");
      const room = await sync(peers[i]);
      if (i === 0) {
        const rejected = await peers[0].send({
          type: "change",
          roomId: room.roomId,
          gameId: room.gameId,
          readyEpoch: room.readyEpoch,
          actionId: randomUUID(),
          game: "fh8",
          accept: true,
        });
        assert.equal(rejected.code, "ROOM_UNAVAILABLE");
      }
    }
    for (const peer of peers) {
      const room = await sync(peer);
      await submit(peer, room, "change", {
        readyEpoch: room.readyEpoch,
        game: "fh8",
        accept: true,
      });
    }
    assert.equal((await sync(peers[0])).game, "fh8");
    for (const peer of peers) await submit(peer, await sync(peer), "leave");
  });
});
for (const [game, count, offset] of [
  ["fuse", 5, 22],
  ["fh8", 8, 0],
  ["fh5", 5, 10],
]) {
  const legacy = game === "fuse";
  const label = legacy ? "六款工坊五席回归" : `烽火 ${count} 席锁将与原席恢复`;
  test(`${label}，私人邀请、拒绝释放、竞末席、观战与退出`, async () => {
    const seats = Array.from({ length: count }, (_, i) => i);
    const owners = seats.map((i) => offset + i);
    const observer = offset + count;
    const alternate = observer + 1;
    let checkpoint;
    await withApp(async (qa) => {
      const players = await Promise.all(owners.map((id) => qa.login(id)));
      const viewers = await qa.login(observer);
      const swap = await qa.login(alternate);
      const before = qa.requests();
      const host = await qa.request(offset, {
        op: "inviteMany",
        game,
        targets: [owners[1], observer],
      });
      assert.equal(host.status, "ok");
      assert.equal(host.capacity, count);
      const teamId = host.teamId;
      assert.equal(host.team.mode, "friends");
      const [keep, decline] = host.invitations;
      const mixed = await qa.request(offset, { op: "recruit", teamId });
      assert.equal(mixed.team.publicSlots, count - 3);
      assert.equal(
        (await qa.request(observer, { op: "decline", inviteId: decline.inviteId })).status,
        "ok",
      );
      assert.equal((await qa.request(offset, { op: "mine" })).team.publicSlots, count - 2);
      assert.notEqual(
        (await qa.request(observer, { op: "join", inviteId: decline.inviteId })).status,
        "ok",
      );
      const opened = await qa.request(offset, { op: "openWatch", teamId, game });
      assert.equal(opened.team?.watchable, true);
      const peers = [];
      const join = (id) => qa.request(id, { op: "publicJoin", teamId, game });
      for (const i of seats) {
        let invite = host;
        if (i === 1) invite = await qa.request(owners[i], { op: "join", inviteId: keep.inviteId });
        else if (i === count - 1) {
          const race = await Promise.all([owners[i], alternate].map(join));
          assert.equal(race.filter((r) => r.status === "ok").length, 1);
          if (race[1].status === "ok") {
            owners[i] = alternate;
            players[i] = swap;
          }
          invite = race.find((r) => r.status === "ok");
        } else if (i > 1) invite = await join(owners[i]);
        assert.equal(invite.status, "ok");
        assert.equal(invite.members, i + 1);
        const peer = await connect(players[i], legacy && i === 0 ? "six" : "seven");
        assert.equal(await qa.restore(players[i], invite.link), true);
        const room = await sync(peer);
        assert.equal(room.self, i);
        assert.equal(room.phase, "waiting");
        peers.push(peer);
      }
      for (const catalog of legacy ? ["four"] : ["four", "six"]) {
        await assert.rejects(connect(players[0], catalog, { takeover: true }), /原席/);
        assert.equal(peers[0].connected, true);
      }
      const extra = await qa.request(offset + count, { op: "publicJoin", teamId, game });
      assert.notEqual(extra.status, "ok");
      for (const i of seats) {
        const room = await sync(peers[i]);
        const reply = await submit(peers[i], room, "ready", {
          readyEpoch: room.readyEpoch,
          ready: true,
        });
        assert.equal(reply.room.phase, i === count - 1 ? "playing" : "waiting");
      }
      const opening = await sync(peers[0]);
      assert.equal(opening.frame.game, game);
      assert.equal(opening.frame.seats.length, count);
      assert.equal(opening.frame.view.stage, legacy ? "turn" : "lord");
      const list = await qa.request(observer, { op: "watchList", game });
      const row = list.spectating.find((r) => r.teamId === teamId);
      assert.equal(row?.count, count);
      const ticket = await qa.request(observer, { op: "watch", game, teamId, watchRef: row.ref });
      assert.equal(ticket.status, "ok");
      // 旧页无法使用新桌凭据。切回新页后，本人仍可凭同一条链接合法进入。
      const old = await connect(viewers, legacy ? "four" : "six");
      assert.equal(await qa.restore(viewers, ticket.link), false);
      assert.equal((await old.sync()).watch, undefined);
      old.disconnect();
      const watch = await connect(viewers, legacy ? "six" : "seven");
      assert.equal(await qa.restore(viewers, ticket.link), true);
      const publicView = (await watch.sync()).watch.packet;
      assert.equal(publicView.frame.view.self, null);
      if (!legacy)
        assert.equal(publicView.frame.view.players.filter((p) => p.role !== null).length, 1);
      assert.doesNotMatch(
        JSON.stringify(publicView),
        /"(?:hand|candidates|selected|gameId|baseVersion|roomId|lineup|actions|id)":/,
      );
      if (legacy) {
        for (const peer of peers) await submit(peer, await sync(peer), "leave");
        assert.equal(qa.requests(), before);
        return;
      }
      const select = (i) => pickHero(peers[i]);
      const lord = opening.frame.view.lord;
      await select(lord);
      const index = lord === count - 1 ? count - 2 : count - 1;
      const locked = await select(index);
      assert.ok(locked.room.frame.view.self.selected);
      assert.equal((await peers[index].send(locked.command)).ok, true);
      checkpoint = {
        index,
        gameId: opening.gameId,
        teamId,
        selected: locked.room.frame.view.self.selected,
        version: locked.room.stateVersion,
        deadline: locked.room.frame.clock.deadline,
        receipt: locked.command.actionId,
      };
      assert.equal(qa.requests(), before);
      watch.disconnect();
      const stale = await connect(viewers, "six", { invitationIntent: undefined });
      assert.equal((await stale.sync()).watch, undefined);
      stale.disconnect();
      const resumed = await connect(viewers, "seven", { invitationIntent: undefined });
      assert.equal((await resumed.sync()).watch.packet.frame.view.self, null);
    });
    if (legacy) return;
    await withApp(async (qa) => {
      const c = checkpoint;
      const peers = await Promise.all(
        seats.map(async (i) =>
          connect(await qa.login(owners[i]), "seven", i === c.index ? { receipt: c.receipt } : {}),
        ),
      );
      const restored = await peers[c.index].sync();
      assert.equal(restored.receipt, "confirmed");
      assert.equal(restored.room.roomId, c.teamId);
      assert.equal(restored.room.gameId, c.gameId);
      assert.equal(restored.room.self, c.index);
      assert.equal(restored.room.frame.view.self.selected, c.selected);
      assert.equal(restored.room.stateVersion, c.version);
      assert.equal(restored.room.frame.clock.deadline, c.deadline);
      const before = qa.requests();
      for (const peer of peers) {
        const room = await sync(peer);
        await submit(peer, room, "leave");
        assert.equal(await sync(peer), null);
      }
      assert.equal(qa.requests(), before);
      assert.equal((await qa.request(offset, { op: "panel" })).playing, 0);
      if (!storage) assert.equal(records.size, 0);
    });
    await withApp(async (qa) => {
      const panel = await qa.request(offset, { op: "panel" });
      assert.deepEqual([panel.playing, panel.waiting], [0, 0]);
      for (const player of owners)
        assert.equal((await qa.request(player, { op: "mine" })).status, "no_room");
      assert.equal(qa.requests(), 0);
    });
  });
}

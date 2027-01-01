import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { loadClub, loadRooms, vueUrl } from "./check-entries.mjs";
import { d1, harness, mj, slots, web } from "./check-support.mjs";
import { mountFour } from "./mount-four.mjs";

const x1 = await import("@odysseia/xiangqi");
const { freePlan } = await import("../free-v2-01/free-private.mjs");
const engines = {
  d1: d1.doudizhuEngine,
  x1: x1.xiangqi,
  m1: mj.standardEngine,
  m2: mj.sichuanEngine,
};
const db = { load: async () => [], receipt: async () => null, save: async () => {} };
const { app, offers } = await mountFour({
  freePlan,
  installed: { d1, x1, m1: mj, m2: mj },
  loadFreeEngine: async (game) => engines[game],
  config: { mode: "test", host: "127.0.0.1", oauth: { mode: "isolated" } },
  services: { rooms: db, auth: {} },
  bridge: { kind: "fixture" },
  buildServer: (_c, _s, _b, _l, _old, factory) =>
    factory(
      db,
      () => 100,
      async () => true,
    ),
});
await app.start();
// 只替换组件、传输和身份入口，实际运行入口注入、客户端会话、共服及各玩法装配。
const mocks = {
  "socket.io":
    "export class Server{constructor(){globalThis.testIO=this}use(f){this.auth=f}on(name,f){this[name]=f}disconnectSockets(){}engine={close(){}}}",
  "./rooms.js": "export const hash=()=>'',PrivateRooms=null",
  // 仅替换需要浏览器的挂载入口，组合函数沿用网页实际安装的 Vue。
  vue: `export * from "${vueUrl()}"; export const createApp=()=>({provide(k,f){this.session=f},mount(){}})`,
  "socket.io-client": "export const io=()=>globalThis.makeSocket()",
  "@odysseia/core/room": "export const roomEvents={state:'state',command:'command'}",
  "./gateway.js":
    "export const gateway={},csrf=async()=>({headers:{}});export class Unavailable extends Error{}",
  "./play.js": "export const command=null,present=null,invitationUrl=null",
  "./App.vue": "export default {}",
  "./entry.css": "export default null",
};
registerHooks({
  resolve(name, context, next) {
    if (!Object.hasOwn(mocks, name)) return next(name, context);
    return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(mocks[name]) };
  },
});
const pending = [];
globalThis.window = { setTimeout, clearTimeout };
let client;
globalThis.makeSocket = () =>
  (client = {
    on(name, f) {
      this[name + "Event"] = f;
    },
    connect() {
      this.connected = true;
      this.connectEvent();
    },
    disconnect() {
      this.connected = false;
    },
    removeAllListeners() {
      return this;
    },
    timeout() {
      return this;
    },
    emit(name, input, ack) {
      assert.equal(name, "command");
      pending.push({ input, ack });
    },
  });
const { mountFourClub, mountFreeClub } = await loadClub();
const club = mountFourClub();
assert.throws(() => mountFreeClub("four"));
const session = (entry = club, original = false) => entry.session(() => {}, original);
// 页面仍有完整身份，握手只能恢复原席。通过实际授权分支和命令回调验证范围。
const { mountRooms } = await loadRooms();
const h = harness({ game: "x1", count: 2 }, x1);
const state = x1.xiangqi.init(
  { gameId: crypto.randomUUID(), ruleVersion: "X1", clock: "standard" },
  { now: 0, random: () => 0 },
).state;
const seat = h.seed(state, 0).members[0];
const runtime = await h.open();
const identity = { discordId: "fixture", displayName: "合成席" };
const granted = { ok: true, identity };
const hooks = {};
let full = false;
mountRooms(
  {
    addHook: (name, f) => {
      hooks[name] = f;
    },
    parseCookie: () => ({ od_session: "a".repeat(43) }),
  },
  { mode: "test", host: "127.0.0.1", oauth: { mode: "isolated" } },
  {
    rooms: h.db,
    auth: {
      read: async () => ({
        accountId: seat.id,
        discordId: identity.discordId,
        idleUntil: Date.now() + 30_000,
        expiresAt: Date.now() + 60_000,
      }),
    },
  },
  {
    kind: "fixture",
    session: async () => (full ? granted : { ok: false, code: "ROLE_REQUIRED" }),
    originalSeat: async () => ({ decision: granted }),
  },
  undefined,
  () => ({
    ...runtime,
    start: async () => {},
    command: async (p, input, current) => ({
      ...(await runtime.command(p, input, current)),
      offers,
    }),
  }),
).initialize(() => true);
await hooks.onReady();
async function link() {
  const socket = {
    connected: true,
    request: { headers: {} },
    handshake: { auth: { takeover: true } },
    on(name, f) {
      this[name + "Event"] = f;
    },
    emit() {},
    disconnect() {
      this.connected = false;
    },
  };
  await new Promise((resolve, reject) =>
    testIO.auth(socket, (err) => (err ? reject(err) : resolve())),
  );
  testIO.connection(socket);
  return (input) => new Promise((resolve) => socket.commandEvent(input, resolve));
}
const limited = await link();
const limitedReply = await limited({ type: "sync" });
assert.deepEqual(Object.keys(limitedReply).sort(), ["ok", "room", "scope"]);
assert.equal(limitedReply.scope, "original");
for (const type of ["again", "create", "ready"])
  assert.deepEqual(await limited({ type }), { ok: false, code: "UNAUTHORIZED" });
const downgraded = session();
await downgraded.start();
client.stateEvent(limitedReply.room);
assert.equal(downgraded.room.value, null);
pending.shift().ack(null, structuredClone(limitedReply));
assert.equal(downgraded.scope.value, "original");
assert.deepEqual(downgraded.offers.value, []);
assert.equal(downgraded.room.value.phase, "playing");
const finished = {
  ...limitedReply.room,
  phase: "finished",
  version: limitedReply.room.version + 1,
  summary: "本局结束",
};
delete finished.frame;
delete finished.stateVersion;
client.stateEvent(finished);
assert.equal(downgraded.room.value.phase, "finished");
downgraded.sendFree({ type: "again", roomId: finished.roomId, gameId: finished.gameId });
assert.equal(await downgraded.openFree(web.createFree(offers, offers[0])), "declined");
assert.equal(pending.length, 0);
assert.equal(downgraded.scope.value, "original");
downgraded.stop();
full = true;
const normal = await link();
const normalReply = await normal({ type: "sync" });
assert.equal(normalReply.scope, "full");
assert.deepEqual(normalReply.offers, offers);
const changed = session();
await changed.start();
pending.shift().ack(null, limitedReply);
changed.sendFree({ type: "sync" });
pending.shift().ack(null, normalReply);
assert.equal(changed.offline.value, true);
assert.equal(changed.room.value, null);
assert.equal(changed.scope.value, null);
assert.deepEqual(changed.offers.value, []);
await changed.start();
pending.shift().ack(null, normalReply);
assert.equal(changed.scope.value, "full");
assert.deepEqual(changed.offers.value, offers);
changed.stop();
const pageLimited = session(club, true);
await pageLimited.start();
pending.shift().ack(null, normalReply);
assert.equal(pageLimited.scope.value, "original");
assert.deepEqual(pageLimited.offers.value, []);
pageLimited.stop();
const earlyEnd = session();
await earlyEnd.start();
client.stateEvent(finished);
assert.equal(earlyEnd.room.value, null);
pending.shift().ack(null, limitedReply);
assert.equal(earlyEnd.scope.value, "original");
assert.equal(earlyEnd.room.value.phase, "finished");
assert.deepEqual(earlyEnd.offers.value, []);
earlyEnd.stop();
await hooks.preClose();
for (const offer of offers) {
  const c = session(),
    player = slots(2)[0];
  await c.start();
  assert.deepEqual(c.offers.value, []);
  const sync = pending.shift();
  const reply = await app.command(player, sync.input, () => true);
  sync.ack(null, { ...structuredClone(reply), scope: normalReply.scope });
  assert.deepEqual(c.offers.value, offers);
  const request = web.createFree(
    c.offers.value,
    c.offers.value.find((o) => o.game === offer.game),
  );
  for (const change of [{ game: "unknown" }, { preset: "other" }, { mode: "other" }]) {
    assert.equal(await c.openFree({ ...request, ...change }), "declined");
    c.sendFree({ ...request, ...change });
    assert.equal(pending.length, 0);
  }
  const result = c.openFree(request);
  const create = pending.shift();
  const created = await app.command(player, create.input, () => true);
  assert(!("offers" in created));
  create.ack(null, structuredClone(created));
  assert.equal(await result, "opened");
  assert.equal(c.room.value.game, offer.game);
  c.stop();
  assert.deepEqual(c.offers.value, []);
}
const valid = { ok: true, room: null, offers, scope: "full" };
for (const scope of [undefined, "unknown"]) {
  const c = session();
  await c.start();
  pending.shift().ack(null, { ...valid, scope });
  assert.deepEqual(c.offers.value, []);
  assert(c.offline.value);
}
for (const bad of [
  undefined,
  offers.slice(1),
  [offers[0], ...offers.slice(0, 3)],
  [...offers, { game: "other" }],
  [{ ...offers[0], mode: "other" }, ...offers.slice(1)],
]) {
  const c = session();
  await c.start();
  pending.shift().ack(null, { ...valid, offers: bad });
  assert.deepEqual(c.offers.value, []);
  assert(c.offline.value);
}
const c = session();
await c.start();
const old = pending.shift();
c.stop();
await c.start();
old.ack(null, valid);
assert.deepEqual(c.offers.value, []);
pending.shift().ack(null, { ok: false, code: "UNAUTHORIZED", offers });
assert.deepEqual(c.offers.value, []);
const original = session(club, true);
await original.start();
pending.shift().ack(null, valid);
assert.deepEqual(original.offers.value, []);
const single = session(mountFreeClub("x1"));
await single.start();
pending.shift().ack(null, { ok: true, room: null, scope: "full" });
assert.deepEqual(
  single.offers.value.map((o) => o.game),
  ["x1"],
);
assert.equal(
  await single.openFree(
    web.createFree(
      offers,
      offers.find((o) => o.game === "d1"),
    ),
  ),
  "declined",
);
single.stop();
assert.equal(pending.length, 0);
await app.pause();
console.log("四款同步与创建、拒绝异常目录和旧回执、连接降权与原席终局、重新核验及单款入口通过");

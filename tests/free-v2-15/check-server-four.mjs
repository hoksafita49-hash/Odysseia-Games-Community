import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import { slots } from "./check-support.mjs";

// 只在独立测试进程挂钩。真实工程入口、授权分支、房间宿主及游戏源码，内存替换外部边界。
const mocks = {
  "@fastify/cookie": "export default {}",
  fastify:
    "function server(){return globalThis.fakeApp()} server.LogController=class{}; export default server",
  "socket.io":
    "export class Server{constructor(){globalThis.ioTest=this}use(f){this.auth=f}on(k,f){this[k]=f}disconnectSockets(){}engine={close(){}}}",
  "@odysseia/core/room": "export const roomEvents={command:'command',state:'state'}",
  "./rooms.js": "export const hash=key=>key,PrivateRooms=null",
  "./web.js":
    "export const reject=null,registerWeb=(app,_config,_services,_adapter,join)=>{app.join=join;return ()=>true}",
  "./config.js": "export const readConfig=()=>{throw Error('禁止读取配置')}",
  "./services.js": "export const connectServices=()=>{throw Error('禁止连接存储')}",
};
registerHooks({
  resolve(s, c, next) {
    if (Object.hasOwn(mocks, s))
      return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(mocks[s]) };
    for (const name of ["xiangqi", "doudizhu", "mahjong"])
      if (s === "@odysseia/" + name)
        return {
          shortCircuit: true,
          url: new URL("../../games/" + name + "/src/index.ts", import.meta.url).href,
        };
    return next(s, c);
  },
});
globalThis.fakeApp = () => ({
  addHook(k, f) {
    this[k] = f;
  },
  register() {},
  get() {},
  setErrorHandler() {},
  setNotFoundHandler() {},
  parseCookie(cookie) {
    return { od_session: cookie };
  },
});
const { buildFourServer } = await import("@odysseia/server/four");
const { buildServer } = await import("@odysseia/server");
// 从同一个服务端产物加载终检模块。此处只替换存储，不复写失效逻辑。
const { sessionChecks } = await import(
  new URL("./session-checks.js", import.meta.resolve("@odysseia/server"))
);
const checks = sessionChecks();
const local = "127.0.0.1";
const config = Object.freeze({
  host: local,
  port: 3000,
  origin: "http://127.0.0.1:5173",
  mode: "development",
  oauth: Object.freeze({
    mode: "discord-test",
    redirectUri: "http://127.0.0.1:3000/api/v1/auth/discord/callback",
  }),
  database: Object.freeze({ host: local, port: 55531, database: "odysseia_y005_9bbb7b2e" }),
  redis: Object.freeze({ host: local, port: 56531 }),
  createAdapter() {
    assert.fail("禁止二次绑定");
  },
});
let checked = 0,
  closed = 0,
  saved = 0,
  loaded = 0;
const hostCookie = "x".repeat(43);
const guestCookie = "y".repeat(43);
const [player, guest] = slots(2);
const identity = { discordId: "fixture", displayName: player.displayName };
const visitor = { discordId: "guest", displayName: guest.displayName };
let invalidate = false;
const services = {
  rooms: {
    load: async () => {
      loaded++;
      return [];
    },
    receipt: async () => null,
    async save() {
      saved++;
    },
  },
  auth: {
    async read(key) {
      if (invalidate) checks.invalidate(key);
      return {
        accountId: key === guestCookie ? guest.id : player.id,
        discordId: key === guestCookie ? visitor.discordId : identity.discordId,
        idleUntil: Date.now() + 30_000,
        expiresAt: Date.now() + 60_000,
      };
    },
  },
  invitations: {},
  check: async () => {
    checked++;
  },
  close: async () => {
    closed++;
  },
};
const bridge = {
  kind: "discord",
  begin() {},
  finish() {},
  complete() {},
  inspect() {},
  logout() {},
  originalSeat() {},
  session: async () => ({ ok: true, identity }),
};
const injected = () => assert.fail("禁止注入");
assert.throws(() => buildServer(config, services, bridge, undefined, undefined, injected));
await assert.rejects(buildFourServer(config, services, bridge, injected));
for (const bad of [
  { port: 3001 },
  { origin: "http://127.0.0.1:5186" },
  { mode: "test" },
  { database: Object.freeze({ ...config.database, database: "odysseia_dev" }) },
  { database: Object.freeze({ ...config.database, port: 55432 }) },
  { redis: Object.freeze({ ...config.redis, port: 56379 }) },
  { oauth: Object.freeze({ ...config.oauth, mode: "isolated" }) },
])
  await assert.rejects(buildFourServer(Object.freeze({ ...config, ...bad }), services, bridge));
await assert.rejects(buildFourServer(config, services, { ...bridge, kind: "fixture" }));
await assert.rejects(buildFourServer(config, services, { ...bridge, originalSeat: undefined }));
await assert.rejects(buildFourServer(config, { ...services, rooms: undefined }, bridge));
assert.equal(checked, 0);
assert.equal(loaded, 0);
const { app } = await buildFourServer(config, services, bridge);
assert(app, "装配应先交接句柄，实际 Fastify 就绪顺序由 check-ready-four 单独验证");
assert.equal(checked, 1);
assert.equal(loaded, 0);
await app.onReady();
try {
  assert.equal(loaded, 1);
  const feedback = [];
  async function connect(cookie) {
    const peer = {
      connected: true,
      request: { headers: { cookie } },
      handshake: { auth: {} },
      on(k, f) {
        this[`${k}Event`] = f;
      },
      emit(name, view, notice) {
        if (notice !== undefined) feedback.push([cookie === hostCookie, name, view.self, notice]);
      },
      disconnect() {
        this.connected = false;
      },
    };
    await new Promise((resolve, reject) =>
      ioTest.auth(peer, (err) => (err ? reject(err) : resolve())),
    );
    ioTest.connection(peer);
    return (input) => new Promise((resolve) => peer.commandEvent(input, resolve));
  }
  const send = await connect(hostCookie);
  const sync = await send({ type: "sync" });
  assert.equal(sync.scope, "full");
  assert.deepEqual(
    sync.offers.map((o) => o.game),
    ["d1", "x1", "m1", "m2"],
  );
  const request = {
    type: "create",
    game: "x1",
    mode: "free",
    preset: "standard",
    actionId: randomUUID(),
  };
  // 正式认证桥缺少观察器，或存储在终检读取期间使当前摘要失效，都不得建房。
  const denied = { ok: false, code: "UNAUTHORIZED" };
  const create = () => send({ ...request, actionId: randomUUID() });
  assert.deepEqual(await create(), denied);
  services.sessionChecks = checks;
  invalidate = true;
  assert.deepEqual(await create(), denied);
  invalidate = false;
  assert.equal((await send({ type: "sync" })).room, null);
  for (const bad of [
    { factory: "other" },
    { game: "other" },
    { mode: "coins" },
    { preset: "relaxed" },
  ])
    assert.deepEqual(await send({ ...request, ...bad }), { ok: false, code: "BAD_COMMAND" });
  assert.equal(saved, 0);
  const session = bridge.session;
  bridge.session = async () => ({ ok: false, code: "AUTH_UNAVAILABLE" });
  assert.deepEqual(await send(request), { ok: false, code: "AUTH_UNAVAILABLE" });
  assert.equal(saved, 0);
  bridge.session = session;
  const reply = await send(request);
  assert(reply.ok && reply.room.game === "x1" && reply.room.phase === "waiting");
  assert.equal(saved, 1);

  // 房主独自在等候室。模拟之后的身份查询全部受限，准备、读回和取消仍只核本地会话。
  let queries = 0;
  bridge.session = async () => {
    queries++;
    return { ok: false, code: "RATE_LIMITED", retryAfterSeconds: 264 };
  };
  const confirm = (room, ready, submit = send) =>
    submit({
      type: "ready",
      roomId: room.roomId,
      gameId: room.gameId,
      readyEpoch: room.readyEpoch,
      actionId: randomUUID(),
      ready,
    });
  const prepared = await confirm(reply.room, true);
  assert.equal(queries, 0);
  assert.equal(prepared.ok, true);
  assert.equal(prepared.room.phase, "waiting");
  assert.equal(prepared.room.members[0].ready, true);
  const current = await send({ type: "sync" });
  assert.equal(current.room.roomId, reply.room.roomId);
  assert.equal(current.room.members[0].ready, true);
  const cancelled = await confirm(current.room, false);
  assert.equal(cancelled.room.members[0].ready, false);
  assert.equal(saved, 3);
  assert.equal(queries, 0);
  invalidate = true;
  assert.deepEqual(await confirm(cancelled.room, true), denied);
  assert.equal(saved, 3);
  assert.equal(queries, 0);
  invalidate = false;

  // 同一房间走正式绑定。非房主末席先核本人，只有本人可以得到等待秒数。
  const calls = [];
  let blocked, revoked;
  bridge.session = async ({ cookie }) => {
    const user = cookie === guestCookie ? visitor : identity;
    calls.push(user);
    if (user === revoked) return { ok: false, code: "ROLE_REQUIRED" };
    return user === blocked
      ? { ok: false, code: "RATE_LIMITED", retryAfterSeconds: 264 }
      : { ok: true, identity: user };
  };
  const second = await connect(guestCookie);
  const digest = createHash("sha256").update(current.room.locator).digest("hex");
  assert.equal(await app.join(digest, guestCookie, visitor), true);
  const full = (await send({ type: "sync" })).room;
  assert.equal(full.members.length, 2);
  assert.notEqual(full.readyEpoch, current.room.readyEpoch);
  assert.deepEqual(calls.splice(0), [visitor]);
  assert.equal((await confirm(full, true)).ok, true);
  assert.deepEqual(calls, []);
  const before = saved;
  const last = () => confirm(full, true, second);
  blocked = visitor;
  assert.deepEqual(await last(), { ok: false, code: "RATE_LIMITED", retryAfterSeconds: 264 });
  assert.deepEqual(calls.splice(0), [visitor]);
  blocked = identity;
  assert.deepEqual(await last(), { ok: false, code: "ROOM_UNAVAILABLE" });
  assert.deepEqual(calls.splice(0), [visitor, identity]);
  assert.equal(saved, before);
  const after = (await send({ type: "sync" })).room;
  // 两次均只给房主同一条通用提示。旁席收不到个人原因、身份和等待秒数。
  assert.deepEqual(feedback, [
    [true, "state", 0, "START_PENDING"],
    [true, "state", 0, "START_PENDING"],
  ]);
  assert.equal(after.roomId, full.roomId);
  assert.deepEqual(
    after.members.map((m) => m.ready),
    [true, false],
  );
  // 已明确撤组须撤销准备，不能在恢复资格后靠另一人的点击直接开局。
  blocked = undefined;
  revoked = identity;
  assert.deepEqual(await last(), { ok: false, code: "ROOM_UNAVAILABLE" });
  assert.deepEqual(calls.splice(0), [visitor, identity]);
  assert.equal(saved, before + 1);
  revoked = undefined;
  const reset = (await send({ type: "sync" })).room;
  assert.equal(
    reset.members.every((m) => !m.ready),
    true,
  );
  assert.notEqual(reset.readyEpoch, full.readyEpoch);
  assert.deepEqual(await last(), { ok: false, code: "STALE" });
  assert.equal((await confirm(reset, true)).room.phase, "waiting");
  assert.deepEqual(calls, []);
  const opened = await confirm(reset, true, second);
  assert.equal(opened.room.phase, "playing");
  assert.equal(opened.room.self, 1);
  assert.deepEqual(calls, [visitor, identity]);
  assert.equal(saved, before + 3);
} finally {
  await app.preClose();
  await app.onClose();
}
assert.equal(closed, 1);
console.log("四桌专用入口、原工厂限制、专库及认证拒绝、固定目录、创建及回收通过");

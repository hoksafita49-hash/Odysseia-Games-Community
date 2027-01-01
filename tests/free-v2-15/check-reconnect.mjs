import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { afterEach, test } from "node:test";
import { loadLive } from "./check-entries.mjs";

const mocks = {
  "socket.io-client": "export const io=options=>globalThis.fixture.io(options)",
  "@odysseia/core/room": "export const roomEvents={command:'command',state:'state'}",
  "./gateway.js":
    "export class Unavailable extends Error{};export const csrf=s=>globalThis.fixture.csrf(s);export const gateway={session:async()=>globalThis.fixture.renewals++}",
  "./play.js": "export const command=null,present=null,invitationUrl=null",
};
registerHooks({
  resolve(s, ctx, next) {
    if (Object.hasOwn(mocks, s))
      return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(mocks[s]) };
    if (s.startsWith(".") && s.endsWith(".js") && ctx.parentURL.endsWith(".ts"))
      return { shortCircuit: true, url: new URL(s.slice(0, -3) + ".ts", ctx.parentURL).href };
    return next(s, ctx);
  },
});
const { useRoom } = await loadLive();
afterEach(() => assert.equal(globalThis.fixture.renewals, 0, "只读同步和短断恢复不得延长登录"));
const offers = ["d1", "x1", "m1", "m2"].map((game) => ({
  game,
  mode: "free",
  preset: "standard",
  label: "标准",
}));
const room = {
  roomId: "r",
  gameId: "g",
  mode: "free",
  game: "x1",
  epoch: 4,
  host: 0,
  self: 1,
  readyEpoch: 1,
  members: [0, 1].map((seat) => ({
    seat,
    online: true,
    displayName: String(seat),
    ready: false,
    reconnectUntil: null,
  })),
  phase: "playing",
  stateVersion: 10,
  version: 12,
  timing: "标准",
  frame: {
    game: "x1",
    epoch: 4,
    clock: { now: 0, deadline: 20000, version: 10 },
    view: {
      gameId: "g",
      seat: 1,
      viewerSeat: 1,
      red: 1,
      turn: "red",
      busy: false,
      seconds: 20,
      board: Array(90).fill(null),
      line: [],
      check: false,
      result: null,
      clocks: { red: 20000, black: 20000 },
    },
  },
};
const sync = { ok: true, room, offers, scope: "full" };
const action = {
  type: "act",
  roomId: "r",
  gameId: "g",
  expectedVersion: 10,
  actionId: "a",
  action: { type: "resign" },
};

async function setup(game = "four", scope = "full", initial = room, occupied = false) {
  let now = 0;
  const timers = new Map(),
    sockets = [],
    calls = [];
  globalThis.performance = { now: () => now };
  globalThis.window = {
    setTimeout(fn, ms) {
      timers.set(fn, now + ms);
      return fn;
    },
    clearTimeout(fn) {
      timers.delete(fn);
    },
  };
  globalThis.fixture = {
    renewals: 0,
    rechecks: 0,
    async csrf(signal) {
      calls.push(signal);
      return { headers: { "X-CSRF-Token": String(calls.length) } };
    },
    io(options) {
      const takeover = occupied && sockets.length === 1;
      assert.deepEqual(options.auth, {
        csrfToken: String(calls.length),
        ...(takeover ? { takeover: true } : {}),
      });
      assert.equal(options.reconnection, false);
      const handlers = {},
        commands = [],
        replies = [];
      const client = {
        handlers,
        commands,
        replies,
        connected: true,
        on(k, f) {
          handlers[k] = f;
        },
        connect() {
          if (occupied && sockets.length === 1) handlers.connect_error(Error("原席已在其他端连接"));
          else handlers.connect();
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
        emit(_, input, ack) {
          commands.push(input);
          replies.push(ack);
        },
      };
      sockets.push(client);
      return client;
    },
  };
  async function advance(ms) {
    now += ms;
    for (const [fn, at] of [...timers]) if (at <= now && timers.delete(fn)) fn();
    await Promise.resolve();
    await Promise.resolve();
  }
  const live = useRoom(() => fixture.rechecks++, false, game);
  await live.start();
  if (occupied) {
    assert(live.conflict.value);
    await advance(1000);
    assert.equal(sockets.length, 1);
    await live.takeover();
    assert.equal(sockets.length, 2);
    assert(!live.conflict.value);
  }
  const first = sockets.at(-1);
  first.replies[0](null, { ...sync, scope, room: initial });
  assert.equal(live.room.value?.phase, "playing");
  return { live, first, sockets, advance, calls, timers };
}
test("连续短断按两档抖动恢复，仍按实际断网时长扣钟且不自动重发", async (t) => {
  for (const [sample, waits] of [
    [0, [1000, 2500]],
    [0.5, [950, 2375]],
    [0.99999, [900, 2250]],
  ]) {
    const { first, sockets, advance, live, calls, timers } = await setup();
    const jitter = t.mock.method(Math, "random", () => sample);
    let elapsed = 0;
    let socket = first;
    for (const delay of waits) {
      socket.handlers.disconnect("transport close");
      assert.deepEqual([...timers.values()], [elapsed + delay]);
      const previous = calls.length;
      await advance(delay - 1);
      assert.equal(calls.length, previous);
      await advance(1);
      elapsed += delay;
      assert.equal(calls.length, previous + 1);
      socket = sockets.at(-1);
      assert.deepEqual(socket.commands, [{ type: "sync" }]);
      socket.replies[0](null, sync);
      assert.equal(live.room.value.frame.view.clocks.red, 20000 - elapsed);
    }
    socket.handlers.disconnect("transport close");
    assert.equal(timers.size, 0);
    jitter.mock.restore();
    live.stop();
  }
});
test("三次分散短断均只同步原席，随后持续断网仍止于两档", async (t) => {
  t.mock.method(Math, "random", () => 0);
  const { sockets, advance, live, calls, timers } = await setup();
  const waits = [];
  for (let i = 0; i < 3; i++) {
    if (i) await advance(3500);
    sockets[i].handlers.disconnect("transport close");
    assert.equal(timers.size, 1, `第 ${i + 1} 次分散短断应安排同步`);
    const [at] = timers.values();
    const delay = at - performance.now();
    waits.push(delay);
    await advance(delay - 1);
    assert.equal(calls.length, i + 1);
    await advance(1);
    assert.equal(sockets.length, i + 2);
    const next = sockets[i + 1];
    assert.deepEqual(next.commands, [{ type: "sync" }]);
    next.replies[0](null, sync);
    assert.equal(live.room.value.frame.view.clocks.red, 20000 - performance.now());
    assert.equal(timers.size, 0);
  }
  assert.deepEqual(waits, [1000, 1000, 1000]);
  await advance(3500);
  fixture.csrf = async (signal) => {
    calls.push(signal);
    throw new TypeError("Failed to fetch");
  };
  sockets[3].handlers.disconnect("transport error");
  await advance(1000);
  assert.equal(calls.length, 5);
  await advance(2500);
  assert.equal(calls.length, 6);
  assert.equal(timers.size, 0);
  await advance(30000);
  assert.equal(calls.length, 6);
  assert.equal(sockets.length, 4);
  assert(live.offline.value && !live.pending.value && !live.room.value);
});
test("握手等待和先到推送不计入稳定期，原席同步后差 1ms 仍用下一档", async (t) => {
  t.mock.method(Math, "random", () => 0);
  const { first, sockets, advance, timers } = await setup();
  first.handlers.disconnect("transport close");
  await advance(1000);
  sockets[1].handlers.state(room);
  await advance(3500);
  sockets[1].replies[0](null, sync);
  await advance(3499);
  sockets[1].handlers.disconnect("ping timeout");
  assert.deepEqual([...timers.values()], [performance.now() + 2500]);
  await advance(2500);
  sockets[2].replies[0](null, sync);
  await advance(3499);
  sockets[2].handlers.disconnect("transport close");
  assert.equal(timers.size, 0);
});
test("原窗余量不足一档时，不能靠提前抖动重新打开操作窗", async (t) => {
  t.mock.method(Math, "random", () => 0.99999);
  const { first, advance, calls, timers, live } = await setup();
  await advance(19000);
  first.handlers.disconnect("transport close");
  assert.equal(timers.size, 0);
  await advance(1001);
  assert.equal(calls.length, 1);
  assert.equal(live.room.value, null);
});
test("手动接管成功后短断只同步，不再次接管或重置棋钟", async (t) => {
  t.mock.method(Math, "random", () => 0);
  const { first, sockets, advance, live } = await setup("four", "full", room, true);
  first.handlers.disconnect("transport close");
  assert.equal(live.room.value, null);
  await advance(999);
  assert.equal(sockets.length, 2);
  await advance(1);
  assert.equal(sockets.length, 3);
  assert.deepEqual(sockets[2].commands, [{ type: "sync" }]);
  sockets[2].replies[0](null, sync);
  assert.equal(live.room.value.frame.view.clocks.red, 19000);
  sockets[2].handlers.disconnect("io server disconnect");
  await advance(30000);
  assert.equal(sockets.length, 3);
  assert.equal(live.room.value, null);
});
test("接管后原席若已被占用，必须重新选择，受限资格也不自动重试", async () => {
  for (const scope of ["full", "original"]) {
    const { first, sockets, advance, live } = await setup("four", scope, room, true);
    first.handlers.disconnect("transport close");
    await advance(1000);
    if (scope === "full") {
      assert.equal(sockets.length, 3);
      sockets[2].handlers.connect_error(Error("原席已在其他端连接"));
    }
    await advance(30000);
    assert.equal(live.conflict.value, scope === "full");
    assert.equal(live.room.value, null);
    assert.equal(sockets.length, scope === "full" ? 3 : 2);
    live.stop();
  }
});
test("普通掉线刷新凭据且只同步，原棋钟不能延长", async (t) => {
  t.mock.method(Math, "random", () => 0);
  const { first, sockets, advance, live, calls } = await setup();
  first.handlers.disconnect("transport close");
  assert.equal(live.room.value, null);
  await advance(999);
  assert.equal(sockets.length, 1);
  await advance(1);
  assert.equal(sockets.length, 2);
  assert.equal(calls.length, 2);
  const second = sockets[1];
  assert.deepEqual(second.commands, [{ type: "sync" }]);
  first.handlers.disconnect("io server disconnect");
  second.handlers.state(room);
  await advance(1000);
  second.replies[0](null, sync);
  assert.equal(live.room.value.frame.view.clocks.red, 18000);
  await advance(18001);
  live.sendFree(action);
  assert.equal(second.commands.length, 1);
});
test("手动、卸载和过时回调取消重试", async () => {
  for (const manual of [false, true]) {
    const { live, first, sockets, advance, timers } = await setup();
    first.handlers.disconnect("ping timeout");
    const [old] = timers.keys();
    assert(old);
    if (manual) await live.start();
    else live.stop();
    old();
    await advance(5000);
    assert.equal(sockets.length, manual ? 2 : 1);
  }
});
test("受限、单款、未决写入、服务端关闭和明确拒绝均不续接", async () => {
  for (const mode of ["original", "single", "pending", "server", "refused", "sync"]) {
    const { live, first, advance, sockets } = await setup(
      mode === "single" ? "x1" : "four",
      mode === "original" ? "original" : "full",
    );
    if (mode === "pending" || mode === "refused") live.sendFree(action);
    if (mode === "refused") first.replies[1](null, { ok: false, code: "BAD_COMMAND" });
    if (mode === "sync") live.sendFree({ type: "sync" });
    first.handlers.disconnect(mode === "server" ? "io server disconnect" : "transport error");
    await advance(30000);
    assert.equal(sockets.length, 1, mode);
    if (mode === "pending") assert(live.uncertain.value);
  }
});
const finished = { ...room, phase: "finished", version: 13, readyEpoch: 2, summary: "对局结束" };
test("成员限流后仅凭服务端确认的在局原席续接，不开放大厅或新局", async () => {
  const { live, first, advance, sockets } = await setup();
  first.handlers.disconnect("transport close");
  await advance(1000);
  const next = sockets[1];
  next.handlers.state(room);
  assert.equal(live.room.value, null);
  next.replies[0](null, { ok: true, scope: "original", room });
  assert.equal(live.scope.value, "original");
  assert.equal(live.offline.value, false);
  assert.deepEqual(live.offers.value, []);
  assert.equal(live.room.value.frame.view.clocks.red, 19000);
  live.sendFree({ type: "create", game: "x1", mode: "free", preset: "standard", actionId: "c" });
  live.sendFree({
    type: "ready",
    actionId: "r",
    roomId: "r",
    gameId: null,
    ready: true,
    readyEpoch: 1,
  });
  live.sendFree({ ...action, gameId: "other", actionId: "other" });
  live.sendFree(action);
  assert.deepEqual(next.commands, [{ type: "sync" }, action]);
  next.replies[1](null, { ok: true, room: finished });
  assert.equal(live.room.value.phase, "finished");
  live.sendFree({ type: "again", roomId: "r", gameId: "g", readyEpoch: 2, actionId: "b" });
  assert.equal(next.commands.length, 2);
  assert.equal(fixture.rechecks, 0);
});
test("受限同步拒绝空房、换席、换局、旧版和终局，不提前复核成员", async () => {
  for (const invalid of [
    null,
    { ...room, self: 0 },
    { ...room, gameId: "other" },
    { ...room, epoch: 5 },
    { ...room, version: 11 },
    { ...room, stateVersion: 9 },
    finished,
  ]) {
    for (const early of [false, true]) {
      const { live, first, advance, sockets } = await setup();
      first.handlers.disconnect("transport error");
      await advance(1000);
      const next = sockets[1];
      if (early) next.handlers.state(invalid);
      next.replies[0](null, { ok: true, scope: "original", room: early ? room : invalid });
      await advance(30000);
      assert.equal(live.room.value, null);
      assert.equal(live.offline.value, true);
      assert.equal(fixture.rechecks, 0);
      assert.equal(sockets.length, 2);
      assert.deepEqual(next.commands, [{ type: "sync" }]);
    }
  }
});
test("换席、冲突与拒绝不展示旧局或继续尝试", async () => {
  for (const reply of [
    { ...sync, room: { ...room, roomId: "other" } },
    { ok: false, code: "RATE_LIMITED" },
    null,
  ]) {
    const { live, first, advance, sockets } = await setup();
    first.handlers.disconnect("transport error");
    await advance(1000);
    if (reply) sockets[1].replies[0](null, reply);
    else sockets[1].handlers.connect_error(Error("原席已在其他端连接"));
    await advance(30000);
    assert.equal(live.room.value, null);
    assert.equal(sockets.length, 2);
    assert.equal(live.conflict.value, !reply);
  }
});
test("未稳定的连续掉线最多自动两次，仍可手动同步", async () => {
  const { live, first, advance, sockets } = await setup();
  first.handlers.disconnect("transport close");
  await advance(1000);
  sockets[1].replies[0](null, sync);
  sockets[1].handlers.disconnect("transport close");
  await advance(2500);
  sockets[2].replies[0](null, sync);
  sockets[2].handlers.disconnect("transport close");
  await advance(30000);
  assert.equal(sockets.length, 3);
  await live.start();
  assert.equal(sockets.length, 4);
});
test("自动获取凭据时卸载或手动同步，旧响应不能创建连接", async () => {
  for (const manual of [false, true]) {
    const { live, first, sockets, advance, calls } = await setup();
    const saved = fixture.csrf,
      hold = Promise.withResolvers();
    fixture.csrf = (signal) => {
      calls.push(signal);
      return hold.promise;
    };
    first.handlers.disconnect("transport error");
    await advance(1000);
    fixture.csrf = saved;
    if (manual) await live.start();
    else live.stop();
    assert(calls[1].aborted);
    hold.resolve({ headers: { "X-CSRF-Token": "old" } });
    await advance(1);
    assert.equal(sockets.length, manual ? 2 : 1);
  }
});
test("换局推送先到、旧回执迟到或握手失败均停止", async () => {
  for (const kind of ["other", "late", "failure"]) {
    const { live, first, advance, sockets } = await setup();
    first.handlers.disconnect("transport close");
    await advance(1000);
    const old = sockets[1];
    if (kind === "other") old.handlers.state({ ...room, gameId: "other" });
    if (kind === "late") await live.start();
    if (kind === "failure") old.handlers.connect_error(Error("websocket error"));
    old.replies[0](null, sync);
    await advance(30000);
    assert.equal(live.room.value, null);
    assert.equal(sockets.length, kind === "late" ? 3 : 2);
    live.stop();
  }
});
test("首个同步尚未完成时，先推状态不能授权自动连接", async () => {
  const { live, advance, sockets } = await setup();
  await live.start();
  sockets[1].handlers.state(room);
  sockets[1].handlers.disconnect("transport close");
  await advance(30000);
  assert.equal(sockets.length, 2);
  assert.equal(live.room.value, null);
});
for (const game of ["d1", "m1", "m2"])
  test(game + " 仅恢复新投影，同窗扣除断网时间", async () => {
    const view = {
      gameId: "g",
      version: 10,
      viewerSeat: 1,
      seconds: 20,
      ...(game === "d1"
        ? { self: { seat: 1 } }
        : { variant: game === "m1" ? "大众麻将" : "四川麻将", mine: {} }),
    };
    const table = { ...room, game, frame: { ...room.frame, game, view } };
    const { first, sockets, advance, live } = await setup("four", "full", table);
    first.handlers.disconnect("transport close");
    await advance(1000);
    sockets[1].replies[0](null, { ...sync, room: structuredClone(table) });
    assert.equal(live.room.value.frame.view.seconds, 19);
    assert.equal(live.room.value.frame.clock.now, 1000);
    assert.deepEqual(sockets[1].commands, [{ type: "sync" }]);
    live.stop();
  });
test("连续离线 2400ms，首档网络失败后第二档仅同步原局", async (t) => {
  t.mock.method(Math, "random", () => 0);
  const { first, sockets, live, advance, calls, timers } = await setup();
  const online = fixture.csrf;
  fixture.csrf = async (signal) => {
    calls.push(signal);
    throw new TypeError("Failed to fetch");
  };
  first.handlers.disconnect("transport close");
  const [old] = timers.keys();
  await advance(1000);
  assert.equal(calls.length, 2);
  assert.equal(timers.size, 1);
  await advance(1400);
  fixture.csrf = online;
  old();
  await advance(1099);
  assert.equal(sockets.length, 1);
  await advance(1);
  assert.equal(calls.length, 3);
  assert.equal(sockets.length, 2);
  assert.deepEqual(sockets[1].commands, [{ type: "sync" }]);
  sockets[1].replies[0](null, sync);
  assert.equal(live.room.value.frame.view.clocks.red, 16500);
  sockets[1].handlers.disconnect("transport close");
  await advance(30000);
  assert.equal(calls.length, 3);
});
for (const mode of ["offline", "stop", "manual", "expired", "refusal", "rate", "abort"]) {
  test("短断第二档边界 " + mode, async () => {
    const { first, sockets, live, advance, calls, timers } = await setup();
    const online = fixture.csrf;
    const { Unavailable } = await import("./gateway.js");
    const network = new TypeError("Failed to fetch");
    const failure =
      mode === "rate"
        ? Object.assign(new Unavailable(), { retryAt: Date.now() + 60000 })
        : mode === "refusal"
          ? Error("未授权")
          : mode === "abort"
            ? new DOMException("取消", "AbortError")
            : network;
    fixture.csrf = async (signal) => {
      calls.push(signal);
      throw failure;
    };
    first.handlers.disconnect("transport error");
    await advance(1000);
    assert.equal(timers.size, failure === network ? 1 : 0);
    if (mode === "stop") live.stop();
    if (mode === "manual") {
      fixture.csrf = online;
      await live.start();
    }
    if (mode === "offline") await advance(2500);
    await advance(30000);
    assert.equal(calls.length, mode === "offline" || mode === "manual" ? 3 : 2);
    assert.equal(sockets.length, mode === "manual" ? 2 : 1);
    assert.equal(timers.size, 0);
    live.stop();
  });
}
test("短断等待握手时原窗已过期，不再发同步", async () => {
  const { first, advance, sockets, live } = await setup();
  const io = fixture.io;
  fixture.io = (opts) => ({ ...io(opts), connect() {} });
  first.handlers.disconnect("transport close");
  await advance(1000);
  await advance(19000);
  sockets[1].handlers.connect();
  assert.deepEqual(sockets[1].commands, []);
  assert(live.offline.value && !live.pending.value);
});

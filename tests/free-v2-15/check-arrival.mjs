import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { registerHooks } from "node:module";
import test from "node:test";
import { roomEvents } from "@odysseia/core/room";
import * as x1 from "@odysseia/xiangqi";
import { loadRooms } from "./check-entries.mjs";
import { d1, harness, mj, slots } from "./check-support.mjs";

// 复用内存日志与合成身份，仅截获传输并跳过未使用的旧房型。实测网关、房间队列和四款引擎。
const socket = `export class Server {
  constructor(){globalThis.testIO = this}
  use(f){this.auth=f}
  on(name,f){this[name]=f}
  disconnectSockets(){}
  engine={close(){}}
}`;
const hook = registerHooks({
  resolve(name, ctx, next) {
    if (name === "./rooms.js")
      return {
        shortCircuit: true,
        url: "data:text/javascript,export const hash=()=>'',PrivateRooms=null",
      };
    return name === "socket.io"
      ? { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(socket) }
      : next(name, ctx);
  },
});
const { mountRooms } = await loadRooms();
hook.deregister();
const { sessionChecks } = await import(
  new URL("../src/session-checks.ts", import.meta.resolve("@odysseia/server/four/runtime"))
);

const plans = {
  x1: [2, x1, x1.xiangqi, { ruleVersion: "X1", clock: "standard" }],
  d1: [3, d1, d1.doudizhuEngine, { mode: "free", ruleVersion: "D1-R0.3", clock: "standard" }],
  m1: [4, mj, mj.standardEngine, { mode: "free", ruleVersion: "M1-R0.3", timing: "standard" }],
  m2: [4, mj, mj.sichuanEngine, { mode: "free", ruleVersion: "M2-R0.3", timing: "standard" }],
};
function first(game, view) {
  if (game === "x1") return { type: "move", ...view.legal[0] };
  if (game === "d1") return { type: "call", yes: true };
  const hand = view.mine.hand.concealed;
  if (game === "m1") return { kind: "discard", tile: hand[0] };
  const suit = [0, 1, 2].map((s) => hand.filter((n) => Math.floor(n / 36) === s));
  return { kind: "swap", tiles: suit.find((tiles) => tiles.length >= 3).slice(0, 3) };
}

async function table(t, game = "x1", drafted, expire = false) {
  const [count, api, engine, options] = plans[game];
  const checks = sessionChecks();
  const installed = drafted
    ? {
        ...api,
        reduceXiangqiAct(...args) {
          const next = api.reduceXiangqiAct(...args);
          if (next) drafted();
          return next;
        },
      }
    : api;
  const h = harness({ game, count }, installed);
  let now = 0;
  t.mock.method(Date, "now", () => now);
  const set = h.set;
  h.set = (at) => {
    now = at;
    set(at);
  };
  const gameId = randomUUID();
  const state = engine.init({ gameId, ...options }, { now: 0, random: () => 0 }).state;
  const deadline = engine.timer(state).deadline;
  const seed = h.seed(state, 0);
  const room = await h.open();
  for (const m of seed.members) await room.presence(m.id, true);
  const seat = seed.members[0];
  const identity = { discordId: "fixture", displayName: seat.displayName };
  const until = expire ? deadline : Number.MAX_SAFE_INTEGER;
  const row = { ...identity, accountId: seat.id, idleUntil: deadline + 600_000, expiresAt: until };
  const auth = { read: async () => row };
  const hooks = {};
  mountRooms(
    {
      addHook(name, f) {
        hooks[name] = f;
      },
      parseCookie: () => ({ od_session: "a".repeat(43) }),
    },
    { mode: "test", host: "127.0.0.1", oauth: { mode: "isolated" } },
    { rooms: h.db, auth, sessionChecks: checks },
    { kind: "fixture", qualified: () => true, session: async () => ({ ok: true, identity }) },
    undefined,
    () => Object.assign(room, { start: async () => {} }),
  ).initialize(() => true);
  await hooks.onReady();
  t.after(() => hooks.preClose());
  async function link(takeover = false) {
    const peer = Object.assign(new EventEmitter(), {
      connected: true,
      request: { headers: {} },
      handshake: { auth: { takeover } },
      disconnect() {
        this.connected = false;
        this.emit("disconnect");
      },
    });
    await new Promise((resolve, reject) =>
      globalThis.testIO.auth(peer, (e) => (e ? reject(e) : resolve())),
    );
    const initial = once(peer, roomEvents.state);
    globalThis.testIO.connection(peer);
    return { peer, initial };
  }
  const { peer, initial } = await link();
  const [start] = await initial;
  const act = {
    type: "act",
    actionId: randomUUID(),
    roomId: seed.id,
    gameId,
    expectedVersion: start.stateVersion,
    action: first(game, start.frame.view),
  };
  const events = [];
  const save = h.db.save;
  h.db.save = async (change) => {
    events.push(change.event);
    await save(change);
  };
  const send = (input = act) =>
    new Promise((resolve) => peer.emit(roomEvents.command, input, resolve));
  return { h, room, seat, deadline, auth, act, send, events, peer, link, seed, checks };
}

// 保留附件 B 原始三种时点；其余三桌只取能区分先到和先完成的交错。
for (const [game, delta, delay, tick] of [
  ["x1", -100, "无", false],
  ["x1", -100, "首读", false],
  ["x1", 0, "无", true],
  ["x1", 100, "无", false],
  ["x1", -100, "写入", true],
  ...Object.keys(plans).map((game) => [game, -100, "首读", true]),
]) {
  test(`${game} 距截止 ${delta}ms，延迟项${delay}，并发轮询${tick ? "是" : "否"}`, async (t) => {
    const { h, room, seat, deadline, auth, act, send, events } = await table(t, game);
    let pulse;
    h.set(deadline + delta);
    if (delay !== "无") {
      const [owner, key] = delay === "首读" ? [auth, "read"] : [h.db, "save"];
      const original = owner[key];
      owner[key] = (...args) => {
        owner[key] = original;
        h.set(deadline + delta + 200);
        if (tick) pulse = room.pulse();
        return original(...args);
      };
    } else if (tick) pulse = room.pulse();
    const result = await send();
    assert.equal(!!pulse, tick);
    await pulse;
    assert.equal(result.ok, delta < 0, result.code);
    assert.equal(result.renew, delta < 0 ? true : undefined, "仅受理成功的动作提示本人续签");
    assert.equal(!!(await h.db.receipt(seat.id, act.actionId)), delta < 0);
    if (delta >= 0) {
      assert.equal(result.code, "STALE");
      assert.equal(room.view(seat.id).phase, "finished");
      assert.equal(room.view(seat.id).summary, "本局落败");
      assert.deepEqual(
        events.map((e) => [e.kind, e.at]),
        [["boundary", deadline]],
      );
    } else {
      assert.equal(events[0]?.kind, "act");
      assert.equal(events[0]?.at, deadline + delta);
      const replay = await send();
      assert.equal(replay.ok, true);
      assert.equal(replay.renew, undefined, "原号读取历史回执不续签");
      assert.equal(events.filter((event) => event.kind === "act").length, 1);
    }
  });
}

function holdRead(target, key = "read") {
  const entered = Promise.withResolvers();
  const gate = Promise.withResolvers();
  const read = target[key];
  target[key] = (...args) => {
    target[key] = read;
    entered.resolve();
    return gate.promise.then(() => read(...args));
  };
  return { entered: entered.promise, release: gate.resolve };
}

for (const bad of ["伪造时间", "非法着法", "旧版本"]) {
  test(`象棋${bad}首读未返回也按时判负`, { timeout: 3000 }, async (t) => {
    const { h, room, seat, deadline, auth, act, send, events } = await table(t);
    h.set(deadline - 100);
    if (bad === "伪造时间") act.receivedAt = 0;
    else if (bad === "非法着法") act.action.to = act.action.from;
    else act.expectedVersion--;
    const block = holdRead(auth);
    const reply = send();
    try {
      await block.entered;
      h.set(deadline);
      await room.pulse();
      assert.equal(room.view(seat.id).phase, "finished");
    } finally {
      block.release();
    }
    assert.equal((await reply).code, bad === "旧版本" ? "STALE" : "BAD_COMMAND");
    assert.equal(await h.db.receipt(seat.id, act.actionId), null);
    assert.deepEqual(
      events.map((e) => [e.kind, e.at]),
      [["boundary", deadline]],
    );
  });
}

// 不靠休眠排顺序，查重确实进入后才推钟；超时只负责打破旧实现的死等。
async function whileHeld(block, work) {
  let timer;
  try {
    await Promise.race([
      block.entered.then(work),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error("只读命令仍占用房间队列")), 1000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    block.release();
  }
}

for (const [type, expire] of [
  ["ready", true],
  ["again", true],
  ["ready", false],
  ["create", false],
]) {
  test(`在局${type}查重未回，连接${expire ? "到期" : "有效"}也不阻塞判负`, async (t) => {
    t.mock.timers.enable({ apis: ["setInterval"] });
    const { h, room, seat, deadline, send, events } = await table(t, "x1", undefined, expire);
    const { roomId, gameId, readyEpoch } = room.view(seat.id);
    const actionId = randomUUID();
    const input =
      type === "create"
        ? { type, actionId, game: "x1", mode: "free", preset: "standard" }
        : { type, actionId, roomId, gameId, readyEpoch };
    if (type === "ready") input.ready = expire;
    h.set(deadline - 100);
    const block = holdRead(h.db, "receipt");
    const reply = send(input);
    await whileHeld(block, async () => {
      h.set(deadline);
      t.mock.timers.tick(100);
      await room.pulse();
      assert.equal(room.view(seat.id).phase, "finished");
    });
    // 到期连接可能已断开，不以收到旧连接 ACK 为条件。
    if (!expire) assert.equal((await reply).code, type === "create" ? "ROOM_UNAVAILABLE" : "STALE");
    await room.pulse();
    assert.equal(await h.db.receipt(seat.id, actionId), null);
    assert.deepEqual(
      events.filter((e) => e.kind !== "presence").map((e) => [e.kind, e.at]),
      [["boundary", deadline]],
    );
  });
}

test("在局再次确认查重期间会话失效，未等旧读返回即拒绝", async (t) => {
  const { h, room, seat, checks, deadline, events } = await table(t);
  const { roomId, gameId, readyEpoch } = room.view(seat.id);
  const input = { type: "again", actionId: randomUUID(), roomId, gameId, readyEpoch };
  const watch = checks.watch(["fixture"]);
  const current = Object.assign(watch.current, { signal: watch.signal });
  h.set(deadline - 100);
  const block = holdRead(h.db, "receipt");
  const reply = room.command(seat, input, current);
  await whileHeld(block, async () => {
    checks.invalidate("fixture");
    assert.equal((await reply).code, "UNAUTHORIZED");
  }).finally(watch.close);
  await room.pulse();
  assert.equal(await h.db.receipt(seat.id, input.actionId), null);
  assert.equal(events.length, 0);
});

test("同席离开保存中排入的准备，出队已无原席也不能挡住其他席的时钟", async (t) => {
  const { h, room, seat, deadline, events } = await table(t, "m2");
  const { roomId, gameId, readyEpoch } = room.view(seat.id);
  const leave = { type: "leave", roomId, gameId, actionId: randomUUID() };
  const ready = { type: "ready", roomId, gameId, readyEpoch, ready: true, actionId: randomUUID() };
  h.set(deadline - 100);
  const saving = holdRead(h.db, "save");
  const left = room.command(seat, leave, () => true);
  await saving.entered;
  const block = holdRead(h.db, "receipt");
  const reply = room.command(seat, ready, () => true);
  saving.release();
  await whileHeld(block, async () => {
    assert.equal((await left).ok, true);
    assert.equal(room.view(seat.id), null);
    h.set(deadline);
    await room.pulse();
    assert.ok(events.some((e) => e.kind === "boundary" && e.at === deadline));
  });
  assert.equal((await reply).code, "STALE");
  assert.equal(await h.db.receipt(seat.id, ready.actionId), null);
});

test("开局后建房和准备原号只读当前局，改参拒绝", async () => {
  const input = (gameId) => ({ ...plans.x1[3], gameId });
  const h = harness({ game: "x1", count: 2, input }, x1);
  const room = await h.open();
  const [host, guest] = slots(2);
  let replays = 0;
  const current = () => true;
  current.onReplay = () => replays++;
  const create = {
    type: "create",
    actionId: randomUUID(),
    game: "x1",
    mode: "free",
    preset: "standard",
  };
  const { room: lobby } = await room.command(host, create, current);
  const digest = createHash("sha256").update(lobby.locator).digest("hex");
  assert.equal(await room.joinDigest(guest, digest), true);
  await room.presence(guest.id, true);
  const { roomId, gameId, readyEpoch } = room.view(host.id);
  const ready = { type: "ready", actionId: randomUUID(), roomId, gameId, readyEpoch, ready: true };
  assert.ok((await room.command(host, ready, current)).ok);
  assert.ok((await room.command(guest, { ...ready, actionId: randomUUID() }, current)).ok);
  const playing = room.view(host.id);
  assert.equal(playing.phase, "playing");
  const revision = h.rows.get(roomId).revision;
  for (const old of [create, ready]) {
    const reply = await room.command(host, old, current);
    assert.equal(reply.ok, true);
    assert.equal(reply.room.gameId, playing.gameId);
  }
  assert.equal((await room.command(host, { ...ready, ready: false }, current)).code, "BAD_COMMAND");
  assert.equal(replays, 2);
  assert.equal(h.rows.get(roomId).revision, revision);
});

for (const kind of ["不同号", "同号先离席", "同号先落子"]) {
  test(`首读未完，后到的操作不得抢先：${kind}`, async (t) => {
    const { h, seat, deadline, auth, act, send, events } = await table(t);
    const { roomId, gameId, actionId } = act;
    const leave = { type: "leave", roomId, gameId, actionId };
    const firstExit = kind === "同号先离席";
    h.set(deadline - 100);
    const block = holdRead(auth);
    const earlier = send(firstExit ? leave : act);
    await block.entered;
    const next = kind === "不同号" ? { ...act, actionId: randomUUID() } : firstExit ? act : leave;
    if (kind === "不同号") h.set(deadline - 50);
    const later = send(next);
    await new Promise((resolve) => setImmediate(resolve));
    block.release();
    assert.equal((await earlier).ok, true);
    assert.equal((await later).code, kind === "不同号" ? "STALE" : "BAD_COMMAND");
    assert.ok(await h.db.receipt(seat.id, actionId));
    if (kind === "不同号") assert.equal(await h.db.receipt(seat.id, next.actionId), null);
    assert.deepEqual(
      events.map((e) => [e.kind, e.at]),
      [[firstExit ? "leave" : "act", deadline - 100]],
    );
  });
}

for (const code of ["UNAUTHORIZED", "UNAVAILABLE"]) {
  test(`在线席首读失败 ${code}，不得落子或隔离房间`, async (t) => {
    const { h, room, seat, deadline, auth, act, send, events } = await table(t);
    h.set(deadline - 100);
    const read = auth.read;
    auth.read = async () => {
      auth.read = read;
      if (code === "UNAVAILABLE") throw Error("合成读取故障");
      return null;
    };
    assert.equal((await send()).code, code);
    h.set(deadline);
    await room.pulse();
    assert.equal(await h.db.receipt(seat.id, act.actionId), null);
    assert.deepEqual(
      events.map((e) => [e.kind, e.at]),
      [["boundary", deadline]],
    );
  });
}

test("首读中换端，旧连接既无落子也无迟回", async (t) => {
  const { h, seat, deadline, auth, act, send, events, peer, link } = await table(t);
  h.set(deadline - 100);
  const block = holdRead(auth);
  let ack = false;
  void send().then(() => {
    ack = true;
  });
  await block.entered;
  const fresh = await link(true).finally(block.release);
  assert.equal(peer.connected, false);
  await fresh.initial;
  assert.equal(await h.db.receipt(seat.id, act.actionId), null);
  assert.equal(ack, false);
  assert.equal(events.length, 0);
  const reply = await new Promise((resolve) => fresh.peer.emit(roomEvents.command, act, resolve));
  assert.equal(reply.ok, true);
  assert.ok(await h.db.receipt(seat.id, act.actionId));
});

test("同刻离席在落子查重期间失效，不能沿用原批次认输", async (t) => {
  const { h, room, seed, deadline, act, send, events } = await table(t);
  h.set(deadline - 100);
  const black = seed.members[1];
  const exit = { type: "leave", roomId: seed.id, gameId: seed.gameId, actionId: randomUUID() };
  const read = h.db.receipt;
  let current = true;
  h.db.receipt = async (id, key) => {
    if (key === act.actionId) current = false;
    return read(id, key);
  };
  const [played, left] = await Promise.all([send(), room.command(black, exit, () => current)]);
  assert.equal(played.ok, true);
  assert.equal(left.code, "UNAUTHORIZED");
  assert.equal(room.view(black.id).phase, "playing");
  assert.equal(await read(black.id, exit.actionId), null);
  assert.deepEqual(
    events.map((e) => e.kind),
    ["act"],
  );
});

// 保持旧请求未决。失败定时器只负责回收屏障，先后顺序由真实试算、读取和队尾信号决定。
for (const [stale, wait] of [
  ["接管", "认证"],
  ["接管", "查重"],
  ["断线", "离席查重"],
  ["会话失效", "认证"],
  ["会话失效", "查重"],
  ["自然到期", "认证"],
  ["自然到期", "查重"],
]) {
  test(`象棋${stale}释放在途${wait}，不等旧读返回即可到期`, async (t) => {
    const draft = Promise.withResolvers();
    const expire = stale === "自然到期";
    if (expire) t.mock.timers.enable({ apis: ["setInterval"] });
    const { h, room, auth, checks, seat, deadline, act, send, link, events, peer } = await table(
      t,
      "x1",
      draft.resolve,
      expire,
    );
    h.set(deadline - 100);
    const block = wait === "认证" ? holdRead(auth) : holdRead(h.db, "receipt");
    const { roomId, gameId, actionId } = act;
    const exit = wait === "离席查重";
    let ack;
    const reply = send(exit ? { type: "leave", roomId, gameId, actionId } : act).then((result) => {
      ack = result;
    });
    let timer;
    try {
      await block.entered;
      if (!exit) await draft.promise;
      let first;
      if (stale === "接管") first = (await link(true)).initial;
      else if (stale === "断线") peer.disconnect();
      else if (!expire) checks.invalidate(""); // 传输夹具的会话摘要固定为空串
      h.set(deadline);
      if (expire) t.mock.timers.tick(100);
      await Promise.race([
        Promise.all([room.pulse(), first, stale === "会话失效" || expire ? reply : undefined]),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error("失效请求阻塞房间队列")), 1000);
        }),
      ]);
      assert.equal(room.view(seat.id).phase, "finished");
    } finally {
      clearTimeout(timer);
      block.release();
    }
    await room.pulse();
    if (stale === "会话失效" || expire) assert.equal(ack.code, "UNAUTHORIZED");
    else assert.equal(ack, undefined);
    assert.equal(await h.db.receipt(seat.id, actionId), null);
    assert.deepEqual(
      events.filter((e) => e.kind !== "presence").map((e) => [e.kind, e.at]),
      [["boundary", deadline]],
    );
  });
}

test("象棋落子已进保存，接管不能越过写入或使动作消失", async (t) => {
  const { h, room, seat, deadline, act, send, link, events } = await table(t);
  h.set(deadline - 100);
  const block = holdRead(h.db, "save");
  const receive = room.receive;
  let settled = false;
  room.receive = (...args) =>
    receive(...args).finally(() => {
      settled = true;
    });
  let ack = false;
  void send().then(() => {
    ack = true;
  });
  await block.entered;
  let first, tick;
  try {
    first = (await link(true)).initial;
    h.set(deadline);
    tick = room.pulse();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(settled, false, "换端不能提前完成正在保存的操作");
    assert.equal(await h.db.receipt(seat.id, act.actionId), null);
  } finally {
    block.release();
  }
  const [[view]] = await Promise.all([first, tick]);
  assert.equal(settled, true);
  assert.equal(view.stateVersion, act.expectedVersion + 1);
  assert.ok(await h.db.receipt(seat.id, act.actionId));
  assert.equal(ack, false);
  assert.deepEqual(
    events.map((e) => [e.kind, e.at]),
    [["act", deadline - 100]],
  );
});

for (const [mode, delta] of [
  ["接管", -100],
  ["接管", 0],
  ["重连", -100],
  ["重连", 0],
]) {
  test(`象棋${mode}后首帧前落子，距截止 ${delta}ms，首帧跨截止`, async (t) => {
    const { h, room, seat, deadline, act, link, events, peer } = await table(t);
    if (mode === "重连") {
      h.set(deadline - 200);
      peer.disconnect();
      await room.pulse();
      assert.equal(room.view(seat.id).members[0].online, false);
    }
    h.set(deadline + delta);
    const fresh = await link(mode === "接管");
    const reply = new Promise((resolve) => fresh.peer.emit(roomEvents.command, act, resolve));
    h.set(deadline + 100);
    const [result] = await Promise.all([reply, fresh.initial, room.pulse()]);
    assert.equal(result.ok, delta < 0, result.code);
    if (delta === 0) assert.equal(result.code, "STALE");
    assert.equal(!!(await h.db.receipt(seat.id, act.actionId)), delta < 0);
    assert.deepEqual(
      events.filter((e) => e.kind !== "presence").map((e) => [e.kind, e.at]),
      [[delta < 0 ? "act" : "boundary", deadline + delta]],
    );
  });
}

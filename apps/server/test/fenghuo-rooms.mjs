// 真实免费房、真实引擎。仅账户、服务端时钟、存储和指定判例的抽值使用合成夹具。
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";
import * as d1 from "@odysseia/doudizhu";
import * as fh from "@odysseia/fenghuo-sanguo";
import * as mj from "@odysseia/mahjong";
import * as x1 from "@odysseia/xiangqi";
import { assembleFour, assembleSeven, assembleSix } from "../four/assembly.mjs";
import { fenghuoPort } from "../four/fenghuo-port.mjs";
import { launchCollection } from "../four/launch-rooms.mjs";
import { createRoomSocial } from "../src/room-social.ts";

const plans = {
  d1: [d1.doudizhuEngine, 3, "D1-R0.3", { mode: "free", clock: "standard" }],
  x1: [x1.xiangqi, 2, "X1", { clock: "standard" }],
  m1: [mj.standardEngine, 4, "M1-R0.3", { mode: "free", timing: "standard" }],
  m2: [mj.sichuanEngine, 4, "M2-R0.3", { mode: "free", timing: "standard" }],
};
const options = {
  installed: { d1, x1, m1: mj, m2: mj },
  loadFreeEngine: (game) => plans[game][0],
  freePlan(game) {
    const [, count, ruleVersion, settings] = plans[game];
    return { game, count, ruleVersion, input: (gameId) => ({ gameId, ruleVersion, ...settings }) };
  },
};
const seven = await assembleSeven(options);
const area = { guildId: "101", channelId: "102", parentId: "103" };
const active = () => true;
const create = (game) => ({
  type: "create",
  game,
  mode: "free",
  preset: "standard",
  actionId: randomUUID(),
});
const serialize = (data) => JSON.parse(JSON.stringify(data));
const participants = (count) => Array.from({ length: count }, (_, i) => i);
const choice = (op, targets = op.targets.slice(0, op.minTargets)) => ({
  type: op.type,
  key: op.key,
  cards: op.ids.slice(0, op.minCards),
  targets,
});

// 仅在需要固定身份和牌序的判例中注入抽值。正常装配与组队测试不替换随机源。
const deterministic = launchCollection(
  [5, 8].map((count) => {
    const port = fenghuoPort(fh, count);
    const fixed = (ctx) => ({ ...ctx, random: (n) => n - 1 });
    return {
      plan: { game: port.game, count },
      port: {
        ...port,
        init: (id, ctx, size) => port.init(id, fixed(ctx), size),
        act: (state, binding, command, ctx) => port.act(state, binding, command, fixed(ctx)),
        timeout: (state, timer, ctx) => port.timeout(state, timer, fixed(ctx)),
      },
    };
  }),
);

async function setup(factory = seven.factory) {
  let now = 0;
  const people = participants(10).map((i) => ({ id: randomUUID(), displayName: `测试席${i}` }));
  const id = (i) => people[i].id;
  const rows = new Map(),
    receipts = new Map(),
    events = [],
    pushes = [],
    watch = [];
  const db = {
    load: async () => serialize([...rows.values()]),
    receipt: async (owner, actionId) => receipts.get(owner + actionId) ?? null,
    async save({ record, members, receipts: writes, event }) {
      assert.equal(record.revision, (rows.get(record.id)?.revision ?? 0) + 1);
      if (members.length) rows.set(record.id, serialize(record));
      else rows.delete(record.id);
      events.push(serialize(event));
      for (const r of writes) {
        assert(!receipts.has(r.owner + r.actionId));
        receipts.set(r.owner + r.actionId, r.digest);
      }
    },
  };
  async function start() {
    const instance = factory(db, () => now, active, true);
    instance.onChange = (ids) => pushes.push(ids);
    instance.onWatchChange = (room) => watch.push(room);
    await instance.start();
    assert.equal(instance.assertRestored(), 0);
    return instance;
  }
  let rooms = await start();
  const directory = () => rooms.directory(() => people.length, true);
  const view = (i) => rooms.view(id(i));
  const command = (i, input, extras = {}) =>
    rooms.command(
      people[i],
      input,
      Object.assign(() => true, { source: area, ...extras }),
    );
  const request = (i, type, fields = {}) => {
    const { roomId, gameId, readyEpoch, stateVersion } = view(i);
    const base = { type, roomId, gameId, actionId: randomUUID() };
    if (type === "act") return { ...base, expectedVersion: stateVersion, action: fields };
    if (type === "leave") return base;
    return { ...base, readyEpoch, ...(type === "ready" ? { ready: true } : fields) };
  };
  async function send(i, type, fields) {
    const reply = await command(i, typeof type === "string" ? request(i, type, fields) : type);
    assert(reply.ok, reply.code);
    return reply.room;
  }
  const presence = (i, online = true) => rooms.presence(id(i), online);
  async function join(i, key = directory().seat(id(0)).digest) {
    const ok = await rooms.joinDigest(people[i], key);
    if (ok) await presence(i);
    return ok;
  }
  const all = async (seats, type, fields) => {
    for (const i of seats) await send(i, type, fields);
  };
  async function open(count) {
    const room = await send(0, create(`fh${count}`));
    for (let i = 1; i < count; i++) assert(await join(i));
    await all(participants(count), "ready");
    return room.roomId;
  }
  return {
    people,
    id,
    rows,
    events,
    receipts,
    pushes,
    watch,
    directory,
    view,
    command,
    request,
    send,
    presence,
    join,
    all,
    open,
    alive: (i, roomId, gameId) => rooms.identityAlive(id(i), roomId, gameId),
    speech: (i, roomId, gameId) => rooms.identitySpeech(id(i), roomId, gameId),
    spectator: (key) => rooms.spectatorView(key),
    tick: async (ms) => {
      now += ms;
      await rooms.pulse();
    },
    restart: async (duringPause) => {
      await rooms.pause();
      duringPause?.();
      now += 100000;
      rooms = await start();
    },
  };
}

test("四款、六款和七款目录分别装配，旧客户端不获新桌，规格与引擎版本固定", async () => {
  const games = ["d1", "x1", "m1", "m2", "fuse", "fog", "fh5", "fh8"];
  for (const [assembly, n] of [
    [assembleFour, 4],
    [assembleSix, 6],
    [assembleSeven, 8],
  ]) {
    const { factory, offers } = await assembly(options);
    const t = await setup(factory);
    assert.deepEqual(
      offers.map((o) => o.game),
      games.slice(0, n),
    );
    assert.deepEqual(t.directory().games, games.slice(0, n));
    assert.deepEqual(
      (await t.command(0, { type: "sync" }, { launchOnly: true })).offers,
      offers.slice(0, 4),
    );
    assert.deepEqual(
      (await t.command(0, { type: "sync" }, { sixOnly: true })).offers,
      offers.slice(0, 6),
    );
    assert.equal((await t.command(0, create("fh8"), { sixOnly: true })).ok, false);
    assert.equal((await t.command(0, create("fh6"))).ok, false);
    if (n < 8) assert.equal((await t.command(0, create("fh5"))).ok, false);
    assert.equal(t.rows.size, 0);
  }
  assert.throws(() => fenghuoPort(fh, 6));
  assert.throws(() => fenghuoPort({ ...fh, fenghuoVersion: "旧版" }, 8));
  assert.throws(() => fenghuoPort({ ...fh, deckSource: "synthetic-trial-1" }, 5));
  assert.throws(() => fenghuoPort({ ...fh, fenghuoVersion: "fenghuo-trial-1" }, 8));
  assert.throws(() => fenghuoPort(fh, 8).init(randomUUID(), { now: 0, random: () => 0 }, 5));
});

test("观战仅认公开投影，内部新增字段不能进入公开列表或提前展示完整结果", () => {
  const port = fenghuoPort(fh, 5);
  const gameId = randomUUID();
  const { state } = port.init(gameId, { now: 0, random: (n) => n - 1 }, 5);
  const view = port.project(state, { gameId, seat: null, epoch: 1 }).frame.view;
  const original = port.publicView(view);
  view.history = ["内部事件"];
  view.players[1].role = "R02";
  view.players[1].hand = ["内部手牌"];
  assert.deepEqual(port.publicView(view), original);
  assert.throws(() => port.publicView({ ...view, self: { seat: 1 } }));
  const result = {
    gameId,
    ruleVersion: fh.fenghuoVersion,
    seats: 5,
    winner: "lord",
    reason: "未公开",
    players: [],
  };
  assert.throws(() => port.publicView({ ...view, result }));
  view.players[0].role = { role: "R01", privateCards: ["未公开"] };
  assert.throws(() => port.publicView(view));
});

test("八席邀请七名不同成员，保留席不等于到场，区域和桌型不混用", async () => {
  const t = await setup();
  const d = t.directory(),
    teamId = randomUUID(),
    revision = "test";
  const offers = participants(8).map((i) => ({
    target: createHash("sha256")
      .update(t.id(i + 1))
      .digest("hex"),
    reference: randomBytes(16).toString("base64url"),
    until: 300000,
    revision,
  }));
  const reserve = (list) =>
    d.reserve(t.id(0), "fh8", area, active, { teamId, offers: list, revision });
  assert.equal(await reserve(offers), false);
  assert.equal(await reserve([offers[0], offers[0]]), false);
  assert(await reserve(offers.slice(0, 7)));
  assert.equal(d.seat(t.id(0)).remaining, 0);
  assert.equal(t.view(0), null);
  const enter = (i, game, source = area) =>
    d.enter(t.id(i), teamId, source, active, { game, ...offers[i - 1] });
  assert.equal(await enter(1, "fh5"), false);
  assert.equal(await enter(1, "fh8", { ...area, channelId: "104" }), false);
  for (let i = 1; i < 8; i++) assert(await enter(i, "fh8"));
  assert.equal(await enter(8, "fh8"), false);
  for (let i = 0; i < 8; i++) {
    assert.equal(t.view(i), null);
    const { reservation } = d.seat(t.id(i));
    assert(
      await d.claim(
        t.people[i],
        { ...area, kind: "seat", game: "fh8", roomId: teamId, reservation },
        active,
      ),
    );
    assert.equal(t.view(i).phase, "waiting");
  }
  assert(t.view(0).members.every((m) => !m.ready && m.online));
  await t.tick(31000);
  assert.equal(t.view(7).gameId, null);
  assert.equal(t.rows.get(teamId).snapshot.snapshot, null);
});

test("八席准备、本人锁将、重复回执、旁观隔离、断线停点与原截止", async () => {
  const t = await setup(),
    d = t.directory(),
    game = "fh8";
  const { roomId } = await t.send(0, create(game));
  const key = d.seat(t.id(0)).digest;
  assert(await d.manage(t.id(0), roomId, active, { op: "openWatch", game }));
  for (let i = 1; i < 7; i++) assert(await t.join(i));
  await t.all(participants(7), "ready");
  await t.tick(40000);
  assert.equal(t.view(0).phase, "waiting");
  assert(await t.join(7));
  assert.equal(await t.join(8, key), false);
  assert(t.view(0).members.every((p) => !p.ready));
  await t.all(participants(8), "ready");
  const start = t.view(0),
    { lord, players } = start.frame.view;
  assert.equal(start.phase, "playing");
  assert.equal(start.frame.seats.length, 8);
  assert.equal(start.frame.clock.deadline, 70000);
  assert.deepEqual(
    players.filter((p) => p.role !== null).map((p) => p.seat),
    lord === 0 ? [0] : [0, lord],
  );
  const ticket = { ...area, ref: d.spectating(area)[0].ref, kind: "watch", roomId, game };
  assert.equal(d.observe(t.id(1), ticket), null);
  assert.equal(d.observe(t.id(8), { ...ticket, channelId: "104" }), null);
  const watch = () => t.directory().observe(t.id(8), ticket).packet;
  assert.equal(watch().frame.view.players.filter((p) => p.role !== null).length, 1);
  const others = participants(8).filter((i) => i !== lord);
  const [one, two] = others;
  const select = (i) => choice(t.view(i).frame.view.self.actions[0]);
  const first = t.request(lord, "act", select(lord));
  assert.equal((await t.command(one, first)).ok, false);
  assert.equal((await t.command(lord, { ...first, seat: lord })).ok, false);
  await t.send(lord, first);
  const other = t.view(two),
    spectator = watch(),
    pushed = t.watch.length;
  const own = t.request(one, "act", select(one));
  const reply = await t.send(one, own);
  assert.equal(reply.frame.view.self.actions.length, 0);
  assert(reply.frame.view.self.selected);
  assert.deepEqual(t.pushes.at(-1), [t.id(one)]);
  assert.deepEqual(t.view(two), other);
  assert.deepEqual(watch(), spectator);
  assert.equal(t.watch.length, pushed);
  const revision = t.rows.get(roomId).revision;
  assert.deepEqual(await t.send(one, own), reply);
  assert.equal(t.rows.get(roomId).revision, revision);
  assert.equal(
    (await t.command(one, { type: "sync" }, { receipt: own.actionId })).receipt,
    "confirmed",
  );
  assert.equal(
    (await t.command(one, { ...own, action: { ...own.action, key: "错误" } })).ok,
    false,
  );
  assert.doesNotMatch(
    JSON.stringify(spectator),
    /"(?:hand|privateCards|candidates|selected|gameId|baseVersion|actionId|roomId|lineup|fenghuoLineup|actions|id)":/,
  );
  const later = t.request(two, "act", select(two));
  await t.tick(5000);
  await t.presence(two, false);
  await t.restart();
  await t.presence(one);
  assert.equal(t.view(one).frame.view.players[lord].offline, true);
  for (const i of participants(8)) await t.presence(i);
  const restored = t.view(one);
  assert.equal(restored.gameId, reply.gameId);
  assert.equal(restored.frame.clock.now, 45000);
  assert.equal(restored.frame.clock.deadline, reply.frame.clock.deadline);
  assert.deepEqual(restored.frame.view.self, reply.frame.view.self);
  assert.equal(restored.stateVersion, reply.stateVersion);
  assert.equal(watch().frame.view.stage, "choose");
  await t.tick(24999);
  await t.send(two, later);
  const late = t.request(others[2], "act", select(others[2]));
  await t.tick(1);
  assert.equal((await t.command(others[2], late)).ok, false);
  assert.notEqual(t.view(lord).frame.view.stage, "choose");
  assert.equal(new Set(t.view(0).frame.view.players.map((p) => p.hero)).size, 8);
  assert.equal(watch().frame.view.self, null);
});

// 固定牌序下先用相邻席攻击指定目标。测试只提交引擎给本人的选项，不改局面或裁决。
async function play(t, count, target, completed) {
  for (let step = 0; step < 120; step++) {
    if (completed(t.view(0))) return;
    const i = participants(count).find((seat) => t.view(seat)?.frame?.view.self?.actions.length);
    assert.notEqual(i, undefined, "未找到可提交者");
    const ops = t.view(i).frame.view.self.actions;
    const hit = ops.find(
      (op) =>
        op.type === "play" &&
        ["C01", "C02", "C03", "C10"].includes(op.face) &&
        op.targets.includes(target),
    );
    const fallback = ops.find((op) => op.type === "pass" || op.type === "end") ?? ops[0];
    await t.send(i, "act", hit ? choice(hit, [target]) : choice(fallback));
  }
  assert.fail("固定牌序没有到达预期判例");
}

test("五八人局读权与发言分别核对原房、原局、在线席，读取不写入或出帧", async () => {
  for (const count of [5, 8]) {
    const calls = [];
    assert.equal(typeof fh.identitySpeech, "function");
    const port = fenghuoPort(
      {
        ...fh,
        identitySpeech(s, seat) {
          calls.push([s.board.gameId, seat]);
          return fh.identitySpeech(s, seat);
        },
      },
      count,
    );
    const t = await setup(launchCollection([{ plan: { game: port.game, count }, port }]));
    const roomId = await t.open(count);
    const { gameId } = t.view(0);
    const i = count - 1;
    const lord = t.view(0).frame.view.lord;
    assert(t.alive(i, roomId, gameId));
    assert.equal(t.speech(i, roomId, gameId), false);
    for (const seat of [lord, ...participants(count).filter((j) => j !== lord)]) {
      await t.send(seat, "act", choice(t.view(seat).frame.view.self.actions[0]));
      if (t.view(0).frame.view.stage === "choose") assert.equal(t.speech(i, roomId, gameId), false);
    }
    calls.length = 0;
    const before = [t.events.length, t.pushes.length, t.watch.length];
    assert(t.alive(i, roomId, gameId));
    assert(t.speech(i, roomId, gameId));
    for (const read of [t.alive, t.speech]) {
      assert.equal(read(i, randomUUID(), gameId), false);
      assert.equal(read(i, roomId, randomUUID()), false);
      assert.equal(read(i, roomId, null), false);
      assert.equal(read(count, roomId, gameId), false);
    }
    assert.deepEqual(calls, [[gameId, i]]);
    assert.deepEqual([t.events.length, t.pushes.length, t.watch.length], before);
    await t.presence(i, false);
    assert.equal(t.alive(i, roomId, gameId), false);
    await t.restart(() => assert.equal(t.alive(0, roomId, gameId), false));
    assert.equal(t.alive(0, roomId, gameId), false);
    await t.presence(i);
    assert(t.speech(i, roomId, gameId));
    await t.send(i, "leave");
    assert.equal(t.alive(i, roomId, gameId), false);
    assert.equal(t.speech(i, roomId, gameId), false);
  }
});

for (const n of [5, 8])
  test(`${n}人身份局短断仍保留原席的历史阅读范围，离线时禁止收发`, async () => {
    const t = await setup(deterministic);
    const roomId = await t.open(n);
    const { gameId } = t.view(0);
    const lord = t.view(0).frame.view.lord;
    for (const seat of [lord, ...participants(n).filter((i) => i !== lord)])
      await t.send(seat, "act", choice(t.view(seat).frame.view.self.actions[0]));
    const social = createRoomSocial();
    const ctx = (i) => t.directory().social(t.id(i));
    const text = {
      roomId,
      gameId,
      phase: "playing",
      actionId: randomUUID(),
      input: { type: "text", text: "我来护主" },
    };
    const i = n - 1;
    await t.presence(i, false);
    assert.equal(social.sync(ctx(i)), null);
    assert.equal(social.send(ctx(i), text, 100).ok, false);
    assert.equal(social.canReceive(ctx(i), ctx(0)), false);
    const sent = social.send(ctx(0), text, 200);
    assert.equal(sent.ok, true);
    await t.presence(i);
    assert.deepEqual(social.sync(ctx(i)).messages, [sent.message]);
  });

test("五人局反贼阵亡留观、离桌后原身份仍获胜，补人开新局不带回旧席", async () => {
  const t = await setup(deterministic);
  const key = await t.open(5);
  const original = t.view(0).gameId;
  await play(t, 5, 2, (room) => room.frame.view.stage === "rescue");
  for (const i of participants(5)) {
    assert(t.alive(i, key, original));
    const context = t.directory().social(t.id(i));
    assert.equal(context.alive, true);
    assert.equal(context.identitySpeech, false);
    assert.equal(t.speech(i, key, original), false);
  }
  await play(t, 5, 2, (room) => room.frame.view.players[2].dead);
  assert.equal(t.alive(2, key, original), false);
  assert.equal(t.directory().social(t.id(2)).alive, false);
  assert.equal(createRoomSocial().sync(t.directory().social(t.id(2))), null);
  const live = t.directory().social(t.id(1));
  assert.equal(live.identitySpeech, true);
  assert.equal(live.participants.find((p) => p.seat === 2).alive, false);
  assert.equal(t.speech(2, key, original), false);
  assert(t.alive(1, key, original));
  assert(t.speech(1, key, original));
  const dead = t.view(2);
  assert.equal(dead.frame.view.self, null);
  assert.deepEqual(dead.frame.view.players, t.spectator(key).frame.view.players);
  assert.equal(dead.frame.view.players[2].role, "R03");
  const attempted = t.request(2, "act", { type: "pass", key: "pass", cards: [], targets: [] });
  assert.equal((await t.command(2, attempted)).ok, false);
  const exit = t.request(2, "leave");
  assert.equal(await t.send(2, exit), null);
  assert.equal(await t.send(2, exit), null);
  assert.equal(t.view(2), null);
  assert.equal(t.view(0).frame.view.players[2].left, true);
  assert.equal(t.view(0).members.length, 4);
  assert.equal(t.view(4).self, 4);
  assert.equal(
    await t.join(2, createHash("sha256").update(t.rows.get(key).snapshot.locator).digest("hex")),
    false,
  );
  const other = await t.send(2, create("fh8"));
  assert.notEqual(other.roomId, key);
  await t.restart();
  for (const i of participants(5)) await t.presence(i);
  assert.equal(t.view(2).roomId, other.roomId);
  assert.equal(t.view(0).gameId, original);
  await play(t, 5, 0, (room) => room.phase === "finished");
  const outcome = t.view(0).fenghuoResult;
  assert.equal(t.alive(1, key, original), false);
  assert.equal(t.speech(1, key, original), false);
  assert.equal(outcome.winner, "rebel");
  assert.deepEqual(
    outcome.players.map((p) => p.won),
    [false, false, true, true, false],
  );
  assert(outcome.players[2].left && outcome.players[2].dead);
  assert.equal(outcome.players[2].role, "R03");
  assert.equal(t.view(0).partyResult, undefined);
  assert.match(t.view(3).summary, /本局获胜/);
  const finished = t.spectator(key);
  assert.equal(finished.frame.view.result.winner, "rebel");
  assert.equal(finished.frame.view.result.players.length, 5);
  assert.doesNotMatch(
    JSON.stringify(finished),
    /"(?:hand|privateCards|gameId|roomId|lineup|baseVersion|actions|candidates)":/,
  );
  const terminal = () => t.events.filter((event) => event.fenghuo);
  assert.equal(terminal().length, 1);
  assert.deepEqual(terminal()[0].fenghuo.result, outcome);
  assert.equal(terminal()[0].fenghuo.lineup[2].id, t.id(2));
  assert(!JSON.stringify([finished, t.view(0)]).includes(t.id(2)));
  await t.restart();
  for (const i of [0, 1, 3, 4]) await t.presence(i);
  assert.deepEqual(t.view(0).fenghuoResult, outcome);
  await t.all([0, 1, 3, 4], "again");
  assert.equal(t.view(0).phase, "waiting");
  assert.equal(t.rows.get(key).snapshot.fenghuoLineup, undefined);
  assert(await t.join(5));
  assert.equal(t.view(5).self, 2);
  await t.all([0, 1, 3, 4, 5], "ready");
  assert.equal(t.view(5).phase, "playing");
  assert.notEqual(t.view(5).gameId, original);
  assert.equal(t.rows.get(key).snapshot.fenghuoLineup[2].id, t.id(5));
  assert.equal(t.view(2).roomId, other.roomId);
  assert.equal(terminal().length, 1);
});

test("八人局正常结算后禁止超员换桌，减员后全员确认才重排原席进入五人桌", async () => {
  const t = await setup(deterministic);
  const key = await t.open(8);
  await play(t, 8, 0, (room) => room.phase === "finished");
  const result = t.view(7).fenghuoResult;
  assert.deepEqual(
    result.players.map((p) => p.won),
    [false, false, true, true, false, false, true, true],
  );
  const change = { game: "fh5", accept: true };
  const over = t.request(0, "change", change);
  assert.equal((await t.command(0, over)).code, "ROOM_UNAVAILABLE");
  assert.equal(t.view(0).members.length, 8);
  for (const i of [1, 3, 5]) await t.send(i, "leave");
  const refused = t.request(0, "change", change);
  assert.equal(
    (await t.command(0, refused, { canDisplay: (owner) => owner !== t.id(7) })).ok,
    false,
  );
  await t.all([0, 2, 4, 6], "change", change);
  assert.equal(t.view(7).game, "fh8");
  assert.equal(t.view(7).change.approved.length, 4);
  await t.send(7, "change", change);
  const updated = t.view(7);
  assert.equal(updated.roomId, key);
  assert.equal(updated.game, "fh5");
  assert.equal(updated.self, 4);
  assert.equal(updated.phase, "waiting");
  const d = t.directory();
  const writes = t.events.length;
  assert.equal(await d.manage(t.id(0), key, active, { op: "lock", game: "fh8" }), false);
  assert.equal(await d.leave(t.id(0), key, true, active, "fh8"), false);
  assert.equal(t.events.length, writes);
  assert.deepEqual(t.view(7), updated);
  assert(updated.members.every((p) => !p.ready));
  assert.equal(t.rows.get(key).snapshot.fenghuoLineup, undefined);
  await t.all([0, 2, 4, 6, 7], "ready");
  assert.equal(t.view(7).frame.view.seats, 5);
  assert.equal(t.view(7).frame.view.stage, "lord");
  assert.equal(t.view(7).frame.view.result, null);
  assert.equal(t.events.filter((e) => e.fenghuo).length, 1);
});

test("五人同房再开只生成一局，转八人后缺三席必须补齐重作准备", async () => {
  const t = await setup(deterministic);
  const key = await t.open(5);
  const old = t.view(0).gameId;
  await play(t, 5, 0, (room) => room.phase === "finished");
  await t.all([0, 1, 2, 3], "again");
  const last = t.request(4, "again");
  await t.send(4, last);
  const next = t.view(0).gameId;
  assert.notEqual(next, old);
  assert.equal((await t.send(4, last)).gameId, next);
  assert.equal(t.view(0).frame.view.round, 0);
  assert.equal(t.view(0).frame.view.self.hand.length, 0);
  await play(t, 5, 0, (room) => room.phase === "finished");
  await t.all(participants(5), "change", { game: "fh8", accept: true });
  await t.all(participants(5), "ready");
  assert.equal(t.view(0).phase, "waiting");
  for (const i of [5, 6, 7]) assert(await t.join(i));
  assert(t.view(0).members.every((m) => !m.ready));
  await t.all(participants(8), "ready");
  assert.equal(t.view(7).roomId, key);
  assert.equal(t.view(7).frame.view.seats, 8);
  assert.equal(t.events.filter((e) => e.fenghuo).length, 2);
});

test("活人离桌按原时限处理，非阵亡。全体同批退出只记一次无胜者并释放房间", async () => {
  const t = await setup(deterministic);
  const roomId = await t.open(8);
  const { gameId } = t.view(0);
  await t.send(0, "leave");
  const room = t.view(1);
  assert.equal(room.frame.view.players[0].left, true);
  assert.equal(room.frame.view.players[0].dead, false);
  assert.equal(room.frame.view.stage, "lord");
  assert.equal(room.frame.clock.deadline, 30000);
  await t.tick(29999);
  assert.equal(t.view(7).frame.view.stage, "lord");
  await t.tick(1);
  assert.equal(t.view(7).frame.view.stage, "choose");
  const exits = participants(8)
    .slice(1)
    .map((i) => t.request(i, "leave"));
  await Promise.all(exits.map((c, i) => t.send(i + 1, c)));
  const terminal = t.events.filter((e) => e.fenghuo);
  assert.equal(terminal.length, 1);
  const { result, lineup } = terminal[0].fenghuo;
  assert.equal(result.gameId, gameId);
  assert.equal(result.winner, null);
  assert(result.players.every((p) => p.won === null && p.left && !p.dead));
  assert.deepEqual(
    lineup.map((p) => p.id),
    participants(8).map(t.id),
  );
  assert(!t.rows.has(roomId));
  assert.equal(t.spectator(roomId), null);
  for (const [i, c] of exits.entries()) {
    assert.equal(await t.send(i + 1, c), null);
    assert(t.receipts.has(t.id(i + 1) + c.actionId));
  }
  assert.equal(t.events.filter((e) => e.fenghuo).length, 1);
});

test("八席快照被标成五席或原名单错位时拒绝恢复，不写入错误停点", async () => {
  for (const fault of ["桌型", "原席"]) {
    const t = await setup(deterministic);
    const key = await t.open(8);
    await assert.rejects(
      t.restart(() => {
        const saved = t.rows.get(key).snapshot;
        if (fault === "桌型") saved.format = "free-v2/fh5";
        else saved.fenghuoLineup[7].id = randomUUID();
      }),
      /快照与桌型|原席与当前占席/,
    );
    assert.equal(t.events.at(-1).kind, "pause");
  }
});

test("响应杀时停启重连保留原目标、私有操作与剩余时间，同号并发只受理一次", async () => {
  const t = await setup(deterministic);
  const key = await t.open(5);
  await play(t, 5, 0, (room) => room.frame.view.stage === "respond");
  const before = t.view(0);
  const { actor, target, source, deadline, self } = before.frame.view;
  assert.deepEqual([actor, target, source], [0, 0, 1]);
  assert(self.actions.some((a) => a.type === "pass"));
  const action = t.request(0, "act", choice(self.actions.find((o) => o.type === "pass")));
  const publicFrame = t.spectator(key).frame.view;
  assert.equal(publicFrame.self, null);
  assert.equal(publicFrame.table[0].artId, "C01");
  const remaining = deadline - before.frame.clock.now;
  assert.equal(remaining, 10000);
  await t.tick(remaining - 500);
  await t.presence(0, false);
  assert.equal((await t.command(0, action)).ok, false);
  await t.restart();
  for (const i of participants(5)) await t.presence(i);
  const next = t.view(0);
  assert.equal(next.frame.clock.deadline - next.frame.clock.now, 500);
  assert.deepEqual(next.frame.view, before.frame.view);
  assert.deepEqual(t.spectator(key).frame.view, publicFrame);
  const writes = t.receipts.size;
  const [one, two] = await Promise.all([t.send(0, action), t.send(0, action)]);
  assert.equal(t.receipts.size, writes + 1);
  assert.deepEqual(one, two);
  assert.equal(one.frame.view.players[0].hp, before.frame.view.players[0].hp - 1);
  assert.equal((await t.command(0, { ...action, actionId: randomUUID() })).code, "STALE");
});

test("选将私锁和他人主动离席同刻，公开离席但不公开选择，旧命令版保留到截止", async () => {
  const t = await setup(deterministic);
  const key = await t.open(8);
  const choose = (i) => t.request(i, "act", choice(t.view(i).frame.view.self.actions[0]));
  await t.send(0, choose(0));
  const other = t.view(7);
  const pending = choose(7);
  const [selected, departed] = await Promise.all([t.send(1, choose(1)), t.send(2, "leave")]);
  assert.equal(departed, null);
  assert(selected.frame.view.self.selected);
  assert(t.pushes.at(-1).includes(t.id(7)));
  assert.equal(t.view(7).stateVersion, other.stateVersion);
  assert.equal(t.view(7).frame.clock.deadline, other.frame.clock.deadline);
  assert.equal(t.view(7).frame.view.players[1].hero, null);
  assert.equal(t.view(7).frame.view.players[2].left, true);
  assert.equal(t.spectator(key).frame.view.players[1].role, null);
  assert.equal(t.spectator(key).frame.view.players[1].hero, null);
  assert.equal(t.rows.get(key).snapshot.fenghuoLineup.length, 8);
  assert.equal(t.rows.get(key).snapshot.members.length, 7);
  await t.send(7, pending);
  await t.tick(30000);
  const revealed = t.view(7).frame.view.players;
  assert.equal(revealed[1].hero, selected.frame.view.self.selected);
  assert(revealed[2].hero && revealed[2].left && !revealed[2].dead);
});

// 只使用合成账号和内存日志。入口复核由实时层传入，房间不签发或解析凭据。
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import { test } from "node:test";
import * as d1 from "@odysseia/doudizhu";
import * as mj from "@odysseia/mahjong";
import * as x1 from "@odysseia/xiangqi";
import { assembleSix } from "../four/assembly.mjs";
import { entryMemory } from "./entry-memory.ts";

// 直接读同版入口源码，仅在加载入口时解析它的 TypeScript 相对导入。
async function loadEntry() {
  const file = new URL("../src/friend-entry.ts", import.meta.url);
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL === file.href && specifier === "./provider.js")
        return next("./provider.ts", context);
      return next(specifier, context);
    },
  });
  try {
    return await import(file.href);
  } finally {
    hook.deregister();
  }
}
const { friendEntry } = await loadEntry();

const plans = {
  d1: [d1.doudizhuEngine, 3, "D1-R0.3", { mode: "free", clock: "standard" }],
  x1: [x1.xiangqi, 2, "X1", { clock: "standard" }],
  m1: [mj.standardEngine, 4, "M1-R0.3", { mode: "free", timing: "standard" }],
  m2: [mj.sichuanEngine, 4, "M2-R0.3", { mode: "free", timing: "standard" }],
};
const { factory, offers } = await assembleSix({
  installed: { d1, x1, m1: mj, m2: mj },
  loadFreeEngine: (game) => plans[game][0],
  freePlan(game) {
    const [, count, ruleVersion, options] = plans[game];
    return { game, count, ruleVersion, input: (gameId) => ({ gameId, ruleVersion, ...options }) };
  },
});
const area = { guildId: "101", channelId: "102", parentId: "103" };
const live = () => true;
const create = (game) => ({
  type: "create",
  game,
  mode: "free",
  preset: "standard",
  actionId: randomUUID(),
});
const digest = (locator) => createHash("sha256").update(locator).digest("hex");

async function setup(viaDiscord = true) {
  let now = 0;
  const players = Array.from({ length: 7 }, (_, i) => ({
    id: randomUUID(),
    displayName: `合成席${i}`,
  }));
  const rows = new Map();
  const receipts = new Map();
  const db = {
    load: async () => [...rows.values()],
    receipt: async (id, key) => receipts.get(id + key) ?? null,
    async save({ record, members, receipts: writes }) {
      assert.equal(record.revision, (rows.get(record.id)?.revision ?? 0) + 1);
      if (members.length) rows.set(record.id, JSON.parse(JSON.stringify(record)));
      else rows.delete(record.id);
      for (const { owner, actionId, digest } of writes) {
        assert(!receipts.has(owner + actionId));
        receipts.set(owner + actionId, digest);
      }
    },
  };
  async function start() {
    const runtime = factory(db, () => now, live, viaDiscord);
    await runtime.start();
    runtime.assertRestored();
    return runtime;
  }
  let rooms = await start();
  const directory = () => rooms.directory(() => players.length, true);
  const view = (i) => rooms.view(players[i].id);
  const seat = (i) => directory().seat(players[i].id);
  const command = (i, input, current = live) => rooms.command(players[i], input, current);
  const open = async (game, i = 0, source = area) => {
    const result = await command(
      i,
      create(game),
      Object.assign(() => true, { source }),
    );
    assert(result.ok, result.code);
    return result.room;
  };
  const presence = (i, online = true) => rooms.presence(players[i].id, online);
  const join = async (i, key, current = live) => {
    const accepted = await rooms.joinDigest(players[i], key, current);
    if (accepted) await presence(i);
    return accepted;
  };
  async function send(i, type) {
    const { roomId, gameId, readyEpoch } = view(i);
    const result = await command(i, {
      roomId,
      gameId,
      type,
      actionId: randomUUID(),
      ...(type === "leave" ? {} : { readyEpoch }),
      ...(type === "ready" ? { ready: true } : {}),
    });
    assert(result.ok, result.code);
    return result.room;
  }
  return {
    db,
    rows,
    players,
    directory,
    seat,
    view,
    command,
    open,
    presence,
    join,
    send,
    runtime: () => rooms,
    clock: () => now,
    at: (time) => {
      now = time;
    },
    async restart(whilePaused) {
      await rooms.pause();
      whilePaused?.();
      now += 100000;
      rooms = await start();
    },
  };
}

test("六款目录随装配，仅收服务端来源，停启保留原区域且不公开定位值", async () => {
  const t = await setup();
  const index = t.directory();
  assert.deepEqual(index.games, ["d1", "x1", "m1", "m2", "fuse", "fog"]);
  assert.deepEqual(
    index.games,
    offers.map((o) => o.game),
  );
  assert(Object.isFrozen(index.games));
  // 同一服务下保留未刷新的首发页面，不能因此改变服务端目录或其他连接。
  const sync = { type: "sync" };
  const first = await t.command(
    0,
    sync,
    Object.assign(() => true, { launchOnly: true }),
  );
  assert.deepEqual(first.offers, offers.slice(0, 4));
  assert.deepEqual((await t.command(1, sync)).offers, offers);
  assert.equal(index.games.length, 6);
  assert.deepEqual(await t.command(0, create("fuse")), { ok: false, code: "UNAUTHORIZED" });
  assert.deepEqual(await t.command(0, { ...create("fog"), source: area }), {
    ok: false,
    code: "BAD_COMMAND",
  });
  assert.equal(t.rows.size, 0);
  for (const [i, game] of index.games.entries()) {
    const source = { ...area };
    const { roomId, locator } = await t.open(game, i, source);
    source.channelId = "999";
    assert.equal(locator, null);
    const s = index.seat(t.players[i].id);
    assert.deepEqual(s, {
      roomId,
      game,
      host: true,
      owner: t.players[i].id,
      roster: [t.players[i].id],
      statuses: ["online"],
      publicSlots: 0,
      mode: "friends",
      locked: false,
      remaining: [2, 1, 3, 3, 4, 3][i],
      pending: [],
      revision: 1,
      playing: false,
      members: 1,
      capacity: [3, 2, 4, 4, 5, 4][i],
      source: area,
      digest: digest(t.rows.get(roomId).snapshot.locator),
    });
    s.source.parentId = "998";
    assert.deepEqual(t.seat(i).source, area);
    const sync = await t.command(i, { type: "sync" });
    assert.equal(sync.room.locator, null);
    assert.doesNotMatch(JSON.stringify(sync), /"(?:source|guildId|channelId|parentId|digest)":/);
  }
  assert.deepEqual(index.summary(), { waiting: 6, playing: 0, online: 7 });
  await t.restart();
  for (const [i, game] of index.games.entries()) {
    await t.presence(i);
    assert.equal(t.seat(i).game, game);
    assert.deepEqual(t.seat(i).source, area);
    assert.equal(t.view(i).locator, null);
  }
  await t.runtime().pause();
});

for (const game of ["fuse", "fog"]) {
  test(`${game} 原帖定向邀请只给目标账号兑换一次，转发不消耗，落位前仍须有效`, async () => {
    const t = await setup();
    const index = t.directory();
    const actors = t.players.map((_, i) => String(200 + i));
    const entry = friendEntry({
      store: entryMemory(t.clock, async (id) => t.players[actors.indexOf(id)]?.id ?? null),
      origin: "https://example.invalid",
      guildId: area.guildId,
      allowed: (channel) => [area.channelId, "104"].includes(channel),
      now: t.clock,
    });
    let interaction = 0;
    const request = (op, i, fields = {}) =>
      entry.request(
        { ...area, op, actorId: actors[i], interactionId: String(++interaction), ...fields },
        index,
      );
    const take = (ticket, i) => {
      assert.equal(ticket.status, "ok");
      const key = new URL(ticket.link).hash.slice("#locator=".length);
      return entry.take(digest(key), actors[i]);
    };
    const build = await request("create", 0, { game });
    assert.equal(await take(build, 1), null);
    const host = await take(build, 0);
    assert.equal(host.kind, "seat");
    assert.equal(await take(build, 0), null);
    assert.deepEqual(build.team.memberIds, [actors[0]]);
    assert.equal(t.view(0), null);
    assert.deepEqual(t.rows.get(build.team.id).snapshot.source, area);
    assert.equal((await request("invite", 0, { channelId: "104" })).status, "wrong_area");
    const claim = (i, ticket) =>
      index.claim(t.players[i], ticket, () => entry.valid(ticket, actors[i]));
    const invite = async (i) => {
      const offer = await request("invite", 0, { targetId: actors[i] });
      assert.equal(offer.status, "invited");
      const { inviteId } = offer;
      assert.equal((await request("join", i, { inviteId, parentId: "105" })).status, "forbidden");
      assert.equal((await request("join", 4, { inviteId })).status, "forbidden");
      const link = await request("join", i, { inviteId });
      assert.equal(await take(link, 4), null);
      const redeemed = (await Promise.all([take(link, i), take(link, i)])).filter(Boolean);
      assert.equal(redeemed.length, 1);
      const [ticket] = redeemed;
      assert.equal(ticket.kind, "seat");
      assert.equal(t.seat(i).roomId, build.team.id);
      assert.equal(t.view(i), null);
      return () => claim(i, ticket);
    };
    const enter = await invite(1);
    assert(await enter());
    assert(!t.view(1).members[0].online);
    assert(await claim(0, host));
    assert.equal((await request("invite", 1)).status, "not_host");
    const late = await invite(2);
    t.at(300000);
    assert(await late(), "接受后进入不依赖原邀请有效期");
    const transferred = await invite(3);
    await t.send(0, "leave");
    assert(await transferred(), "房主移交不能撤掉已加入的队员");
    assert.equal(t.seat(1).members, 3);
    assert.equal((await request("invite", 1)).status, "ok");
    await t.runtime().pause();
  });
}

for (const [game, count] of [
  ["fuse", 2],
  ["fuse", 3],
  ["fuse", 4],
  ["fuse", 5],
  ["fog", 4],
]) {
  test(`${game} ${count} 席按实际人数开局，目录不再给摘要，保留本人和观战投影`, async () => {
    const t = await setup();
    const { roomId } = await t.open(game);
    const key = t.seat(0).digest;
    for (let i = 1; i < count; i++) {
      assert(await t.join(i, key));
      assert.equal(t.seat(i).digest, null);
      assert.equal(t.view(i).self, i);
    }
    assert.equal(t.seat(0).digest, count === t.seat(0).capacity ? null : key);
    for (let i = 0; i < count; i++) await t.send(i, "ready");
    assert.equal(t.seat(0).digest, null);
    assert.deepEqual(t.directory().summary(), { waiting: 0, playing: 1, online: 7 });
    assert.equal(await t.join(count, key), false);
    const before = t.view(0);
    assert.equal(before.frame.seats.length, count);
    assert.equal(before.frame.clock.deadline, 30000);
    const hand = (v) => (game === "fog" ? v.frame.view.game.hand : v.frame.view.self.hand);
    assert.equal(hand(before).length, game === "fog" ? 5 : 8);
    const watch = t.runtime().spectatorView(roomId);
    assert.equal(watch.frame.view.self, null);
    assert.doesNotMatch(JSON.stringify([watch, t.seat(0)]), /"(?:hand|ownFuses)":/);
    assert.doesNotMatch(
      JSON.stringify([before, watch]),
      /"(?:source|guildId|channelId|parentId|digest)":/,
    );
    await t.restart();
    for (let i = 0; i < count; i++) await t.presence(i);
    assert.deepEqual(hand(t.view(0)), hand(before));
    assert.equal(t.view(0).gameId, before.gameId);
    assert.equal(t.seat(0).digest, null);
    for (let i = 0; i < count - 1; i++) await t.send(i, "leave");
    const last = count - 1;
    assert.equal(t.view(last).phase, "finished");
    assert.equal(t.seat(last).digest, null);
    assert.deepEqual(t.directory().summary(), { waiting: 0, playing: 0, online: 7 });
    assert.equal((await t.send(last, "again")).locator, null);
    assert.deepEqual(t.seat(last).source, area);
    assert(t.seat(last).host && t.seat(last).digest && t.seat(last).digest !== key);
    assert(await t.join(0, t.seat(last).digest));
    await t.runtime().pause();
  });
}

test("同账号跨桌不重复，排队失效不落位，最后一席只有一个赢家", async () => {
  const t = await setup();
  await t.open("fog");
  await t.open("fuse", 6);
  const key = t.seat(0).digest;
  assert.equal(await t.join(6, key), false);
  assert.equal(t.seat(6).game, "fuse");
  for (const i of [1, 2]) assert(await t.join(i, key));
  for (const i of [0, 1]) assert.equal((await t.send(i, "ready")).phase, "waiting");
  // 将第三席的准备卡在日志写入。邀请先入队，实际落位前再失效。
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const save = t.db.save;
  t.db.save = async (change) => {
    if (change.event.kind === "ready") {
      entered.resolve();
      await release.promise;
    }
    await save(change);
  };
  const ready = t.send(2, "ready");
  await entered.promise;
  let valid = true;
  const pending = t.join(3, key, () => valid);
  valid = false;
  release.resolve();
  const before = await ready;
  assert.equal(before.phase, "waiting");
  assert.equal(await pending, false);
  assert.deepEqual(t.view(2), before);
  assert.equal(t.seat(3), null);
  const won = await Promise.all([t.join(3, key), t.join(4, key)]);
  assert.equal(won.filter(Boolean).length, 1);
  assert.equal(t.seat(0).digest, null);
  assert.equal(t.view(0).members.length, 4);
  assert(t.view(0).members.every((m) => !m.ready));
  assert.equal(t.seat(won[0] ? 4 : 3), null);
  await t.runtime().pause();
});

test("无人在线时占位席不能邀请，首位接回者接任，读取目录不续空闲期", async () => {
  const t = await setup();
  await t.open("fuse");
  const key = t.seat(0).digest;
  for (const i of [1, 2]) {
    assert(await t.join(i, key));
    await t.presence(i, false);
  }
  await t.send(0, "leave");
  assert.equal(t.seat(1).host, false);
  assert.equal(t.seat(1).digest, null);
  await t.presence(2);
  assert(t.seat(2).host && t.seat(2).digest);
  assert.equal(await t.join(3, key), false);
  await t.presence(1);
  t.at(1799999);
  assert(t.seat(2).digest);
  t.at(1800000);
  assert.equal(t.seat(2)?.digest ?? null, null);
  await t.runtime().pulse();
  assert.equal(t.rows.size, 0);
  await t.runtime().pause();
});

test("本机非 Discord 模式仍可使用旧定位值", async () => {
  const t = await setup(false);
  const { locator } = await t.open("fuse");
  assert(locator);
  assert(await t.join(1, digest(locator)));
  assert(!("source" in t.seat(0)));
  await t.runtime().pause();
});

test("房主保座恰好到期时停止签邀，落位前房主已移交则旧摘要失效", async () => {
  const t = await setup();
  await t.open("fog");
  const key = t.seat(0).digest;
  assert(await t.join(1, key));
  await t.presence(0, false);
  t.at(119999);
  assert.equal(t.seat(0).digest, key);
  t.at(120000);
  assert.equal(t.seat(0).digest, null);
  assert.equal(await t.join(2, key), false);
  assert.equal(t.seat(0), null);
  assert(t.seat(1).host && t.seat(1).digest && t.seat(1).digest !== key);
  assert.deepEqual(t.seat(1).source, area);
  const stopping = t.runtime().pause();
  assert.equal(t.seat(1), null);
  await stopping;
});

async function parties() {
  const t = await setup();
  t.db.move = async (from, to) => {
    await t.db.save(from);
    await t.db.save(to);
    return true;
  };
  const actors = t.players.map((_, i) => String(300 + i));
  const entry = friendEntry({
    store: entryMemory(t.clock, async (id) => t.players[actors.indexOf(id)]?.id ?? null),
    origin: "https://example.invalid",
    guildId: area.guildId,
    allowed: (channel) => [area.channelId, "108"].includes(channel),
    now: t.clock,
  });
  let n = 0;
  const request = (op, i, fields = {}) =>
    entry.request(
      { ...area, op, actorId: actors[i], interactionId: String(++n), ...fields },
      t.directory(),
    );
  async function enter(i) {
    const { link } = await request("mine", i);
    const ticket = await entry.take(
      digest(new URL(link).hash.slice("#locator=".length)),
      actors[i],
    );
    assert(ticket);
    assert(await t.directory().claim(t.players[i], ticket, () => entry.valid(ticket, actors[i])));
  }
  return { ...t, actors, request, enter, entry };
}

test("同区游戏、浏览和快速加入都排除本人混合房，其他桌仍须确认切换", async () => {
  const t = await parties(),
    r = t.request;
  const game = "m2";
  const first = await r("inviteMany", 0, { game, targetIds: t.actors.slice(1, 3) });
  const switchFrom = first.teamId;
  await r("recruit", 0, { teamId: switchFrom });
  assert.equal((await r("join", 1)).status, "ok");
  assert.equal((await r("recruitState", 0, { teamId: switchFrom })).publicSlots, 1);
  for (const i of [0, 1]) {
    const menu = await r("game", i, { game });
    const browse = await r("browse", i, { game });
    const quick = await r("quick", i);
    assert.equal(menu.available, 0);
    assert.equal(menu.remaining, i === 0 ? 1 : undefined);
    assert.deepEqual(browse.rooms, []);
    assert.equal(quick.status, "no_room");
    for (const result of [menu, browse, quick]) {
      assert.equal(result.hasSeat, true);
      assert.doesNotMatch(JSON.stringify(result), /teamId|hostId|memberIds|pending|link/);
    }
  }
  assert.equal((await r("game", 3, { game })).available, 1);
  assert.equal((await r("browse", 3)).rooms[0].mode, "mixed");
  assert.equal((await r("browse", 1, { channelId: "108" })).hasSeat, undefined);
  assert.equal((await r("game", 0, { game, channelId: "108" })).remaining, undefined);
  assert.equal((await r("game", 0, { game: "d1" })).remaining, undefined);
  const { teamId } = await r("create", 3, { game, recruit: true });
  assert.equal((await r("game", 1, { game })).available, 1);
  assert.deepEqual(
    (await r("browse", 1)).rooms.map((row) => row.teamId),
    [teamId],
  );
  assert.deepEqual((await r("browse", 1, { game: "d1" })).rooms, []);
  const proposal = await r("quick", 1, { game });
  assert.equal(proposal.status, "confirm_switch");
  assert.equal(proposal.teamId, teamId);
  assert.equal(proposal.switchFrom, switchFrom);
  assert.equal(t.seat(1).roomId, switchFrom);
  await t.runtime().pause();
});

test("通用加入在接受后指回原席，新邀请优先确认，显式旧卡不能换取入口", async () => {
  const t = await parties(),
    r = t.request;
  const { teamId: switchFrom } = await r("create", 0, { game: "x1" });
  const { inviteId } = await r("invite", 0, { targetId: t.actors[1] });
  assert.equal((await r("join", 1, { inviteId })).status, "ok");
  const returned = await r("join", 1);
  assert.equal(returned.status, "occupied");
  assert.doesNotMatch(JSON.stringify(returned), /teamId|memberIds|link|inviteId/);
  assert.equal((await r("join", 1, { inviteId })).status, "expired");
  const elsewhere = await r("join", 1, { channelId: "108" });
  assert.equal(elsewhere.status, "wrong_area");
  assert.doesNotMatch(JSON.stringify(elsewhere), /teamId|memberIds|link|inviteId|"game"/);
  const { teamId } = await r("create", 2, { game: "d1" });
  const fresh = await r("invite", 2, { targetId: t.actors[1] });
  assert.equal((await r("join", 0, { inviteId: fresh.inviteId })).status, "forbidden");
  const proposal = await r("join", 1);
  assert.equal(proposal.status, "confirm_switch");
  assert.equal(proposal.inviteId, fresh.inviteId);
  assert.equal(proposal.switchFrom, switchFrom);
  assert.equal(proposal.teamId, teamId);
  t.at(300000);
  assert.equal((await r("join", 1)).status, "occupied");
  const expired = await r("join", 1, { inviteId: fresh.inviteId });
  assert.equal(expired.status, "expired");
  assert.equal(expired.link, undefined);
  assert.equal((await r("mine", 1)).teamId, switchFrom);
  await t.runtime().pause();
});

test("同帖混合组局，预留与公开末席独立，拒绝/取消/过期释放，锁房和撤卡分开", async () => {
  const t = await parties(),
    r = t.request;
  assert.equal((await r("friends", 0, { game: "m2" })).remaining, 3);
  assert.equal(t.rows.size, 0);
  assert.equal((await r("inviteMany", 0, { game: "m2", targetIds: [] })).status, "forbidden");
  assert.equal(t.rows.size, 0);
  const first = await r("inviteMany", 0, { game: "m2", targetIds: t.actors.slice(1, 3) });
  assert.equal(first.status, "ok");
  assert.equal(first.invitations.length, 2);
  assert.equal(first.team.mode, "friends");
  assert.equal(first.team.seats[0].status, "reserved");
  const teamId = first.team.id;
  assert.deepEqual((await r("browse", 3)).rooms, []);
  const mixed = await r("recruit", 0, { teamId });
  assert.equal(mixed.team.publicSlots, 1);
  assert.equal(mixed.team.mode, "mixed");
  assert.equal(mixed.team.recruiting, true);
  const cross = { teamId, channelId: "108", game: "m2" };
  assert.deepEqual((await r("browse", 3, cross)).rooms, []);
  assert.equal((await r("publicJoin", 3, cross)).status, "no_room");
  assert.equal((await r("recruitState", 3, cross)).status, "no_room");
  const publicInfo = await r("recruitState", 3, { teamId });
  assert.equal(publicInfo.publicSlots, 1);
  assert.equal(publicInfo.hostId, t.actors[0]);
  assert.doesNotMatch(JSON.stringify(publicInfo), /memberIds|roster|pending|locator|link/);
  const race = await Promise.all([3, 4].map((i) => r("publicJoin", i, { teamId, game: "m2" })));
  assert.deepEqual(race.map((x) => x.status).sort(), ["full", "ok"]);
  const joined = race.find((x) => x.status === "ok");
  assert.deepEqual(joined.team.pending, []);
  assert.equal(joined.remaining, 0);
  assert.equal((await r("mine", 0)).team.pending.length, 2);
  assert.equal((await r("quick", 5)).status, "no_room");
  assert.equal((await r("decline", 1, { inviteId: first.invitations[0].inviteId })).status, "ok");
  assert.equal((await r("browse", 5)).rooms[0].publicSlots, 1);
  assert.equal((await r("join", 2, { inviteId: first.invitations[1].inviteId })).status, "ok");
  assert.equal((await r("withdraw", 0, { teamId })).team.recruiting, false);
  assert.equal((await r("recruitState", 5, { teamId })).status, "no_room");
  assert.equal((await r("browse", 5)).rooms[0].mode, "public");
  const reserve = await r("invite", 0, { targetId: t.actors[5] });
  assert.equal(reserve.status, "invited");
  assert.equal((await r("quick", 6)).status, "no_room");
  assert.equal(
    (await r("cancelInvite", 0, { teamId, inviteId: reserve.inviteId })).team.publicSlots,
    1,
  );
  assert.notEqual((await r("join", 5, { inviteId: reserve.inviteId })).status, "ok");
  assert.equal((await r("lock", 0, { teamId })).team.publicSlots, 0);
  assert.equal((await r("quick", 6)).status, "no_room");
  assert.equal((await r("unlock", 0, { teamId })).team.publicSlots, 1);
  assert.equal((await r("invite", 0, { targetId: t.actors[6] })).status, "invited");
  t.at(300000);
  assert.equal((await r("browse", 5)).rooms[0].publicSlots, 1);
  assert.equal((await r("stopPublic", 0, { teamId })).team.mode, "friends");
  assert.equal((await r("quick", 5)).status, "no_room");
  await t.runtime().pause();
});

test("有明确确认才可换队，目标抢满和事务失败均保留旧席，公开房重启状态一致", async () => {
  const t = await parties(),
    r = t.request;
  const { teamId: from } = await r("create", 0, { game: "d1" });
  const { teamId: to } = await r("create", 1, { game: "x1", recruit: true });
  const proposed = await r("quick", 0, { game: "x1" });
  assert.equal(proposed.status, "confirm_switch");
  assert.deepEqual([proposed.teamId, proposed.switchFrom], [to, from]);
  assert.equal(t.seat(0).roomId, from);
  await t.restart();
  assert.equal((await r("browse", 2)).rooms[0].teamId, to);
  assert.equal(
    await t
      .directory()
      .enter(t.players[2].id, to, area, live, { game: "m1", revision: "normal", target: "unused" }),
    false,
  );
  assert.equal(t.seat(2), null);
  const commit = t.db.move;
  t.db.move = async () => false;
  const confirm = { teamId: to, switchFrom: from, game: proposed.game };
  const refused = await r("publicJoin", 0, confirm);
  assert.equal(refused.status, "full");
  assert.equal(refused.hasSeat, true);
  assert.equal(t.seat(0).roomId, from);
  assert.equal(t.seat(1).members, 1);
  t.db.move = commit;
  assert.equal((await r("quick", 2, { game: "x1" })).status, "ok");
  const taken = await r("publicJoin", 0, confirm);
  assert.equal(taken.status, "full");
  assert.equal(taken.hasSeat, true);
  assert.equal(t.seat(0).roomId, from);
  assert.equal((await r("teamLeave", 2, { teamId: to })).status, "ok");
  const switched = await r("publicJoin", 0, confirm);
  assert.equal(switched.status, "ok");
  assert.equal(switched.teamId, to);
  assert.equal(t.rows.size, 1);
  assert.equal(t.seat(0).roomId, to);
  assert.equal((await r("teamDisband", 0, { teamId: from })).status, "expired");
  await t.runtime().pause();
});

test("停机恰在换桌两把房锁之间，两桌均可写停点，未成交的确认不释放原席", async () => {
  const t = await parties(),
    r = t.request;
  const { teamId: switchFrom } = await r("create", 0, { game: "m2" });
  const { teamId } = await r("create", 1, { game: "x1", recruit: true });
  const moving = t.directory().enter(t.players[0].id, teamId, area, live, {
    switchFrom,
    game: "x1",
    revision: "normal",
    target: digest(t.actors[0]),
  });
  const [moved] = await Promise.all([moving, t.restart()]);
  assert.equal(moved, false);
  assert.equal(t.seat(0).roomId, switchFrom);
  assert.equal(t.seat(1).roomId, teamId);
  assert.equal(t.seat(1).publicSlots, 1);
  await t.runtime().pause();
});

test("招募卡和换桌确认只认本次发布，撤回与过期不影响大厅加入", async () => {
  const t = await parties(),
    r = t.request;
  const { teamId: switchFrom } = await r("create", 0, { game: "x1", recruit: true });
  assert.equal((await r("quick", 0)).status, "no_room");
  const game = "m1";
  const { teamId } = await r("create", 1, { game, recruit: true });
  assert.equal((await r("quick", 0)).teamId, teamId);
  const state = () => r("recruitState", 0, { teamId });
  const initial = await state();
  const card = { teamId, game, recruitVersion: initial.recruitVersion };
  const confirm = { ...card, switchFrom };
  assert.equal(initial.recruitUntil, 600);
  assert.ok(Number.isSafeInteger(card.recruitVersion) && card.recruitVersion > 0);
  const proposed = await r("publicJoin", 0, card);
  assert.equal(proposed.status, "confirm_switch");
  assert.equal(proposed.recruitVersion, card.recruitVersion);
  assert.equal((await r("publicJoin", 2, card)).status, "ok");
  assert.equal((await state()).recruitVersion, card.recruitVersion);
  await r("withdraw", 1, { teamId });
  assert.equal((await r("publicJoin", 0, confirm)).status, "expired");
  await r("recruit", 1, { teamId });
  const fresh = await state();
  assert.equal(fresh.recruitUntil, initial.recruitUntil);
  assert.notEqual(fresh.recruitVersion, card.recruitVersion);
  assert.equal((await r("publicJoin", 0, confirm)).status, "expired");
  assert.equal((await r("publicJoin", 3, card)).status, "expired");
  assert.equal(t.seat(0).roomId, switchFrom);
  const queued = t.directory().enter(t.players[3].id, teamId, area, live, {
    game,
    revision: "normal",
    target: digest(t.actors[3]),
    recruitVersion: fresh.recruitVersion,
  });
  t.at(600000);
  assert.equal(await queued, false);
  assert.equal(t.seat(3), null);
  assert.equal(
    (await r("publicJoin", 3, { ...card, recruitVersion: fresh.recruitVersion })).status,
    "expired",
  );
  assert.equal((await r("publicJoin", 3, { teamId, game })).status, "ok");
  await t.runtime().pause();
});

test("换桌确认绑定目标玩法，开局后拒绝移出，结算转让不改变原房和结果", async () => {
  const t = await parties(),
    r = t.request;
  const { teamId: switchFrom } = await r("create", 0, { game: "m1" });
  const { teamId } = await r("create", 1, { game: "x1", recruit: true });
  const proposed = await r("quick", 0, { game: "x1" });
  assert.equal(proposed.status, "confirm_switch");
  const confirm = { teamId, switchFrom, game: proposed.game };
  assert.equal((await r("quick", 2)).status, "ok");
  for (const i of [1, 2]) {
    const before = await t.command(i, { type: "sync" });
    assert.equal(before.ok, true);
    assert.equal(before.room, null);
  }
  for (const i of [1, 2]) await t.enter(i);
  const toSecond = { teamId, targetId: t.actors[2] };
  await t.presence(2, false);
  assert.notEqual((await r("transfer", 1, toSecond)).status, "ok");
  await t.presence(2);
  await t.send(1, "ready");
  await t.send(2, "ready");
  assert.equal(t.view(1).phase, "playing");
  assert.notEqual((await r("transfer", 1, toSecond)).status, "ok");
  assert.notEqual((await r("kick", 1, toSecond)).status, "ok");
  t.at(600000);
  await t.runtime().pulse();
  const finished = t.view(1);
  assert.equal(finished.phase, "finished");
  assert.notEqual((await r("kick", 1, toSecond)).status, "ok");
  const moved = await r("transfer", 1, toSecond);
  assert.equal(moved.team.finished, true);
  assert.equal(moved.team.hostId, t.actors[2]);
  assert.equal(t.view(1).host, 1);
  assert.equal(t.view(1).gameId, finished.gameId);
  const legacy = Object.assign(() => true, {
    canDisplay: (id, game) => id !== t.players[1].id || game !== "fuse",
  });
  const propose = (i) => {
    const { roomId, gameId, readyEpoch } = t.view(i);
    return {
      type: "change",
      roomId,
      gameId,
      readyEpoch,
      actionId: randomUUID(),
      game: "fuse",
      accept: true,
    };
  };
  const before = t.view(2);
  assert.equal((await t.command(2, propose(2), legacy)).code, "ROOM_UNAVAILABLE");
  assert.deepEqual(t.view(2), before);
  assert((await t.command(2, propose(2))).ok);
  assert.equal((await t.command(1, propose(1), legacy)).code, "ROOM_UNAVAILABLE");
  assert.equal(t.view(2).gameId, before.gameId);
  assert((await t.command(2, { ...propose(2), accept: false })).ok);
  for (const i of [2, 1]) {
    const { readyEpoch, roomId, gameId } = t.view(i);
    const result = await t.command(i, {
      type: "change",
      roomId,
      gameId,
      readyEpoch,
      actionId: randomUUID(),
      game: "d1",
      accept: true,
    });
    assert(result.ok, result.code);
  }
  assert.equal(t.view(1).game, "d1");
  assert.equal(t.view(1).roomId, teamId);
  assert.equal(t.view(1).epoch, finished.epoch + 1);
  assert.equal(t.seat(1).mode, "friends");
  assert.equal(t.seat(1).recruitUntil, undefined);
  assert.equal(t.seat(1).publicSlots, 0);
  assert.deepEqual(t.seat(1).pending, []);
  assert.equal((await r("publishRoom", 2, { teamId })).team.publicSlots, 1);
  assert.notEqual((await r("publicJoin", 0, confirm)).status, "ok");
  assert.notEqual((await r("publicJoin", 0, { teamId, switchFrom })).status, "ok");
  assert.equal(t.seat(0).roomId, switchFrom);
  assert.equal((await r("publicJoin", 0, { ...confirm, game: "d1" })).status, "ok");
  assert.equal(t.seat(0).roomId, teamId);
  await t.runtime().pause();
});

test("私邀切换同样确认，明确停止不因过期或再招募变化，批量邀请不重复或超占", async () => {
  const t = await parties(),
    r = t.request;
  const { teamId } = await r("create", 0, { game: "d1", recruit: true });
  const { teamId: switchFrom } = await r("create", 1, { game: "fog" });
  const offers = await Promise.all(
    [1, 2, 3].map((i) => r("invite", 0, { targetId: t.actors[i], teamId })),
  );
  assert.equal(offers.filter((x) => x.status === "invited").length, 2);
  assert.equal((await r("mine", 0)).team.pending.length, 2);
  const inviteId = offers[0].inviteId;
  assert.equal((await r("join", 1, { inviteId })).status, "confirm_switch");
  assert.equal((await r("join", 1, { inviteId, switchFrom })).status, "ok");
  assert.equal(t.rows.size, 1);
  assert.equal((await r("stopPublic", 0, { teamId })).status, "ok");
  t.at(301000);
  assert.equal((await r("quick", 4)).status, "no_room");
  const listed = await r("publishRoom", 0, { teamId });
  assert.equal(listed.team.publicSlots, 1);
  assert.equal(listed.team.recruiting, false);
  await r("recruit", 0, { teamId });
  t.at(901000);
  assert.equal((await r("recruitState", 5, { teamId })).status, "no_room");
  assert.equal((await r("quick", 4)).status, "ok");
  await t.runtime().pause();
});

test("同区观战须房主明确开启，只有在局公开帧，关停和切换权限均不改游戏", async () => {
  const t = await parties();
  const r = t.request;
  const game = "x1";
  const { teamId } = await r("create", 0, { game });
  assert.equal((await r("watchList", 2)).status, "ok");
  assert.deepEqual((await r("watchList", 2)).spectating, []);
  const invitation = await r("invite", 0, { targetId: t.actors[1] });
  assert.equal((await r("join", 1, { inviteId: invitation.inviteId })).status, "ok");
  assert.equal((await r("openWatch", 1, { teamId, game })).status, "not_host");
  assert.equal((await r("openWatch", 0, { teamId, game, channelId: "108" })).status, "wrong_area");
  assert.equal((await r("openWatch", 0, { teamId, game })).team.watchable, true);
  const firstRef = t.rows.get(teamId).snapshot.watchRef;
  assert.match(firstRef, /^[\w-]{22}$/);
  assert.equal((await r("closeWatch", 0, { teamId, game })).team.watchable, undefined);
  await r("openWatch", 0, { teamId, game });
  assert.equal((await r("lock", 0, { teamId })).team.watchable, undefined);
  assert.notEqual((await r("openWatch", 0, { teamId, game })).status, "ok");
  await r("unlock", 0, { teamId });
  await r("openWatch", 0, { teamId, game });
  assert.deepEqual((await r("watchList", 2)).spectating, []);
  await t.restart();
  assert.equal((await r("mine", 0)).team.watchable, true);
  for (const i of [0, 1]) {
    await t.enter(i);
    await t.presence(i);
    await t.send(i, "ready");
  }
  assert.equal(t.view(0).phase, "playing");
  const publicList = await r("watchList", 2);
  assert.equal(publicList.pages, 1);
  const { ref } = publicList.spectating[0];
  assert.notEqual(ref, firstRef);
  assert.deepEqual(publicList.spectating, [{ teamId, ref, game, count: 2 }]);
  assert.deepEqual((await r("watchList", 2, { channelId: "108" })).spectating, []);
  assert.deepEqual((await r("watchList", 2, { parentId: "109" })).spectating, []);
  assert.deepEqual((await r("watchList", 2, { game: "d1" })).spectating, []);
  const fields = { game, teamId, watchRef: ref };
  for (const changed of [{ watchRef: firstRef }, { game: "fog" }, { channelId: "108" }])
    assert.equal((await r("watch", 2, { ...fields, ...changed })).link, undefined);
  assert.equal((await r("watch", 0, fields)).status, "occupied");
  const before = structuredClone(t.rows.get(teamId));
  const result = await r("watch", 2, fields);
  assert.equal(result.status, "ok");
  assert.doesNotMatch(JSON.stringify(result), /memberIds|hostId|teamId|reservation|roster/);
  const key = digest(new URL(result.link).hash.slice("#locator=".length));
  assert.equal(await t.entry.take(key, t.actors[3], true), null);
  assert.equal(await t.entry.take(key, t.actors[2]), null);
  const ticket = await t.entry.take(key, t.actors[2], true);
  assert.equal(ticket.kind, "watch");
  assert.equal(await t.entry.take(key, t.actors[2], true), null);
  assert.equal(await t.directory().claim(t.players[0], ticket, live), false);
  const observe = (i, proof = ticket) => t.directory().observe(t.players[i].id, proof);
  assert.equal(observe(0), null);
  assert.equal(observe(2, { ...ticket, ref: firstRef }), null);
  assert.deepEqual(observe(2).packet, t.runtime().spectatorView(teamId));
  assert.deepEqual(t.rows.get(teamId), before);
  assert.equal(t.seat(2), null);
  assert.equal(t.view(2), null);
  assert.equal((await r("browse", 2)).rooms.length, 0);
  assert.equal((await r("quick", 2)).status, "no_room");
  const events = [];
  t.runtime().onWatchChange = (id) => events.push(id);
  const red = t.view(0).frame.view.red;
  async function act(action) {
    const { gameId, stateVersion } = t.view(red);
    const answer = await t.command(red, {
      type: "act",
      actionId: randomUUID(),
      roomId: teamId,
      gameId,
      expectedVersion: stateVersion,
      action,
    });
    assert.equal(answer.ok, true, answer.code);
  }
  await act({ type: "move", from: "h2", to: "e2" });
  assert.deepEqual(events, [teamId]);
  const visible = observe(2);
  await act({ type: "requestUndo" });
  assert.deepEqual(events, [teamId]);
  assert.deepEqual(observe(2), visible);
  await t.send(1, "leave");
  assert.equal(observe(2).packet.phase, "finished");
  assert.deepEqual((await r("watchList", 3)).spectating, []);
  await t.send(0, "again");
  assert.equal(observe(2), null);
  assert.equal(t.rows.get(teamId).snapshot.watchRef, undefined);
  await t.runtime().pause();
});

test("同区观战回退旧版后再次升级，等待房照常恢复但不继承已过时的授权", async () => {
  const t = await parties();
  for (const i of [0, 1]) {
    const { teamId } = await t.request("create", i, { game: "x1" });
    await t.request("openWatch", i, { teamId, game: "x1" });
    assert.equal(t.seat(i).watchable, true);
  }
  const ids = [...t.rows.keys()];
  await t.restart(() => {
    // 旧版能保留陌生字段，却不会更新观战许可。模拟旧版恢复、锁房及再次停写。
    for (const row of t.rows.values()) {
      row.revision += 3;
      row.snapshot.revision = row.revision;
    }
    t.rows.get(ids[0]).snapshot.locked = true;
  });
  assert.deepEqual([...t.rows.keys()], ids);
  for (const i of [0, 1]) {
    assert.equal(t.seat(i).roomId, ids[i]);
    assert.equal(t.seat(i).watchable, undefined);
  }
  assert.equal(t.rows.get(ids[0]).snapshot.locked, true);
  await t.runtime().pause();
});

test("同区观战旧玩法开关不能影响换桌后的等待房", async () => {
  const t = await parties();
  const { teamId } = await t.request("create", 0, { game: "x1" });
  for (const game of [undefined, "m2"])
    assert.notEqual((await t.request("openWatch", 0, { teamId, game })).status, "ok");
  const owner = t.players[0].id;
  assert.equal(
    await t
      .directory()
      .manage(owner, teamId, live, { op: "openWatch", game: "m1", revision: "normal" }),
    false,
  );
  assert.equal(t.seat(0).watchable, undefined);
  await t.runtime().pause();
});

test("同区观战领取许可后在别桌入队再离开，不恢复之前的观战", async () => {
  const t = await parties();
  const actor = t.actors[2];
  const sample = {
    ...area,
    kind: "watch",
    ref: "w".repeat(22),
    roomId: randomUUID(),
    game: "fog",
    revision: "normal",
    actorId: actor,
    until: 300000,
  };
  const saved = await t.entry.bindWatch(sample, "synthetic", 900000);
  assert.ok(saved);
  assert.deepEqual(await t.entry.resumeWatch("synthetic", actor), saved);
  assert.equal(await t.entry.resumeWatch("other", actor), null);
  assert.equal(await t.entry.resumeWatch("synthetic", t.actors[3]), null);
  const { teamId } = await t.request("create", 2, { game: "m1" });
  assert.ok(teamId);
  assert.equal((await t.request("teamLeave", 2, { teamId })).status, "ok");
  assert.equal(await t.entry.resumeWatch("synthetic", actor), null);
  await t.runtime().pause();
});

test("同区观战拒绝已离座但原局尚在保座的账号，不给无法使用的入口", async () => {
  const t = await parties();
  const { roomId } = await t.open("m2");
  for (const i of [1, 2, 3]) assert.ok(await t.join(i, t.seat(0).digest));
  for (const i of [0, 1, 2, 3]) await t.send(i, "ready");
  await t.send(0, "leave");
  assert.equal(t.seat(0), null);
  assert.ok(t.rows.get(roomId).snapshot.held.some((p) => p.id === t.players[0].id));
  assert.equal((await t.request("watchList", 0)).status, "occupied");
  assert.equal(
    (await t.request("watch", 0, { game: "fog", teamId: randomUUID(), watchRef: "f".repeat(22) }))
      .status,
    "occupied",
  );
  await t.runtime().pause();
});

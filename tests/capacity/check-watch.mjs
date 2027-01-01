// 六桌各一桌只走内存目录和真实投影。无监听、无数据库、无真实身份或外部请求。
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { assembleSix } from "@odysseia/server/four/runtime";
import { freePlan, loadFreeEngine } from "../free-v2-01/free-private.mjs";
import { socialLoad, webLoad } from "./club.mjs";
import { planSix } from "./mixed.mjs";
import { addSpectators, openingBroadcast } from "./spectators.mjs";
import { publicValidator, teams } from "./watch-fixture.mjs";

// 仅本测试解析本仓 TypeScript，以免本地验证要求先构建六款和服务。
async function fixture() {
  const root = new URL("../../", import.meta.url);
  const files = {
    "@odysseia/server/friend-entry": "apps/server/src/friend-entry.ts",
    "@odysseia/core/room-social": "packages/core/src/room-social.ts",
    "@odysseia/doudizhu": "games/doudizhu/src/index.ts",
    "@odysseia/xiangqi": "games/xiangqi/src/index.ts",
    "@odysseia/mahjong": "games/mahjong/src/index.ts",
    "@odysseia/bluff-deck/fog-harbor": "games/bluff-deck/src/fog-harbor.ts",
    "@odysseia/bomb-party": "games/bomb-party/src/index.ts",
    "@odysseia/game-sdk": "packages/game-sdk/src/index.ts",
  };
  const server = new URL("apps/server/src/", root);
  const source = Object.values(files)
    .filter((path) => !path.startsWith("apps/"))
    .map((path) => new URL(".", new URL(path, root)).href);
  const hook = registerHooks({
    load(url, context, next) {
      if (url !== new URL("rooms.ts", server).href) return next(url, context);
      // 真实房间模块含构造器参数属性。只在读取它时启用 Node 24 自带转换。
      return {
        shortCircuit: true,
        format: "module",
        source: stripTypeScriptTypes(readFileSync(new URL(url), "utf8"), { mode: "transform" }),
      };
    },
    resolve(name, context, next) {
      if (
        context.parentURL?.startsWith(server.href) &&
        /^\.\/(provider|rooms|room-social|web-lobby|web-lobby-command)\.js$/.test(name)
      )
        return next(`${name.slice(0, -3)}.ts`, context);
      if (context.parentURL?.startsWith(root.href) && Object.hasOwn(files, name))
        return { shortCircuit: true, url: new URL(files[name], root).href };
      if (
        source.some((dir) => context.parentURL?.startsWith(dir)) &&
        /^\.\.?\/.*\.js$/.test(name)
      ) {
        const url = new URL(`${name.slice(0, -3)}.ts`, context.parentURL);
        assert(source.some((dir) => url.href.startsWith(dir)));
        return { shortCircuit: true, url: url.href };
      }
      return next(name, context);
    },
  });
  try {
    const { friendEntry } = await import("@odysseia/server/friend-entry");
    const { clubChannels } = await import(new URL("club-channels.ts", server));
    const d1 = await import("@odysseia/doudizhu");
    const x1 = await import("@odysseia/xiangqi");
    const mj = await import("@odysseia/mahjong");
    const { factory } = await assembleSix({
      installed: { d1, x1, m1: mj, m2: mj },
      freePlan,
      loadFreeEngine,
    });
    return { friendEntry, factory, clubChannels };
  } finally {
    hook.deregister();
  }
}

test("开局缺一席推送时即使本人回执正确也不能过档，收尾撤下监听", async () => {
  const socket = new EventEmitter();
  const stats = { expected: 0, received: 0, tables: 0 };
  await assert.rejects(
    openingBroadcast(
      { count: 1, clients: [{ socket }] },
      async () => ({ gameId: "new", epoch: 1 }),
      () => {},
      stats,
      () => {},
      1,
    ),
  );
  assert.deepEqual(stats, { expected: 1, received: 0, tables: 0 });
  assert.equal(socket.listenerCount("room:state"), 0);
});

test("300 人加 82 名独立观众，账号不重复也不占用玩家席", () => {
  const plan = planSix(300);
  const all = addSpectators(plan);
  assert.equal(all.length, 382);
  assert.equal(new Set(all.map((p) => p.id)).size, 382);
  assert.equal(plan.identities.length, 300);
  assert.equal(plan.tables.length, plan.viewers.length);
  for (const t of plan.tables) assert.equal(t.viewer.identities[0], all[t.viewer.offset]);
  assert.throws(() => addSpectators(plan));
});

function memory(all) {
  const ids = new Map(
    all.map(({ id, username }) => [id, { id: randomUUID(), displayName: username }]),
  );
  // 测试时钟始终固定，所有短期票据在本用例内有效。保留只写一次和消费语义。
  const entries = new Map();
  const actors = new Map([...ids].map(([actor, p]) => [p.id, actor]));
  const store = {
    account: async (id) => ids.get(id)?.id ?? null,
    members: async (members) => members.map((id) => actors.get(id) ?? ""),
    read: async (key) => entries.get(key) ?? null,
    async put(key, value, seconds, onlyNew) {
      if (seconds <= 0 || (onlyNew && entries.has(key))) return false;
      entries.set(key, value);
      return true;
    },
    async consume(key) {
      const value = entries.get(key);
      entries.delete(key);
      return value ?? null;
    },
  };
  const rows = new Map(),
    receipts = new Map();
  const db = {
    load: async () => [...rows.values()].map((r) => structuredClone(r)),
    receipt: async (owner, key) => receipts.get(owner + key) ?? null,
    async save({ record, members, receipts: writes }) {
      assert.equal(record.revision, (rows.get(record.id)?.revision ?? 0) + 1);
      assert(members.length);
      rows.set(record.id, JSON.parse(JSON.stringify(record)));
      for (const item of writes) receipts.set(item.owner + item.actionId, item.digest);
    },
  };
  return { ids, store, db };
}

test("真实六款开桌、按区观战票、纯公开判帧和停点恢复，合成账号仅驻留内存", async () => {
  const { factory, friendEntry } = await fixture();
  const validate = await publicValidator();
  const tables = planSix(50).tables.slice(0, 6);
  const plan = { tables, identities: tables.flatMap((t) => t.identities) };
  const all = addSpectators(plan);
  const { ids, store, db } = memory(all);
  const guildId = "102";
  const team = teams(tables, guildId);
  const live = () => true;
  const digest = (locator) => createHash("sha256").update(locator).digest("hex");
  let room, directory, entry, close;
  async function start() {
    room = factory(db, () => 10, live, true);
    await room.start();
    room.assertRestored();
    directory = room.directory(() => all.length, true);
    entry = friendEntry({
      store,
      origin: "http://127.0.0.1:5173",
      guildId,
      allowed: team.allowed,
      now: () => 10,
    });
    close = await team.attach(entry).listen(directory);
  }
  const sessions = new Map();
  function verify(t, actor, ticket) {
    const user = ids.get(actor);
    assert(!directory.seat(user.id));
    const seen = directory.observe(user.id, ticket);
    assert.equal(seen?.round, t.gameId);
    assert.equal(seen.packet.game, t.game);
    assert(validate(seen.packet, 1, 1));
    assert.equal(validate({ ...seen.packet, self: 0 }, 1, 1), null);
    assert.equal(validate({ ...seen.packet, roomId: t.id }, 1, 1), null);
    const wire = JSON.stringify(seen.packet);
    assert(!wire.includes(t.id) && !wire.includes(t.gameId));
    assert(t.identities.every((p) => !wire.includes(p.id) && !wire.includes(p.username)));
  }
  await start();
  try {
    for (const t of tables) {
      t.clients = t.identities.map(({ id }) => ({
        async join(locator) {
          const row = await entry.take(digest(locator), id, false);
          assert.equal(row?.kind, "seat");
          const player = ids.get(id);
          assert(await directory.claim(player, row, live));
          await room.presence(player.id, true);
          assert.equal(await entry.take(digest(locator), id, false), null);
        },
      }));
      t.id = await team.create(t);
      for (let i = 1; i < t.count; i++) await t.clients[i].join(await team.invite(t, i));
      await assert.rejects(team.ticket(t));
      const seats = t.identities.map((p) => ids.get(p.id));
      for (const actor of seats) {
        const readyEpoch = room.view(actor.id).readyEpoch;
        const reply = await room.command(
          actor,
          {
            type: "ready",
            ready: true,
            readyEpoch,
            roomId: t.id,
            gameId: null,
            actionId: randomUUID(),
          },
          live,
        );
        assert(reply.ok);
      }
      t.gameId = room.view(seats[0].id).gameId;
      assert(t.gameId);
      const locator = await team.ticket(t),
        viewer = t.viewer.identities[0].id;
      const ticket = await entry.take(digest(locator), viewer, true);
      assert.equal(ticket?.kind, "watch");
      assert.equal(await entry.take(digest(locator), viewer, true), null);
      assert.equal(directory.observe(seats[0].id, ticket), null);
      const session = randomUUID();
      const saved = await entry.bindWatch(ticket, session, 1000000);
      sessions.set(viewer, session);
      verify(t, viewer, saved);
    }
    await close();
    team.closed();
    await room.pause();
    await start();
    for (const t of tables) {
      const viewer = t.viewer.identities[0].id;
      assert.equal(await entry.resumeWatch("other", viewer), null);
      verify(t, viewer, await entry.resumeWatch(sessions.get(viewer), viewer));
    }
  } finally {
    await close();
    await room.pause();
    team.closed();
  }
});

test("六款真实大厅及聊天通道核同区空座、公开补位、广播去重和开局禁言", async () => {
  const { factory, friendEntry, clubChannels } = await fixture();
  const { tables, identities } = planSix(50);
  const { ids, store, db } = memory(identities);
  const live = () => true;
  const room = factory(db, () => 10, live, true);
  await room.start();
  const directory = room.directory(() => ids.size, true);
  const source = { guildId: "102", channelId: "70001" };
  const entry = friendEntry({
    store,
    origin: "http://127.0.0.1:5173",
    guildId: source.guildId,
    allowed: (id) => id === source.channelId,
    now: () => 10,
  });
  const background = new Set();
  const club = clubChannels(
    directory,
    entry,
    store,
    { visible: async () => [{ source, name: "容量隔离区", guild: "合成社区" }] },
    background,
  );
  const ask = async (_, p, event, key, command, valid) => {
    const reply = await new Promise((resolve) => assert(p.socket.emit(event, command, resolve)));
    await Promise.all(background);
    assert(valid(reply), key);
    return reply;
  };
  const lobby = webLoad(ask, tables, identities.length);
  const talk = socialLoad(ask, () => {});
  const peers = [];
  try {
    for (const t of tables)
      for (const { id } of t.identities) {
        const socket = new EventEmitter(),
          player = ids.get(id);
        club.attach({
          player,
          discordId: id,
          sessionId: randomUUID(),
          expiresAt: Date.now() + 90000,
          socket,
          signal: new AbortController().signal,
          valid: live,
          watching: () => false,
          verify: async () => true,
          arrived: () => room.presence(player.id, true),
        });
        talk.attach(socket);
        const peer = { player, socket };
        t.clients.push(peer);
        peers.push(peer);
      }
    await Promise.all(peers.map(lobby.areas));
    await Promise.all(peers.map(lobby.idle));
    await Promise.all(tables.map((t) => lobby.enter(t, 0)));
    await Promise.all(tables.flatMap((t) => t.clients.slice(1).map(lobby.browse)));
    for (const t of tables) for (let i = 1; i < t.count; i++) await lobby.enter(t, i);
    const versions = peers.map((p) => room.view(p.player.id).version);
    await Promise.all(tables.map(talk.waiting));
    talk.verify();
    assert.deepEqual(
      peers.map((p) => room.view(p.player.id).version),
      versions,
    );
    for (const t of tables) {
      for (const { player } of t.clients)
        assert(
          (
            await room.command(
              player,
              {
                type: "ready",
                ready: true,
                readyEpoch: room.view(player.id).readyEpoch,
                roomId: t.id,
                gameId: null,
                actionId: randomUUID(),
              },
              live,
            )
          ).ok,
        );
      t.gameId = room.view(t.clients[0].player.id).gameId;
      assert(t.gameId);
    }
    await Promise.all(tables.map(talk.playing));
    talk.verify();
    assert.equal(talk.metrics.blocked, tables.filter((t) => t.game !== "x1").length);
  } finally {
    club.close();
    await room.pause();
  }
});

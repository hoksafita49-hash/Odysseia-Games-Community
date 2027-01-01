import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { d1, mj, slots, web } from "./check-support.mjs";
import { mountFour } from "./mount-four.mjs";

const x1 = await import("@odysseia/xiangqi");
const { freePlan } = await import("../free-v2-01/free-private.mjs");
const installed = { d1, x1, m1: mj, m2: mj };
const engines = {
  d1: d1.doudizhuEngine,
  x1: x1.xiangqi,
  m1: mj.standardEngine,
  m2: mj.sichuanEngine,
};
const rows = new Map(),
  receipts = new Map();
let time = 100,
  mounts = 0;
const db = {
  async load() {
    return structuredClone([...rows.values()]);
  },
  async receipt(id, key) {
    return receipts.get(id + key) ?? null;
  },
  async save({ record, receipts: updates, members }) {
    assert.equal(record.revision, (rows.get(record.id)?.revision ?? 0) + 1);
    for (const [id, r] of rows)
      if (id !== record.id) {
        const ids = [...r.snapshot.members, ...r.snapshot.held].map((m) => m.id);
        assert(!members.some((m) => ids.includes(m.id)));
      }
    for (const u of updates) {
      assert(!receipts.has(u.owner + u.actionId));
      receipts.set(u.owner + u.actionId, u.digest);
    }
    if (members.length) rows.set(record.id, JSON.parse(JSON.stringify(record)));
    else rows.delete(record.id);
  },
};
const options = {
  freePlan,
  installed,
  loadFreeEngine: async (game) => engines[game],
  config: { mode: "test", host: "127.0.0.1", oauth: { mode: "isolated" } },
  services: { rooms: db, auth: {} },
  bridge: { kind: "fixture" },
  buildServer(_config, _services, _bridge, _logger, legacy, factory) {
    mounts++;
    assert.equal(legacy, undefined);
    return factory(
      db,
      () => time,
      async () => true,
    );
  },
};
await assert.rejects(mountFour({ ...options, installed: { ...installed, m1: d1 } }));
assert.equal(mounts, 0);
let { app, offers } = await mountFour(options);
assert.equal(mounts, 1);
assert.equal(offers.length, 4);
assert(Object.isFrozen(offers) && offers.every(Object.isFrozen));
await app.start();
const send = (player, c) => app.command(player, c, () => true);
const read = (p) => app.view(p.id);
const games = [];
for (const offer of offers) {
  const game = offer.game;
  const players = slots(freePlan(game).count);
  const host = players[0];
  const command = web.createFree(offers, offer);
  const result = await send(host, command);
  assert(result.ok && result.room.game === game);
  const digest = createHash("sha256").update(result.room.locator).digest("hex");
  games.push({ game, players, host, digest, command, roomId: result.room.roomId });
}
assert.equal(rows.size, 4);
for (const [i, r] of games.entries()) {
  const other = games[(i + 1) % games.length];
  assert.equal(await app.joinDigest(r.host, other.digest), false);
  assert.equal((await send(r.host, { ...r.command, game: other.game })).ok, false);
  assert.equal(
    (await send(r.host, { ...r.command, game: other.game, actionId: randomUUID() })).ok,
    false,
  );
  assert.equal((await send(r.host, { type: "sync", game: other.game })).ok, false);
}
const same = games[0].players[1];
const entered = await Promise.all([
  app.joinDigest(same, games[0].digest),
  app.joinDigest(same, games[1].digest),
]);
assert.deepEqual(entered, [true, false]);
for (const { players, digest, roomId } of games) {
  for (const p of players.slice(1)) {
    if (p !== same) assert(await app.joinDigest(p, digest));
    await app.presence(p.id, true);
  }
  for (const p of players)
    assert(
      (
        await send(p, {
          type: "ready",
          roomId,
          gameId: null,
          ready: true,
          readyEpoch: read(p).readyEpoch,
          actionId: randomUUID(),
        })
      ).ok,
    );
  assert.equal(await app.joinDigest(slots(1)[0], digest), false);
}
for (const r of games) {
  const { game, host, players } = r;
  for (const p of players) {
    const v = read(p);
    assert.equal(v.game, game);
    assert.equal(v.phase, "playing");
    assert(web.matchesRoom(v, v.epoch));
    assert.equal(v.frame.view.viewerSeat, p.seat);
    assert.equal(v.frame.view.seats[p.seat].name, p.displayName);
    assert.equal(v.frame.clock.version, v.stateVersion);
  }
  const v = read(host).frame.view;
  const p = players[game === "x1" ? v.red : game === "m2" ? 0 : v.actor];
  const room = read(p);
  const mine = room.frame.view.mine;
  const action =
    game === "d1"
      ? { type: "call", yes: true }
      : game === "x1"
        ? { type: "move", ...room.frame.view.legal[0] }
        : game === "m1"
          ? mine.actions.find((a) => a.kind === "discard")
          : {
              kind: "swap",
              tiles: [0, 1, 2]
                .map((s) => mine.hand.concealed.filter((n) => Math.floor(n / 36) === s))
                .find((ids) => ids.length >= 3)
                .slice(0, 3),
            };
  const c = web.playFree(room, room.epoch, {
    game,
    gameId: room.gameId,
    expectedVersion: room.stateVersion,
    action,
  });
  assert(c);
  assert.equal((await send(p, { ...c, game })).ok, false);
  assert((await send(p, c)).ok);
  const rev = rows.get(room.roomId).revision;
  assert((await send(p, c)).ok);
  assert.equal(rows.get(room.roomId).revision, rev);
  r.last = { p, c, room: read(p) };
}
await app.pause();
time += 90000;
({ app } = await mountFour(options));
await app.start();
for (const { game, players, last } of games) {
  for (const p of players) await app.presence(p.id, true);
  const { p, c, room } = last;
  const current = read(p);
  assert.equal(current.game, game);
  assert.equal(current.gameId, room.gameId);
  assert.equal(current.self, room.self);
  assert.equal(current.stateVersion, room.stateVersion);
  assert.deepEqual(current.frame.clock, room.frame.clock);
  assert(current.epoch > room.epoch);
  const rev = rows.get(room.roomId).revision;
  assert((await send(p, c)).ok);
  assert.equal(rows.get(room.roomId).revision, rev);
}
await app.pause();
console.log("四款同一服务、13 席、跨房互斥、四桌实动、停启恢复及回执通过");

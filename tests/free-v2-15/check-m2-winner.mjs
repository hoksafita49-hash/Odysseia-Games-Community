import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { frame, mj, slots, web } from "./check-support.mjs";
import { launchPort } from "./launch-port.mjs";
import { launchRooms } from "./launch-rooms.mjs";

export { frame, mj, slots, web };
export function harness(plan, installed) {
  const { game, count } = plan;
  const port = launchPort(plan, installed);
  let at = 0;
  const rows = new Map(),
    receipts = new Map();
  const db = {
    load: async () => structuredClone([...rows.values()]),
    receipt: async (owner, id) => receipts.get(owner + id) ?? null,
    async save(change) {
      const { record, members } = change;
      assert.equal(record.revision, (rows.get(record.id)?.revision ?? 0) + 1);
      const saved = JSON.parse(JSON.stringify(record));
      if (members.length) rows.set(record.id, saved);
      else rows.delete(record.id);
      for (const item of change.receipts) receipts.set(item.owner + item.actionId, item.digest);
    },
  };
  const open = async () => {
    const instance = launchRooms(plan, port)(
      db,
      () => at,
      async () => true,
    );
    await instance.start();
    return instance;
  };
  const other = slots(1)[0];
  return {
    open,
    rows,
    other,
    set(t) {
      at = t;
    },
    async peer(service) {
      const c = { type: "create", game, mode: "free", preset: "standard", actionId: randomUUID() };
      const result = await service.command(other, c, () => true);
      assert(result.ok && result.room.phase === "waiting");
    },
    async sync(service) {
      const result = await service.command(other, { type: "sync" }, () => true);
      assert(result.ok && result.room.phase === "waiting");
    },
    seed(state, time) {
      const id = randomUUID(),
        members = slots(count);
      const snapshot = {
        format: "free-v2/" + game,
        id,
        gameId: port.id(state),
        pause: time,
        at: time,
        offset: 0,
        held: [],
        publicRevision: 1,
        revision: 1,
        readyEpoch: 1,
        epoch: 1,
        host: 0,
        locator: "unused",
        members,
        snapshot: port.snapshot(state),
      };
      rows.set(id, { id, revision: 1, snapshot });
      at = time;
      return snapshot;
    },
  };
}

// 使用四川麻将的换牌、碰牌及首胡路径。掉线时刻从实际计时边界反推。
const e = mj.sichuanEngine,
  a = mj.sichuanFreeRoom;
const gid = randomUUID(),
  rid = randomUUID();
const swaps = new Map([
  [59, 27],
  [58, 43],
  [51, 11],
]);
let first = true,
  now = 0;
let state = a.init(gid, "standard", {
  now,
  random(limit) {
    if (first) {
      first = false;
      return 0;
    }
    return swaps.get(limit - 1) ?? limit - 1;
  },
}).state;
const mine = (i) => a.project(state, i, now).mine;
const ctx = (now) => ({ now, random: () => 0 });
function act(seat, action) {
  const expectedVersion = a.project(state, seat, now).version;
  state = a.act(
    state,
    rid,
    seat,
    { type: "act", roomId: rid, gameId: gid, actionId: randomUUID(), expectedVersion, action },
    ctx(now),
  ).state;
}
function expire() {
  const timer = e.timer(state);
  now = timer.deadline;
  state = e.timeout(state, timer, ctx(now)).state;
}
for (const i of [0, 1, 2, 3]) act(i, { kind: "swap", tiles: mine(i).hand.concealed.slice(0, 3) });
expire();
now += 1000;
for (const i of [0, 1, 2, 3]) act(i, { kind: "missing", suit: i === 0 ? 0 : 2 });
expire();
act(0, { kind: "discard", tile: 3 });
act(1, { kind: "respond", choice: mine(1).responses.find((x) => x.kind === "pong") });
expire();
act(1, { kind: "discard", tile: 49 });
assert.deepEqual(mine(0).responses, []);
assert.equal(
  a.act(
    state,
    rid,
    0,
    {
      type: "act",
      roomId: rid,
      gameId: gid,
      actionId: randomUUID(),
      expectedVersion: a.project(state, 0, now).version,
      action: { kind: "respond", choice: { kind: "pass" } },
    },
    ctx(now),
  ),
  null,
);
act(2, { kind: "respond", choice: { kind: "win" } });
expire();
assert.equal(mine(2), null);
assert.deepEqual(a.project(state, null, now).batches[0].wins, [{ seat: 2 }]);
let ahead = state;
while (e.timer(ahead).deadline <= now + 60001) {
  const next = e.timer(ahead);
  ahead = e.timeout(ahead, next, ctx(next.deadline)).state;
}
const target = e.timer(ahead).deadline;
for (const mode of ["between", "manual", "return", "same"]) {
  const h = harness({ game: "m2", count: 4 }, mj);
  const room = h.seed(state, now);
  const service = await h.open();
  await h.peer(service);
  for (const p of room.members) await service.presence(p.id, true);
  const winner = room.members[2];
  const before = service.view(winner.id);
  assert(web.matchesRoom(before, before.epoch));
  const get = () => h.rows.get(room.id).snapshot;
  const leave = (member) =>
    service.command(
      member,
      { type: "leave", actionId: randomUUID(), roomId: room.id, gameId: gid },
      () => true,
    );
  if (mode === "manual") {
    const left = await leave(winner);
    assert(left.ok && left.room === null, "已胡原席应可主动离开");
    assert.deepEqual(get().snapshot, room.snapshot);
  } else {
    const end = target - (mode === "same" ? 0 : 1);
    h.set(end - 60000);
    await service.presence(winner.id, false);
    h.set(end - 1);
    await service.pulse();
    assert(service.view(winner.id));
    if (mode === "return") await service.presence(winner.id, true);
    const prior = get().snapshot;
    assert.equal(e.timer(a.restore(prior)).deadline, target);
    h.set(end);
    await service.pulse();
    if (mode === "return") {
      assert(web.matchesRoom(service.view(winner.id), before.epoch));
      assert((await leave(winner)).ok);
    }
    const delta = mode === "same" ? 1 : 0;
    assert.equal(get().snapshot.stateVersion, prior.stateVersion + delta);
    if (!delta) assert.deepEqual(get().snapshot, prior);
  }
  assert.equal(service.view(winner.id), null);
  assert.deepEqual(get().held, [{ id: winner.id, seat: 2 }]);
  assert.equal(a.project(a.restore(get().snapshot), null, target).batches[0].wins[0].seat, 2);
  await h.sync(service);
  for (const p of room.members.filter((p) => p.seat !== 2)) assert((await leave(p)).ok);
  h.set(target + 60000);
  await service.pulse();
  assert.equal(h.rows.has(room.id), false);
  await h.sync(service);
  await service.pause();
  console.log("M2", mode, "胡牌不变，终局释放，另一房可同步");
}

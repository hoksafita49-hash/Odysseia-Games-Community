// 仅用真实等待房和内存日志。登录状态由调用者提供，不打开网络或启动牌局。
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "vitest";
import { launchRooms } from "../four/launch-rooms.mjs";
import { hash, PrivateRooms } from "../src/rooms.ts";

const player = (displayName) => ({ id: randomUUID(), displayName });
const live = () => true;
async function setup(four) {
  let now = 0;
  const writes = [];
  const db = {
    load: async () => [],
    receipt: async () => null,
    async save(change) {
      writes.push(structuredClone(change));
    },
  };
  const clock = () => now;
  const rooms = four
    ? launchRooms({ game: "d1", count: 3 }, { game: "d1" })(db, clock, live)
    : new PrivateRooms({}, db, clock);
  await rooms.start();
  const host = player("房主");
  const plan = four ? { game: "d1", mode: "free", preset: "standard" } : { turnMs: 20000 };
  const made = await rooms.command(host, { type: "create", actionId: randomUUID(), ...plan }, live);
  assert.ok(made.ok && made.room.locator);
  const digest = hash(made.room.locator);
  return {
    rooms,
    host,
    digest,
    db,
    writes,
    at(time) {
      now = time;
    },
  };
}

for (const four of [true, false]) {
  const name = four ? "四桌" : "原私人房";
  test(`${name}排队期间旧登录失效，不写席、不撤销房主准备，新登录仍可加入`, async () => {
    const { rooms, host, digest, db, writes } = await setup(four);
    const guest = player("受邀人");
    const { roomId, readyEpoch, locator } = rooms.view(host.id);
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const save = db.save;
    db.save = async (change) => {
      if (change.event.kind === "ready") {
        entered.resolve();
        await release.promise;
      }
      await save(change);
    };
    const changes = [];
    rooms.onChange = (ids) => changes.push(ids);
    const ready = rooms.command(
      host,
      { type: "ready", roomId, gameId: null, readyEpoch, actionId: randomUUID(), ready: true },
      live,
    );
    await entered.promise;
    let active = true;
    const pending = rooms.joinDigest(guest, digest, () => active);
    // 让账户队列进入等待中的房间队列，再使旧登录失效。
    await new Promise((resolve) => setImmediate(resolve));
    active = false;
    release.resolve();
    assert.ok((await ready).ok);
    assert.equal(await pending, false);
    assert.equal(rooms.publishableView(guest.id), null);
    const after = rooms.view(host.id);
    assert.equal(after.locator, locator);
    assert.equal(after.readyEpoch, readyEpoch);
    assert.equal(after.members.length, 1);
    assert.equal(after.members[0].ready, true);
    assert.deepEqual(
      writes.map((w) => w.event.kind),
      ["create", "ready"],
    );
    assert.deepEqual(changes, [[host.id]]);
    assert.equal(await rooms.joinDigest(guest, digest, live), true);
    assert.equal(rooms.view(guest.id).self, 1);
    assert.equal(rooms.view(host.id).readyEpoch, readyEpoch + 1);
    assert.equal(writes.at(-1).event.kind, "join");
  });

  test(`${name}过期席仍按时释放，旧登录不得追加占席或再次重置`, async () => {
    const { rooms, host, digest, db, writes, at } = await setup(four);
    const expired = player("保座到期");
    const guest = player("旧登录");
    assert.equal(await rooms.joinDigest(expired, digest), true);
    const before = rooms.view(host.id);
    let active = true;
    const save = db.save;
    db.save = async (change) => {
      await save(change);
      active = false;
    };
    at(60000);
    assert.equal(await rooms.joinDigest(guest, digest, () => active), false);
    assert.equal(rooms.view(expired.id), null);
    assert.equal(rooms.publishableView(guest.id), null);
    assert.equal(rooms.view(host.id).readyEpoch, before.readyEpoch + 1);
    assert.deepEqual(
      writes.map((w) => w.event.kind),
      ["create", "join", four ? "boundary" : "deadline"],
    );
    assert.deepEqual(writes.at(-1).members, [{ id: host.id, seat: 0 }]);
  });
}

test("四桌旧房保座到期写入时登录失效，旧房解散但新房不占席", async () => {
  const { rooms, host, digest, db, writes, at } = await setup(true);
  const guest = player("旧房房主");
  const made = await rooms.command(
    guest,
    { type: "create", game: "d1", mode: "free", preset: "standard", actionId: randomUUID() },
    live,
  );
  assert.ok(made.ok);
  await rooms.presence(guest.id, false);
  assert.equal(rooms.view(guest.id).members[0].reconnectUntil, 120_000);
  at(119_999);
  assert.equal(await rooms.joinDigest(guest, digest), false);
  assert.equal(rooms.view(guest.id).roomId, made.room.roomId);
  at(120_000);
  const before = rooms.view(host.id);
  const save = db.save;
  let active = true;
  db.save = async (change) => {
    await save(change);
    if (change.record.id === made.room.roomId) active = false;
  };
  assert.equal(await rooms.joinDigest(guest, digest, () => active), false);
  assert.equal(active, false);
  assert.equal(rooms.publishableView(guest.id), null);
  assert.deepEqual(rooms.view(host.id), before);
  assert.deepEqual(writes.at(-1).members, []);
  assert.equal(await rooms.joinDigest(guest, digest, live), true);
});

test("四桌同一邀请回到本人原席，满房也可核回，保座正点原邀请失效", async () => {
  const { rooms, host, digest, writes, at } = await setup(true);
  const guest = player("访客");
  assert.equal(await rooms.joinDigest(guest, digest), true);
  // 入席回包丢失，尚未上线。取回原席不延长保座，也不以新昵称改写成员。
  const before = rooms.view(guest.id);
  const n = writes.length;
  at(5000);
  const recovered = rooms.joinDigest({ ...guest, displayName: "其他昵称" }, digest);
  assert.deepEqual(rooms.publishableView(guest.id), before);
  assert.deepEqual(await Promise.all([recovered, rooms.joinDigest(guest, digest)]), [true, true]);
  assert.equal(await rooms.joinDigest(guest, digest, () => false), false);
  assert.equal(await rooms.joinDigest(guest, hash("无效邀请")), false);
  assert.deepEqual(rooms.view(guest.id), before);
  assert.equal(writes.length, n);
  await rooms.presence(guest.id, true);
  const third = player("第三席");
  assert.equal(await rooms.joinDigest(third, digest), true);
  await rooms.presence(third.id, true);
  await rooms.presence(guest.id, false);
  const full = rooms.view(guest.id);
  const count = writes.length;
  const changes = [];
  rooms.onChange = (ids) => changes.push(ids);
  at(64999);
  assert.equal(await rooms.joinDigest(guest, digest), true);
  assert.equal(await rooms.joinDigest(host, digest), true);
  assert.equal(await rooms.joinDigest(player("满房来客"), digest), false);
  assert.deepEqual(rooms.view(guest.id), full);
  assert.equal(writes.length, count);
  assert.deepEqual(changes, []);
  at(65000);
  assert.equal(await rooms.joinDigest(guest, digest), false);
  assert.equal(rooms.view(guest.id), null);
  assert.equal(writes.length, count + 1);
  assert.equal(writes.at(-1).event.kind, "boundary");
  assert.notEqual(hash(rooms.view(host.id).locator), digest);
});

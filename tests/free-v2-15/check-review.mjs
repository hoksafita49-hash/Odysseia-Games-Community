import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { launchRooms } from "./launch-rooms.mjs";

// 合成已暂停的双房日志。仅替代引擎与存储，实际调度、在线状态及恢复走正式房间方法。
for (const [game, count] of [
  ["x1", 2],
  ["d1", 3],
]) {
  let at = 0;
  const record = (review) => {
    const id = randomUUID(),
      gameId = randomUUID();
    return {
      id,
      revision: 1,
      snapshot: {
        format: "free-v2/" + game,
        id,
        gameId,
        pause: 0,
        at: 0,
        offset: 0,
        held: [],
        publicRevision: 1,
        revision: 1,
        readyEpoch: 1,
        epoch: 1,
        host: 0,
        locator: "unused",
        members: Array.from({ length: count }, (_, seat) => ({
          seat,
          id: randomUUID(),
          displayName: "席" + seat,
          until: null,
          ready: false,
        })),
        snapshot: { gameId, review, stateVersion: 1 },
      },
    };
  };
  const frozen = record(true),
    active = record(false);
  const rows = new Map([
    [frozen.id, frozen],
    [active.id, active],
  ]);
  const db = {
    load: async () => structuredClone([...rows.values()]),
    receipt: async () => null,
    save: async ({ record: r }) => {
      assert.equal(r.revision, rows.get(r.id).revision + 1);
      rows.set(r.id, structuredClone(r));
    },
  };
  const port = {
    game,
    restore: (s) => s,
    snapshot: (s) => s,
    id: (s) => s.gameId,
    review: (s) => s.review,
    finish: () => null,
    mainDeadline: (s) => 60001 * s.stateVersion,
    timer: (s) => (s.review ? null : { deadline: 60001 * s.stateVersion }),
    timeout: (s) => ({ state: { ...s, stateVersion: s.stateVersion + 1 } }),
    leave: () => assert.fail("不得对待裁席执行离席"),
    project: (s) => ({ stateVersion: s.stateVersion, frame: { game, view: { busy: s.review } } }),
  };
  const open = async () => {
    const rooms = launchRooms({ game, count }, port)(
      db,
      () => at,
      async () => true,
    );
    await rooms.start();
    for (const p of active.snapshot.members) await rooms.presence(p.id, true);
    return rooms;
  };
  const r = await open();
  at = 60001;
  await r.pulse();
  const me = frozen.snapshot.members[0];
  assert.equal(r.view(me.id).stateVersion, 1);
  assert.equal(r.view(me.id).frame.clock.deadline, null);
  assert.equal(r.view(active.snapshot.members[0].id).stateVersion, 2);
  assert.equal(
    (
      await r.command(
        me,
        {
          type: "leave",
          roomId: frozen.id,
          actionId: randomUUID(),
          gameId: frozen.snapshot.gameId,
        },
        () => true,
      )
    ).ok,
    false,
  );
  await r.pause();
  at += 90000;
  const resumed = await open();
  await resumed.presence(me.id, true);
  at += 60001;
  await resumed.pulse();
  assert.equal(resumed.view(me.id).members.length, count);
  assert.equal(resumed.view(me.id).stateVersion, 1);
  assert.equal(resumed.view(active.snapshot.members[0].id).stateVersion, 3);
  assert.deepEqual(rows.get(frozen.id).snapshot.snapshot, frozen.snapshot.snapshot);
  console.log(game, "待裁保座、重启及同实例另一房两次计时通过");
}

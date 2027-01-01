import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { d1, harness, mj } from "./check-support.mjs";

const x = await import("@odysseia/xiangqi");
for (const [game, count, api, engine, input] of [
  ["x1", 2, x, x.xiangqi, { ruleVersion: "X1", clock: "standard" }],
  ["d1", 3, d1, d1.doudizhuEngine, { ruleVersion: "D1-R0.3", clock: "standard", mode: "free" }],
  ["m1", 4, mj, mj.standardEngine, { ruleVersion: "M1-R0.3", timing: "standard", mode: "free" }],
  ["m2", 4, mj, mj.sichuanEngine, { ruleVersion: "M2-R0.3", timing: "standard", mode: "free" }],
]) {
  const name = { x1: "xiangqi", d1: "doudizhuFreeRoom", m1: "m1Free", m2: "sichuanFreeRoom" }[game];
  const adapter = api[name];
  let restores = 0;
  const h = harness(
    { game, count },
    {
      ...api,
      [name]: {
        ...adapter,
        restore(...args) {
          restores++;
          return adapter.restore(...args);
        },
      },
    },
  );
  const gameId = randomUUID();
  const state = engine.init({ ...input, gameId }, { now: 10, random: () => 0 }).state;
  const seed = h.seed(state, 10);
  const rooms = await h.open();
  for (const m of seed.members) await rooms.presence(m.id, true);
  const me = seed.members[0];
  const read = () => rooms.view(me.id);
  const deadline = engine.timer(state).deadline;
  const v = read().stateVersion;
  h.set(3010);
  await rooms.pulse();
  assert.deepEqual((await rooms.command(me, { type: "sync" }, () => true)).room, read());
  assert.deepEqual(read().frame.clock, { now: 3010, deadline, version: v });
  const act = (action) =>
    rooms.command(
      me,
      {
        type: "act",
        roomId: seed.id,
        gameId,
        actionId: randomUUID(),
        expectedVersion: read().stateVersion,
        action,
      },
      () => true,
    );
  if (game === "x1") {
    assert((await act({ type: "move", ...read().frame.view.legal[0] })).ok);
    const end = read().frame.clock.deadline;
    h.set(4010);
    assert((await act({ type: "requestUndo" })).ok);
    const { frame, stateVersion } = read();
    assert.deepEqual(frame.clock, { now: 4010, deadline: end, version: stateVersion });
    assert.equal(frame.view.now, 4010);
    assert.equal(frame.view.pending.expires, 14010);
    assert(end > frame.view.pending.expires);
  }
  if (game === "m2") {
    const hand = read().frame.view.mine.hand.concealed;
    const tiles = [0, 1, 2]
      .map((suit) => hand.filter((id) => Math.floor(id / 36) === suit))
      .find((ids) => ids.length >= 3)
      .slice(0, 3);
    assert((await act({ kind: "swap", tiles })).ok);
    assert.equal(h.rows.get(seed.id).snapshot.snapshot.stateVersion, 2);
    assert.deepEqual(read().frame.clock, { now: 3010, deadline, version: v });
    assert.deepEqual(rooms.view(seed.members[1].id).frame.clock, read().frame.clock);
  }
  let stopped;
  rooms.onChange = () => {
    stopped = read().frame.clock;
  };
  await rooms.pause();
  assert.equal(stopped.deadline, null);
  assert.equal(restores, 1, `${game} 运行中不应从快照重演`);
  const reopened = await h.open();
  assert.equal(reopened.view(me.id).stateVersion, stopped.version);
  assert.equal(restores, 2, `${game} 每次启动都要从持久快照校验恢复`);
  console.log(game, "公开时钟与停点通过");
}

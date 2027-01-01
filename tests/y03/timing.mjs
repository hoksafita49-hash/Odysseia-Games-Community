import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { PrivateRooms } from "@odysseia/server/rooms";

const { bluffEngine } = await import("@odysseia/bluff-deck");
const seats = [0, 1, 2, 3];
const create = () => ({ type: "create", actionId: randomUUID(), turnMs: 20000 });
async function setup(start = true) {
  const people = Array.from({ length: 5 }, (_, i) => ({ id: randomUUID(), displayName: `席${i}` }));
  let now = 100000;
  const saved = new Map(),
    receipts = new Map(),
    history = [];
  const journal = {
    async load() {
      return structuredClone([...saved.values()]);
    },
    async receipt(owner, id) {
      return receipts.get(owner + id) ?? null;
    },
    async save(change) {
      const { record, members } = change;
      for (const r of change.receipts ?? []) receipts.set(r.owner + r.actionId, r.digest);
      history.push(structuredClone(change));
      if (members.length) saved.set(record.id, structuredClone(record));
      else saved.delete(record.id);
    },
  };
  const build = () => new PrivateRooms(bluffEngine, journal, () => now);
  let runtime = build();
  await runtime.start();
  const id = (i) => people[i].id;
  const view = (i) => runtime.view(id(i));
  const send = (i, cmd) => runtime.command(people[i], cmd);
  const made = await send(0, create());
  assert.ok(made.ok);
  const { locator, roomId } = made.room;
  const presence = (i, online) => runtime.presence(id(i), online);
  async function join(i) {
    assert.ok(await runtime.join(people[i], view(0).locator));
    await presence(i, true);
  }
  const intent = (i, type) => ({
    roomId,
    type,
    gameId: view(i).gameId,
    actionId: randomUUID(),
    ...(type === "ready" || type === "again" ? { readyEpoch: view(i).readyEpoch } : {}),
    ...(type === "ready" ? { ready: true } : {}),
  });
  const confirm = async (i) => assert.ok((await send(i, intent(i, "ready"))).ok);
  const leave = (i) => send(i, intent(i, "leave"));
  for (const i of seats.slice(1)) await join(i);
  assert.equal(await runtime.join(people[4], locator), false);
  for (const i of seats.slice(0, start ? 4 : 3)) await confirm(i);
  assert.equal(view(0).phase, start ? "playing" : "waiting");
  return {
    history,
    id,
    view,
    send,
    intent,
    confirm,
    leave,
    join,
    presence,
    tick: (ms) => {
      now += ms;
    },
    pulse: () => runtime.pulse(),
    pause: () => runtime.pause(),
    resume: () => runtime.resume(),
    restart: async () => {
      runtime = build();
      await runtime.start();
    },
  };
}

test("准备：等待中换人必须全员重新确认", async () => {
  const f = await setup(false);
  const old = f.intent(0, "ready");
  assert.ok((await f.leave(3)).ok);
  await f.join(4);
  assert.ok(f.view(0).readyEpoch > old.readyEpoch);
  assert.equal((await f.send(0, old)).code, "STALE");
  const { readyEpoch, ...missing } = f.intent(1, "ready");
  assert.ok(readyEpoch > 0);
  assert.equal((await f.send(1, missing)).code, "BAD_COMMAND");
  const inherited = f.view(0).members.filter((p) => p.ready).length;
  await f.confirm(4);
  console.log("换人继承准备数", inherited, "单人确认后", f.view(0).phase);
  assert.equal(inherited, 0);
  assert.equal(f.view(0).phase, "waiting");
});
test("准备：终局更换成员后不能重放旧再来确认", async () => {
  const f = await setup();
  let v = f.view(0);
  for (let i = 0; v.phase === "playing"; i++) {
    assert.ok(i < 48);
    const actor = v.game.actor,
      own = f.view(actor);
    const action = own.game.legal.includes("challenge")
      ? { type: "challenge" }
      : { type: "play", cardIds: [own.game.hand[0].id] };
    const result = await f.send(actor, {
      ...f.intent(actor, "act"),
      expectedVersion: v.stateVersion,
      action,
    });
    assert.ok(result.ok);
    v = f.view(0);
  }
  const stale = f.intent(1, "again");
  assert.ok((await f.send(0, f.intent(0, "again"))).ok);
  assert.ok((await f.leave(3)).ok);
  assert.ok(f.view(0).members.every((m) => !m.ready));
  assert.equal((await f.send(1, stale)).code, "STALE");
  assert.ok((await f.send(0, f.intent(0, "again"))).ok);
  await f.join(4);
  assert.ok(f.view(0).members.every((m) => !m.ready));
  await f.confirm(4);
  assert.equal(f.view(0).phase, "waiting");
});
for (const mode of ["主动", "掉线超窗", "重启"]) {
  test(`占席：${mode}离席到原局结束前不可另开`, async () => {
    const f = await setup();
    if (mode === "掉线超窗") {
      await f.presence(3, false);
      f.tick(60000);
      await f.pulse();
    } else assert.ok((await f.leave(3)).ok);
    if (mode === "重启") {
      await f.pause();
      await f.restart();
    }
    assert.equal(f.view(0).phase, "playing");
    assert.ok(f.view(3) === null);
    const result = await f.send(3, create());
    console.log(mode, "原局仍在时另建", result.ok);
    assert.equal(result.ok, false);
    for (const i of [1, 2]) {
      if (mode === "重启") await f.presence(i, true);
      assert.ok((await f.leave(i)).ok);
    }
    assert.equal(f.view(0).phase, "finished");
    assert.ok((await f.send(3, create())).ok);
  });
}
for (const mode of ["仅退", "退后读", "先读", "先轮询", "先连接"]) {
  test(`同刻：${mode}不得改变双方离席时的终态`, async () => {
    const f = await setup();
    const left = await Promise.all([f.leave(2), f.leave(3)]);
    assert.ok(left.every((r) => r.ok));
    await f.presence(0, false);
    f.tick(60000);
    const sync = () => f.send(1, { type: "sync" });
    const leave = () => f.leave(1);
    const jobs = {
      仅退: [leave],
      退后读: [leave, sync],
      先读: [sync, leave],
      先轮询: [f.pulse, leave],
      先连接: [() => f.presence(0, true), leave],
    }[mode];
    const res = await Promise.all(jobs.map((job) => job()));
    const ack = res[jobs.indexOf(leave)];
    const last = f.history.at(-1).record.snapshot;
    console.log(
      mode,
      ack.ok ? "受理" : ack.code,
      "成员数",
      last.members.length,
      "胜者",
      last.result?.winner,
    );
    assert.ok(ack.ok);
    assert.equal(last.members.length, 0);
    assert.equal(last.result.winner, null);
    assert.equal(f.history.filter((h) => h.record.snapshot.result).length, 1);
  });
}
test("保时：7 秒未写后停机十秒，不能赠送行动与重连时间", async () => {
  const f = await setup();
  await f.presence(1, false);
  f.tick(7000);
  const remaining = () => {
    const v = f.view(0);
    return v
      ? [
          v.deadline - v.serverTime,
          v.members.find((p) => p.seat === 1).reconnectUntil - v.serverTime,
        ]
      : null;
  };
  assert.deepEqual(remaining(), [13000, 53000]);
  await f.pause();
  f.tick(10000);
  await f.restart();
  console.log("重启剩余", remaining());
  assert.deepEqual(remaining(), [13000, 53000]);
});
test("保时：缺少可靠停点，不能从最近写入重送时限", async () => {
  const f = await setup();
  f.tick(17000);
  await f.restart();
  assert.ok(f.view(0) === null);
  assert.equal((await f.send(0, { type: "sync" })).ok, false);
});
test("保时：平台暂停重叠只扣一次，截止同时顺延", async () => {
  const f = await setup();
  await f.presence(1, false);
  f.tick(7000);
  await f.pause();
  f.tick(5000);
  await f.pause();
  f.tick(3000);
  await f.pulse();
  f.tick(2000);
  await f.resume();
  const v = f.view(0);
  assert.equal(v.deadline - v.serverTime, 13000);
  assert.equal(v.members.find((p) => p.seat === 1).reconnectUntil - v.serverTime, 53000);
  f.tick(13000);
  await f.pulse();
  await f.pulse();
  assert.equal(f.view(0).stateVersion, v.stateVersion + 1);
});

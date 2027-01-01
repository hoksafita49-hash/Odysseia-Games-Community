import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { d1Fixture } from "./check-entries.mjs";
import { d1, harness } from "./check-support.mjs";

const { fixture, act, doubleWindow, leadAgain, tick } = d1Fixture();
const gameId = randomUUID();
const plan = { game: "d1", count: 3 };
const e = d1.doudizhuEngine;
let s = fixture("345678899TTJJJQQQKKK", "", "", 0, {
  gameId,
  mode: "free",
  ruleVersion: "D1-R0.3",
  clock: "standard",
});
s = tick(act(doubleWindow(s, true), 1, { type: "double", yes: true }));
for (const cards of ["34567", "8899TT", "JJJQQQ"]) s = leadAgain(s, cards);
async function exercise(offset, pulseFirst, T = 8001) {
  const h = harness(plan, d1);
  const r = h.seed(s, 8000);
  r.members[1].until = T;
  const room = await h.open();
  for (const i of [0, 2]) await room.presence(r.members[i].id, true);
  const command = {
    type: "act",
    gameId,
    roomId: r.id,
    expectedVersion: s.board.version,
    actionId: randomUUID(),
    action: { type: "play", cards: s.board.hands[0] },
  };
  const send = () => room.command(r.members[0], command, () => true);
  h.set(T + offset);
  const tasks = pulseFirst ? [room.pulse(), send()] : [send(), room.pulse()];
  const reply = (await Promise.all(tasks))[pulseFirst ? 1 : 0];
  const normal = offset <= 0 && T + offset < e.timer(s).deadline;
  assert.equal(reply.ok, normal, "动作与到期边界");
  const saved = () => h.rows.get(r.id).snapshot.snapshot;
  const result = e.finish(e.restore(saved()));
  if (normal) {
    assert.equal(result.spring, "spring");
    assert.deepEqual(result.plays, [4, 0, 0]);
    assert.deepEqual(
      result.edges.map((edge) => edge.capped),
      [16, 8],
    );
    assert.deepEqual(result.leaving, []);
    assert.equal(saved().stateVersion, e.snapshot(s).stateVersion + 1);
    assert.deepEqual(saved().data.steps.at(-1).leaving, offset === 0 ? [1] : []);
    assert((await send()).ok);
    assert.deepEqual(e.finish(e.restore(saved())), result);
  } else if (offset > 0) assert.equal(result.reason, "leave");
  else assert.equal(saved().data.steps.at(-1).operation.type, "timeout");
}
for (const first of [false, true]) {
  for (const offset of [0, -1, 1]) await exercise(offset, first);
  await exercise(0, first, e.timer(s).deadline);
}
for (const delta of [-1, 0, 1]) {
  const h = harness(plan, d1);
  const r = h.seed(s, 8000);
  r.members[1].until = 9000;
  const room = await h.open();
  await h.peer(room);
  const original = h.db.save;
  let release;
  const slow = new Promise((done) => {
    release = done;
  });
  h.db.save = async (change) => {
    if (change.record.id !== r.id) await slow;
    return original(change);
  };
  const pending = room.presence(h.other.id, false);
  h.set(9000 + delta);
  const resume = room.presence(r.members[1].id, true);
  h.set(9100);
  release();
  await Promise.all([pending, resume]);
  const current = room.view(r.members[1].id);
  assert.equal(!!current, delta < 0);
  if (current) assert(current.members.find((m) => m.seat === 1).online);
}
console.log("D1 T07 正反顺序、正负一毫秒、行动截止优先、重试和 T08 跨房慢写通过");

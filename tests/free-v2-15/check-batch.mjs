import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { d1Fixture, m1Fixture } from "./check-entries.mjs";
import { d1, harness, mj } from "./check-support.mjs";

const D = d1Fixture();
const M = m1Fixture();
const send = (api, p, c, current = () => true) => api.command(p, c, current);
const leave = (r, actionId = randomUUID()) => ({
  type: "leave",
  roomId: r.id,
  gameId: r.gameId,
  actionId,
});
const act = (r, version, action) => ({
  ...leave(r),
  type: "act",
  expectedVersion: version,
  action,
});
async function setup(game, s, at) {
  const d = game === "d1",
    h = harness({ game, count: d ? 3 : 4 }, d ? d1 : mj);
  const r = h.seed(s, at),
    api = await h.open();
  for (const p of r.members) await api.presence(p.id, true);
  return { h, r, api, saved: () => h.rows.get(r.id).snapshot.snapshot };
}
function turn() {
  return M.fixture([[2], M.B, M.C, [2, 2]], {}, { gameId: randomUUID(), mode: "free" });
}
function last() {
  let s = D.fixture("345678899TTJJJQQQKKK", "", "", 0, {
    gameId: randomUUID(),
    mode: "free",
    ruleVersion: "D1-R0.3",
    clock: "standard",
  });
  s = D.tick(D.act(D.doubleWindow(s, true), 1, { type: "double", yes: true }));
  for (const cards of ["34567", "8899TT", "JJJQQQ"]) s = D.leadAgain(s, cards);
  return s;
}
const E = mj.standardEngine,
  D1 = d1.doudizhuEngine;
for (const order of ["CBL", "BCL", "LCB", "CLB", "BLC", "LBC"])
  test("同窗双响及离席 " + order, async () => {
    const s = M.discard(turn(), 0, 2);
    const { h, r, api, saved } = await setup("m1", s, 50);
    const [a, b, c] = r.members;
    const win = () =>
      act(r, E.project(s, null).version, { kind: "respond", choice: { kind: "win" } });
    const ops = { B: [b, win()], C: [c, win()], L: [b, leave(r)] };
    const replies = await Promise.all([...order].map((k) => send(api, ...ops[k])));
    assert(replies.every((v) => v.ok));
    assert.equal(replies[order.indexOf("B")].room, null);
    assert.equal(replies[order.indexOf("L")].room, null);
    assert.equal(api.view(b.id), null);
    assert.equal(api.view(a.id).members.length, 4);
    h.set(E.timer(s).deadline);
    await api.pulse();
    assert.deepEqual(E.finish(E.restore(saved())).winners, [1, 2]);
    await api.pause();
  });
test("等待动作回执期间换端，原连接离席不得落盘", async () => {
  const s = last(),
    { r, api, h, saved } = await setup("d1", s, 8000);
  const [a, b] = r.members;
  const play = act(r, s.board.version, { type: "play", cards: s.board.hands[0] }),
    exit = leave(r);
  const started = Promise.withResolvers(),
    resume = Promise.withResolvers(),
    read = h.db.receipt;
  h.db.receipt = async (id, key) => {
    if (key === play.actionId) {
      started.resolve();
      await resume.promise;
    }
    return read(id, key);
  };
  let current = true;
  const pending = Promise.all([send(api, b, exit, () => current), send(api, a, play)]);
  await started.promise;
  current = false;
  resume.resolve();
  const [out, played] = await pending;
  assert(played.ok);
  assert.deepEqual(out, { ok: false, code: "UNAUTHORIZED" });
  assert.equal(await read(b.id, exit.actionId), null);
  assert.equal(api.view(b.id).phase, "finished");
  assert.deepEqual(saved().data.steps.at(-1).leaving, []);
  await api.pause();
});
for (const reverse of [false, true])
  test("同号改参按首次有效受理 " + reverse, async () => {
    const s = last(),
      { r, api, saved } = await setup("d1", s, 8000);
    const [p] = r.members;
    const play = act(r, s.board.version, { type: "play", cards: s.board.hands[0] });
    const commands = [play, leave(r, play.actionId)];
    if (reverse) commands.reverse();
    const replies = await Promise.all(commands.map((c) => send(api, p, c)));
    assert.deepEqual(
      replies.map((r) => r.ok),
      [true, false],
    );
    assert.equal(D1.finish(D1.restore(saved())).reason, reverse ? "leave" : "empty");
    assert((await send(api, p, commands[0])).ok);
    assert(!(await send(api, p, commands[1])).ok);
    await api.pause();
  });
test("非法末手不占用后续合法离席的回执号", async () => {
  const s = last(),
    { r, api, saved } = await setup("d1", s, 8000);
  const [p] = r.members;
  const illegal = act(r, s.board.version, { type: "play", cards: [] });
  const exit = leave(r, illegal.actionId);
  const replies = await Promise.all([send(api, p, illegal), send(api, p, exit)]);
  assert.deepEqual(
    replies.map((r) => r.ok),
    [false, true],
  );
  assert.equal(D1.finish(D1.restore(saved())).reason, "leave");
  assert((await send(api, p, exit)).ok);
  assert(!(await send(api, p, illegal)).ok);
  await api.pause();
});
for (const order of ["IAB", "IBA", "AIB", "ABI", "BIA", "BAI"])
  test("非法出牌与同号离席不得拆开同刻弃权 " + order, async () => {
    const s = last(),
      { r, api, saved } = await setup("d1", s, 8000);
    const [a, b] = r.members;
    const illegal = act(r, s.board.version, { type: "play", cards: [] });
    const ops = { I: [a, illegal], A: [a, leave(r, illegal.actionId)], B: [b, leave(r)] };
    const replies = await Promise.all([...order].map((k) => send(api, ...ops[k])));
    assert.deepEqual(
      replies.map((v) => v.ok),
      [...order].map((k) => k !== "I"),
    );
    const snapshot = saved();
    assert.deepEqual(snapshot.data.steps.at(-1).operation, { type: "leave", seats: [0, 1] });
    const out = D1.finish(D1.restore(snapshot));
    assert.equal(out.reason, "leave");
    assert.equal(out.side, null);
    assert.deepEqual(
      out.outcomes.map((p) => p.winsDelta),
      [0, 0, 0],
    );
    for (const key of ["A", "B", "I"]) assert.equal((await send(api, ...ops[key])).ok, key !== "I");
    assert.deepEqual(saved(), snapshot);
    await api.pause();
  });
for (const order of ["IXYZ", "IXXYZ", "IXZY", "IYZX", "IZXY", "ZIXY"])
  test("合法单出不吞另号同刻离席 " + order, async () => {
    const s = last(),
      { r, api, saved } = await setup("d1", s, 8000);
    const [a, b] = r.members;
    const play = act(r, s.board.version, { type: "play", cards: s.board.hands[0].slice(0, 1) });
    const ops = {
      I: [a, play],
      X: [a, leave(r, play.actionId)],
      Y: [a, leave(r)],
      Z: [b, leave(r)],
    };
    const replies = await Promise.all([...order].map((k) => send(api, ...ops[k])));
    assert.deepEqual(
      replies.map((v) => v.ok),
      [...order].map((k) => k !== "X"),
    );
    const snapshot = saved();
    const out = D1.finish(D1.restore(snapshot));
    assert.deepEqual(out.leaving, [0, 1]);
    assert.equal(out.side, null);
    assert.deepEqual(
      out.outcomes.map((p) => p.winsDelta),
      [0, 0, 0],
    );
    for (const key of ["Y", "Z", "I", "X"])
      assert.equal((await send(api, ...ops[key])).ok, key !== "X");
    assert.deepEqual(saved(), snapshot);
    await api.pause();
  });
test("开窗同刻旁席离开，首帧公开弃牌但不公开离席", async () => {
  const s = turn(),
    { r, api, h, saved } = await setup("m1", s, 30);
  const [a, b, c] = r.members;
  const before = api.view(c.id),
    published = [];
  api.onChange = (ids) => {
    if (ids.includes(c.id)) published.push(api.view(c.id));
  };
  const tile = s.table.hands[0].concealed.find((t) => mj.faceOf(t) === 2);
  const discard = act(r, E.project(s, null).version, { kind: "discard", tile });
  const replies = await Promise.all([send(api, b, leave(r)), send(api, a, discard)]);
  assert(replies.every((v) => v.ok));
  assert.equal(published.length, 1);
  const after = published[0];
  assert.deepEqual(after.members, before.members);
  assert.equal(after.host, before.host);
  assert.equal(after.readyEpoch, before.readyEpoch);
  assert.equal(after.version, before.version + 1);
  assert.equal(after.stateVersion, before.stateVersion + 1);
  assert.deepEqual(after.frame.view.seats, before.frame.view.seats);
  assert.equal(api.view(b.id), null);
  h.set(E.timer(E.restore(saved())).deadline);
  await api.pulse();
  assert.equal(api.view(c.id).members.length, 3);
  await api.pause();
});

import assert from "node:assert/strict";
import { m1Free as room, type StandardState, standardEngine } from "@odysseia/mahjong";
import { it } from "vitest";
import { clock, fixture } from "./fixture.js";

const start = () => room.init("四人免费房", { now: 0, random: () => 0 }).state;
const discard = { kind: "discard", tile: 4 };
const pong = { kind: "respond", choice: { kind: "pong", tiles: [6, 7] } };
const pass = { kind: "respond", choice: { kind: "pass" } };

it("摸打中整桌或分批离席，封局只升一个公开版，重放不复活旧行动窗", () => {
  const state = start();
  const old = room.project(state, null, 0).view;
  const timer = standardEngine.timer(state);
  assert.ok(timer);
  const first = standardEngine.leave(state, [0, 1], clock(1));
  assert.ok(first);
  assert.equal(room.project(first.state, null, 1).view.version, old.version);
  for (const step of [
    standardEngine.leave(state, [0, 1, 2, 3], clock(2)),
    standardEngine.leave(first.state, [2], clock(2, [3])),
  ]) {
    assert.ok(step);
    const end = room.project(step.state, null, 2).view;
    assert.equal(end.stage, "end");
    assert.equal(end.version, old.version + 1);
    assert.equal(end.remaining, old.remaining);
    assert.deepEqual(end.river, old.river);
    const restored = room.restore(JSON.parse(JSON.stringify(standardEngine.snapshot(step.state))));
    assert.deepEqual(room.project(restored, null, 2).view, end);
    assert.equal(standardEngine.finish(restored)?.reason, "abandoned");
    assert.equal(standardEngine.finish(restored)?.finalVersion, end.version);
    assert.equal(standardEngine.timer(restored), null);
    assert.equal(standardEngine.timeout(restored, timer, clock(timer.deadline)), null);
    assert.equal(room.reduce(restored, 0, roomId, act(state, discard), clock(3)), null);
  }
});

it("响应中全离保留私锁至截止，收窗和封局共用一次公开推进", () => {
  const state = open();
  const before = room.project(state, null, 500);
  const locked = room.reduce(state, 1, roomId, act(state, pong), clock(500, [0, 1, 2, 3]));
  assert.ok(locked);
  assert.deepEqual(room.project(locked.state, null, 500), before);
  const timer = standardEngine.timer(locked.state);
  assert.ok(timer);
  const closed = standardEngine.timeout(locked.state, timer, clock(timer.deadline));
  assert.ok(closed);
  const end = room.project(closed.state, null, timer.deadline).view;
  assert.equal(end.stage, "end");
  assert.equal(end.version, before.view.version + 1);
  assert.equal(end.river[0]?.takenBy, 1);
});

const roomId = "合成房";
function act(state: StandardState, action: unknown, actionId = "操作") {
  const { gameId, version } = room.project(state, null, state.now).view;
  return { type: "act", roomId, actionId, gameId, expectedVersion: version, action };
}

function open() {
  const state = start();
  const step = room.reduce(state, 0, roomId, act(state, discard, "庄弃"), clock(250));
  assert.ok(step);
  return step.state;
}

it("四席按认证席号投影，观战无本人字段，拒绝错桌、过期、伪造身份与非法动作", () => {
  const state = start();
  const frame = room.project(state, null, 0);
  assert.equal(frame.game, "m1");
  assert.equal(frame.view.variant, "大众麻将");
  assert.equal(frame.view.mine, null);
  assert.ok(!("viewerSeat" in frame.view));
  assert.deepEqual(Object.keys(frame.view).sort(), [
    "actor",
    "busy",
    "counts",
    "dealer",
    "gameId",
    "melds",
    "mine",
    "offer",
    "remaining",
    "result",
    "river",
    "seconds",
    "stage",
    "variant",
    "version",
  ]);
  assert.deepEqual(frame.view.counts, [14, 13, 13, 13]);
  assert.equal(frame.view.seconds, 15);
  const seen = new Set<number>();
  for (const seat of [0, 1, 2, 3] as const) {
    const { mine, viewerSeat, ...shared } = room.project(state, seat, 0).view;
    assert.equal(viewerSeat, seat);
    assert.ok(mine);
    assert.deepEqual({ ...shared, mine: null }, frame.view);
    assert.deepEqual(Object.keys(mine).sort(), ["actions", "drawn", "hand", "locked"]);
    assert.deepEqual(Object.keys(mine.hand), ["concealed"]);
    for (const tile of mine.hand.concealed) seen.add(tile);
  }
  assert.equal(seen.size, 53);
  const command = act(state, discard);
  const before = standardEngine.snapshot(state);
  for (const bad of [
    null,
    { ...command, seat: 0 },
    { ...command, type: "leave" },
    { ...command, roomId: "另一房" },
    { ...command, actionId: "" },
    { ...command, gameId: "另一局" },
    { ...command, expectedVersion: 0 },
    { ...command, action: { ...discard, extra: true } },
    { ...command, action: { ...discard, tile: "4" } },
    { ...command, action: pass },
  ]) {
    assert.equal(room.reduce(state, 0, roomId, bad, clock(1)), null);
  }
  for (const seat of [null, 1, 2, 3] as const) {
    assert.equal(room.reduce(state, seat, roomId, command, clock(1)), null);
  }
  assert.equal(room.reduce(state, 0, roomId, command, clock(15000)), null);
  assert.deepEqual(standardEngine.snapshot(state), before);
});

it("同窗私锁不改变他席与观战视图，恢复仍接受其他席的公开版本，截止仅领取一次", () => {
  const state = open();
  const command = act(state, pong);
  const frame = room.project(state, 1, 250).view;
  assert.deepEqual(frame.offer, { kind: "discard", source: 0, face: 1 });
  assert.equal(frame.seconds, 6);
  for (const tiles of [[6, 6], [4, 6], [6], [5, 6, 7], ["6", 7]]) {
    const action = { ...pong, choice: { ...pong.choice, tiles } };
    assert.equal(room.reduce(state, 1, roomId, act(state, action), clock(500)), null);
  }
  const step = room.reduce(state, 1, roomId, command, clock(500));
  assert.ok(step);
  const locked = room.restore(JSON.parse(JSON.stringify(standardEngine.snapshot(step.state))));
  assert.deepEqual(room.project(locked, 1, 500).view.mine?.locked, pong.choice);
  for (const seat of [null, 0, 2, 3] as const) {
    assert.deepEqual(room.project(locked, seat, 500), room.project(state, seat, 500));
  }
  assert.equal(room.reduce(locked, 1, roomId, command, clock(501)), null);
  assert.equal(room.reduce(locked, 1, roomId, act(state, pass, "另号改选"), clock(501)), null);
  const wrong = { ...act(state, pass), expectedVersion: locked.version };
  assert.equal(room.reduce(locked, 2, roomId, wrong, clock(501)), null);
  const next = room.reduce(locked, 2, roomId, act(state, pass), clock(501));
  assert.equal(next, null);
  assert.deepEqual(room.project(locked, 2, 501).view.mine?.actions, []);
  const timer = standardEngine.timer(locked);
  assert.ok(timer);
  assert.equal(timer.deadline, 850);
  assert.equal(standardEngine.timeout(locked, timer, clock(849)), null);
  const resolved = standardEngine.timeout(locked, timer, clock(850));
  assert.ok(resolved);
  const claimed = room.project(resolved.state, 1, 850).view;
  assert.equal(claimed.actor, 1);
  assert.deepEqual(claimed.river, [{ seat: 0, face: 1, takenBy: 1 }]);
  assert.deepEqual(claimed.melds[1], [{ kind: "pong", faces: [1, 1, 1] }]);
  assert.deepEqual(
    claimed.mine?.hand.concealed.filter((t) => t >= 4 && t <= 7),
    [5],
  );
  assert.equal(standardEngine.timeout(resolved.state, timer, clock(6250)), null);
});

it("免费房拒绝金币和四秒对照快照，已离席只看公开桌", () => {
  for (const other of [fixture(), fixture([], {}, { mode: "free", timing: "control4" })]) {
    assert.throws(() => room.restore(standardEngine.snapshot(other)));
    assert.throws(() => room.project(other, null, 0));
  }
  const state = open();
  const left = standardEngine.leave(state, [1], clock(300));
  assert.ok(left);
  assert.deepEqual(room.project(left.state, 1, 300), room.project(left.state, null, 300));
  assert.equal(room.reduce(left.state, 1, roomId, act(state, pong), clock(301)), null);
});

it("暗杠只展示种类，终局撤下所有私手和操作，理论结果保留在服务端", () => {
  const state = fixture([[0, 0, 0, 0]], {}, { mode: "free", timing: "relaxed" });
  assert.equal(room.project(state, 0, 0).view.seconds, 30);
  const kong = act(state, { kind: "concealedKong", tile: 0 });
  const step = room.reduce(state, 0, roomId, kong, clock(1));
  assert.ok(step);
  for (const viewer of [null, 0, 1, 2, 3] as const) {
    const { view } = room.project(step.state, viewer, 1);
    assert.deepEqual(view.melds[0], [{ kind: "concealedKong" }]);
    assert.equal(view.remaining, 82);
  }
  const win = fixture([[0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6]], {}, { mode: "free" });
  const done = room.reduce(win, 0, roomId, act(win, { kind: "self" }), clock(1));
  assert.ok(done);
  assert.ok(standardEngine.finish(done.state)?.theory);
  const end = room.project(done.state, null, 1);
  assert.equal(end.view.stage, "end");
  assert.equal(end.view.seconds, null);
  assert.deepEqual(end.view.result, { winners: [0] });
  assert.equal(end.view.mine, null);
  for (const seat of [0, 1, 2, 3] as const) {
    assert.deepEqual(room.project(done.state, seat, 1), end);
  }
});

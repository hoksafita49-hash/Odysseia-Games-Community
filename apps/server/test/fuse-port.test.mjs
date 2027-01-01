import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import * as api from "@odysseia/bomb-party";
import { test } from "vitest";
import { fusePort } from "../four/fuse-port.mjs";

const port = fusePort(api);
const roomId = randomUUID();
const middle = (bound) => Math.floor(bound / 2);
const zero = () => 0;
function noRoll() {
  assert.fail("不应消耗随机数");
}

function start(count, random = middle) {
  const gameId = randomUUID();
  const { state } = port.init(gameId, { now: 0, random }, count);
  assert.equal(port.id(state), gameId);
  assert.equal(port.version(state), 1);
  return state;
}

function binding(s, seat) {
  return { roomId, gameId: port.id(s), seat };
}

function projected(s, seat, epoch = 1) {
  const p = port.project(s, { ...binding(s, seat), epoch }, s.board.now);
  const view = api.fuseRound.project(s, seat);
  // 全帧对照但不在失败时打印私有牌面。
  assert.ok(
    isDeepStrictEqual(p, { frame: { game: "fuse", epoch, view }, stateVersion: view.baseVersion }),
  );
  if (view.self) assert.equal(view.self.seat, seat);
  if (seat === null || port.wonSeat(s, seat) || port.finish(s)) assert.equal(view.self, null);
  return p;
}

function view(s, seat) {
  return projected(s, seat).frame.view;
}

function command(s, seat, type, select = () => true) {
  const { frame, stateVersion } = projected(s, seat);
  const action = frame.view.self?.actions.find((a) => a.type === type && select(a));
  assert.ok(action, "缺少本人合法动作");
  return {
    type: "act",
    roomId,
    gameId: frame.view.gameId,
    actionId: randomUUID(),
    expectedVersion: stateVersion,
    action,
  };
}

function act(s, seat, c, now, ctx = {}) {
  const next = port.act(s, binding(s, seat), c, { now, random: noRoll, ...ctx });
  assert.ok(next, "本人原始合法命令被拒绝");
  assert.equal(port.snapshot(next.state).stateVersion, port.snapshot(s).stateVersion + 1);
  return next.state;
}

function recover(s) {
  const saved = JSON.parse(JSON.stringify(port.snapshot(s)));
  const restored = port.restore(saved);
  assert.deepEqual(port.timer(restored), port.timer(s));
  assert.deepEqual(port.finish(restored), port.finish(s));
  assert.equal(port.version(restored), port.version(s));
  for (const seat of [null, ...Array.from({ length: port.playerCount(s) }, (_, i) => i)]) {
    assert.ok(isDeepStrictEqual(projected(restored, seat, 2), projected(s, seat, 2)));
  }
  return restored;
}

test("工坊注入真实游戏包，二至五席按本局人数开局，拒绝无效绑定和跨局命令", () => {
  assert.equal(port.game, "fuse");
  for (const n of [1, 2.5, 6, undefined]) assert.throws(() => start(n, noRoll), /工坊/);
  for (const n of [2, 3, 4, 5]) {
    const s = start(n);
    assert.equal(port.playerCount(s), n);
    assert.equal(port.review(s), false);
    const open = view(s, null);
    assert.equal(open.players.length, n);
    assert.equal(open.deadline, 30000);
    for (const { seat } of open.players) {
      assert.equal(view(s, seat).self.hand.length, 8);
      assert.equal(port.wonSeat(s, seat), false);
    }
    const own = { ...binding(s, open.actor), epoch: 1 };
    for (const invalid of [
      { seat: -1 },
      { seat: n },
      { seat: undefined },
      { seat: 1.5 },
      { epoch: -1 },
      { epoch: 0.5 },
      { gameId: randomUUID() },
    ])
      assert.equal(port.project(s, { ...own, ...invalid }, 0), null);
    const c = command(s, open.actor, "draw");
    const ctx = { now: 10, random: noRoll };
    for (const patch of [
      { seat: null },
      { seat: n },
      { seat: (open.actor + 1) % n },
      { roomId: randomUUID() },
      { gameId: randomUUID() },
    ])
      assert.equal(port.act(s, { ...own, ...patch }, c, ctx), null);
    for (const patch of [
      { seat: open.actor },
      { type: "leave" },
      { roomId: randomUUID() },
      { gameId: randomUUID() },
      { expectedVersion: 0 },
      { actionId: "非房间命令" },
      { action: { ...c.action, id: 1 } },
    ])
      assert.equal(port.act(s, own, { ...c, ...patch }, ctx), null);
    assert.equal(port.version(s), 1);
    assert.equal(port.timer(s).deadline, 30000);
  }
});

test("秘密选人、给牌两端用本人版，掉线和接管不改命令版，合法给牌先于同批退出", () => {
  const s = start(3);
  const sender = 1,
    target = 2;
  const select = act(s, sender, command(s, sender, "request"), 1000);
  const choose = command(select, sender, "request-target", (a) => a.target === target);
  assert.equal(choose.expectedVersion, 2);
  assert.equal(view(select, sender).deadline, 16000);
  for (const seat of [0, target, null])
    assert.ok(isDeepStrictEqual(projected(select, seat), projected(s, seat)));
  const old = port.timer(select);
  const off = port.presence(select, sender, "offline", { now: 2000, random: noRoll }).state;
  const back = recover(port.presence(off, sender, "online", { now: 3000, random: noRoll }).state);
  assert.equal(port.version(back), 2);
  assert.equal(port.snapshot(back).stateVersion, 4);
  assert.equal(view(back, sender).deadline, 76000);
  assert.equal(port.timeout(back, old, { now: 16000, random: noRoll }), null);
  assert.equal(
    port.act(
      back,
      binding(back, sender),
      { ...choose, expectedVersion: 4 },
      { now: 3001, random: noRoll },
    ),
    null,
  );
  const asked = recover(act(back, sender, choose, 4000));
  assert.equal(port.version(asked), 3);
  assert.equal(port.timer(asked).deadline, 19000);
  for (const seat of [0, null])
    assert.ok(isDeepStrictEqual(projected(asked, seat), projected(s, seat)));
  for (const seat of [sender, target]) {
    const v = view(asked, seat);
    assert.equal(v.baseVersion, 3);
    assert.equal(v.deadline, 19000);
    assert.deepEqual(v.self.request, { from: sender, target });
    assert.equal(v.actor, target);
  }
  const card = view(asked, target).self.hand[3];
  const give = command(asked, target, "give", (a) => a.id === card.id);
  assert.equal(
    port.act(
      asked,
      binding(asked, target),
      { ...give, expectedVersion: projected(asked, null).stateVersion },
      { now: 4001, random: noRoll },
    ),
    null,
  );
  const paid = recover(act(asked, target, give, 18999, { leaving: [target], random: zero }));
  assert.ok(isDeepStrictEqual(view(paid, sender).self.hand.at(-1), card));
  assert.equal(view(paid, sender).actor, sender);
  assert.equal(port.wonSeat(paid, target), true);
  assert.ok(isDeepStrictEqual(view(paid, target), view(paid, null)));
  assert.equal(port.act(paid, binding(paid, target), give, { now: 18999, random: noRoll }), null);
  assert.equal(port.leave(paid, [target], { now: 18999, random: noRoll }), null);
});

test("选人截止按真实计时窗裁决，旁观仍见原窗，出局席只保留公开投影", () => {
  const s = start(4);
  const who = view(s, null).actor;
  const pending = act(s, who, command(s, who, "request"), 0);
  const cmd = command(pending, who, "request-target");
  const timer = port.timer(pending);
  assert.equal(timer.deadline, 15000);
  assert.equal(view(pending, null).deadline, 30000);
  const accepted = act(pending, who, cmd, 14999);
  assert.equal(port.timer(accepted).deadline, 29999);
  assert.equal(port.timeout(accepted, timer, { now: 15000, random: noRoll }), null);
  const saved = recover(pending);
  assert.equal(port.act(saved, binding(saved, who), cmd, { now: 15000, random: noRoll }), null);
  const expired = recover(port.timeout(saved, timer, { now: 15000, random: zero }).state);
  assert.equal(port.wonSeat(expired, who), true);
  assert.equal(view(expired, null).players[who].out, "timeout");
  assert.equal(view(expired, null).bombs, 2);
  assert.ok(isDeepStrictEqual(view(expired, who), view(expired, null)));
  assert.equal(port.presence(expired, who, "online", { now: 15001, random: noRoll }), null);
});

test("整手交换只成交一次，目标看不到确认前的选择，过期版本及重复动作不复用", () => {
  const s = start(3);
  const first = command(s, 1, "swap");
  const pending = recover(act(s, 1, first, 100));
  assert.ok(isDeepStrictEqual(view(pending, 0), view(s, 0)));
  const swap = command(pending, 1, "swap-target", (a) => a.target === 0);
  const done = act(pending, 1, swap, 200);
  assert.ok(isDeepStrictEqual(view(done, 1).self.hand, view(s, 0).self.hand));
  assert.ok(
    isDeepStrictEqual(
      view(done, 0).self.hand,
      view(s, 1).self.hand.filter((c) => c.id !== first.action.id),
    ),
  );
  const ctx = { now: 300, random: noRoll };
  assert.equal(port.act(done, binding(done, 1), swap, ctx), null);
  const reused = { ...command(done, 1, "draw"), actionId: swap.actionId };
  assert.equal(port.act(done, binding(done, 1), reused, ctx), null);
  assert.equal(view(done, 1).baseVersion, 3);
});

test("回插中间位置与堆底，恢复前后对方、公开版本与截止均不提前揭示位置", () => {
  const s = start(2, (n) => n - 1);
  const danger = act(s, 1, command(s, 1, "bottom"), 100);
  const holding = recover(act(danger, 1, command(danger, 1, "defuse"), 200));
  const v = view(holding, 1);
  assert.equal(v.self.actions.length, v.remaining + 1);
  const insert = (i) =>
    recover(
      act(
        holding,
        1,
        command(holding, 1, "reinsert", (a) => a.position === i),
        300,
      ),
    );
  const middle = insert(2);
  const bottom = insert(v.remaining + 1);
  for (const seat of [null, 0, 1])
    assert.ok(isDeepStrictEqual(projected(middle, seat), projected(bottom, seat)));
  assert.equal(view(middle, 0).deadline, 30300);
});

test("连续出局不缩号，追加席超时不抢正常回合，换局才按新人数分席", () => {
  const s = start(5);
  const pending = act(s, 2, command(s, 2, "delegate"), 100);
  const extra = act(
    pending,
    2,
    command(pending, 2, "delegate-target", (a) => a.target === 4),
    200,
  );
  const first = port.leave(extra, [0], { now: 300, random: zero }).state;
  const second = recover(port.leave(first, [1], { now: 400, random: zero }).state);
  assert.equal(port.playerCount(second), 5);
  assert.deepEqual(view(second, null).turn, {
    seat: 4,
    kind: "extra",
    extraBySeat: [0, 0, 0, 0, 1],
  });
  assert.equal(view(second, null).bombs, 2);
  const timer = port.timer(second);
  const after = recover(port.timeout(second, timer, { now: timer.deadline, random: zero }).state);
  assert.equal(view(after, null).actor, 3);
  for (const seat of [0, 1, 4]) {
    assert.equal(port.wonSeat(after, seat), true);
    assert.ok(isDeepStrictEqual(view(after, seat), view(after, null)));
  }
  const old = command(after, 3, "draw");
  const end = recover(port.leave(after, [2], { now: timer.deadline + 1, random: zero }).state);
  assert.equal(port.playerCount(end), 5);
  assert.equal(port.wonSeat(end, 3), false);
  assert.equal(port.finish(end).winner, 3);
  assert.equal(port.summary(port.finish(end), 3), "本局获胜");
  assert.equal(port.summary(port.finish(end), 4), "本局出局");
  assert.equal(projected(end, null).stateVersion, null);
  const next = start(2);
  assert.notEqual(port.id(next), port.id(end));
  assert.deepEqual(
    view(next, null).players.map((p) => p.seat),
    [0, 1],
  );
  assert.equal(port.act(next, binding(next, 1), old, { now: 1, random: noRoll }), null);
  const all = port.leave(next, [1, 0], { now: 2, random: zero }).state;
  assert.equal(port.finish(all).winner, null);
  assert.equal(port.summary(port.finish(all), 0), "本局无胜者");
});

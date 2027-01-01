import { randomUUID } from "node:crypto";
import * as api from "@odysseia/bluff-deck/fog-harbor";
import { expect, test } from "vitest";
import { fogPort } from "../four/fog-port.mjs";

const port = fogPort(api);
const roomId = randomUUID();
const gameId = randomUUID();
const ruleVersion = "fog-harbor-draft-2";
const binding = (seat) => ({ roomId, gameId, seat });
const audience = (seat) => ({ ...binding(seat), epoch: 3 });
const ctx = (now = 10) => ({ now, random: () => 0 });
const noDraw = (now) => ({
  now,
  random: () => {
    throw new Error("不应消耗随机数");
  },
});
const copy = (value) => JSON.parse(JSON.stringify(value));
const start = (draws = []) =>
  port.init(gameId, { now: 10, random: () => draws.shift() ?? 0 }, 4).state;
const view = (state, seat, now = state.now) => port.project(state, audience(seat), now).frame.view;
const command = (s, action) => ({
  type: "act",
  roomId,
  gameId,
  actionId: randomUUID(),
  expectedVersion: port.version(s),
  action,
});
const challenge = { type: "challenge" };
const cut = (slot) => ({ type: "cut", slot });

function play(s, seat, n = 1) {
  return {
    type: "play",
    cardIds: view(s, seat)
      .game.hand.slice(0, n)
      .map((c) => c.id),
  };
}

function move(s, seat, action, context = ctx(s.now + 1)) {
  const step = port.act(s, binding(seat), command(s, action), context);
  expect(step?.events).toHaveLength(1);
  expect(port.version(step.state)).toBe(port.version(s) + 1);
  return step.state;
}

function restored(s) {
  const saved = copy(port.snapshot(s));
  const back = port.restore(saved);
  expect(port.snapshot(back)).toEqual(saved);
  expect(port.timer(back)).toEqual(port.timer(s));
  expect(port.finish(back)).toEqual(port.finish(s));
  for (const seat of [0, 1, 2, 3, null]) expect(view(back, seat)).toEqual(view(s, seat));
  return back;
}

test("仅四席开新局，终局前后沿用本局原席，投影绑定房号、局号和代次", () => {
  expect(port.game).toBe("fog");
  for (const count of [undefined, 2, 3, 5, "4", [0, 1, 2, 3]])
    expect(() => port.init(gameId, ctx(), count)).toThrow("四席");
  const s = start();
  expect(port.review(s)).toBe(false);
  expect(port.id(s)).toBe(gameId);
  expect(port.playerCount(s)).toBe(4);
  const pub = view(s, null);
  expect(port.project(s, audience(null), 10)).toEqual({
    frame: { game: "fog", epoch: 3, view: pub },
    stateVersion: 1,
  });
  expect(pub).toEqual({
    roomId,
    gameId,
    ruleVersion,
    self: null,
    stateVersion: 1,
    clock: { now: 10, deadline: 30010 },
    result: null,
    game: {
      phase: "play",
      round: 1,
      target: "sun",
      actor: 0,
      players: [0, 1, 2, 3].map((seat) => ({ seat, count: 5, active: true, remainingFuses: 3 })),
      last: null,
      reveal: null,
      hand: [],
      legal: [],
    },
  });
  const seen = new Set();
  for (const seat of [0, 1, 2, 3]) {
    const mine = view(s, seat);
    expect(mine.self).toBe(seat);
    expect(mine.game.hand).toHaveLength(5);
    for (const c of mine.game.hand) seen.add(c.id);
    expect(mine.game).toEqual({
      ...pub.game,
      hand: mine.game.hand,
      legal: seat === 0 ? ["play"] : [],
      ownFuses: [1, 2, 3],
    });
  }
  expect(seen.size).toBe(20);
  for (const patch of [
    { roomId: "" },
    { gameId: randomUUID() },
    { epoch: -1 },
    { epoch: 1.2 },
    { seat: 4 },
    { seat: "0" },
    { seat: undefined },
  ]) {
    expect(port.project(s, { ...audience(0), ...patch }, 10)).toBeNull();
  }
  expect(port.project(s, audience(0), 9)).toBeNull();
});

test("只改他席暗牌和危险位置，出牌前后本人和旁观投影完全一致", () => {
  const a = start(),
    b = start([0, 0, 1, 0, 2, 0, 0, 0, 0, 0, 0, 1]);
  expect(view(a, 1).game.hand).not.toEqual(view(b, 1).game.hand);
  for (const seat of [0, null]) expect(view(a, seat)).toEqual(view(b, seat));
  const left = move(a, 0, play(a, 0));
  const right = move(b, 0, play(b, 0));
  for (const seat of [0, null]) expect(view(left, seat)).toEqual(view(right, seat));
  expect(view(left, null).game).toMatchObject({ last: { seat: 0, count: 1 }, reveal: null });
});

test("拒绝冒席、错房错局、重号改动、伪造线号和超时，拒绝不抽值不改状态", () => {
  const s = start();
  const before = copy(port.snapshot(s));
  const c = command(s, play(s, 0));
  for (const patch of [
    { roomId: randomUUID() },
    { gameId: randomUUID() },
    { expectedVersion: 0 },
    { seat: 0 },
    { actionId: "x" },
    { type: "leave" },
    { action: play(s, 1) },
    { action: challenge },
  ]) {
    expect(port.act(s, binding(0), { ...c, ...patch }, noDraw(11))).toBeNull();
  }
  for (const seat of [1, null, -1, 4, "0"])
    expect(port.act(s, binding(seat), c, noDraw(11))).toBeNull();
  expect(port.act(s, { ...binding(0), gameId: randomUUID() }, c, noDraw(11))).toBeNull();
  expect(port.act(s, binding(0), c, noDraw(30010))).toBeNull();
  expect(port.snapshot(s)).toEqual(before);
  const down = port.act(s, binding(0), c, noDraw(30009)).state;
  expect(port.act(down, binding(0), c, noDraw(30009))).toBeNull();
  const ask = command(down, challenge);
  const pending = port.act(down, binding(3), ask, noDraw(30010)).state;
  const saved = copy(port.snapshot(pending));
  for (const action of [
    { type: "cut", fuse: 1 },
    { ...cut(1), seat: 3 },
    cut("1"),
    cut(0),
    cut(4),
    cut(1.5),
  ]) {
    expect(port.act(pending, binding(3), command(pending, action), noDraw(30011))).toBeNull();
  }
  const reused = { ...command(pending, cut(1)), actionId: ask.actionId };
  expect(port.act(pending, binding(3), reused, noDraw(30011))).toBeNull();
  expect(port.snapshot(pending)).toEqual(saved);
});

test("甲确定剪线后乙首次掉线，恢复后原窗截止前仍可剪一次，截止时只能弃权", () => {
  // 月亮主题，甲出太阳被质疑，第三根危险。
  const s = start([0, 2, 0, 0, 0, 1]);
  const pending = move(move(s, 0, play(s, 0)), 3, challenge);
  const chosen = command(pending, cut(1));
  const before = view(pending, 0);
  expect(before.game).toMatchObject({ actor: 0, legal: ["cut"], ownFuses: [1, 2, 3] });
  const off = port.presence(pending, 1, "offline", noDraw(15010));
  expect(off.events).toEqual([
    { type: "disconnect", version: 4, now: 15010, round: 1, phase: "cut", actor: 0 },
  ]);
  const back = restored(off.state);
  expect(port.snapshot(back)).toMatchObject({ stateVersion: 4, eventSeq: 4 });
  expect(port.version(back)).toBe(chosen.expectedVersion);
  for (const seat of [0, 1, 2, 3, null]) {
    const frame = port.project(back, audience(seat), 15011);
    expect(frame.stateVersion).toBe(chosen.expectedVersion);
    expect(frame.frame.view.stateVersion).toBe(frame.stateVersion);
    expect(frame.frame.view.game).toEqual(view(pending, seat).game);
  }
  const due = port.timer(back);
  expect(due.deadline).toBe(15012);
  expect(port.act(back, binding(0), { ...chosen, expectedVersion: 4 }, noDraw(15011))).toBeNull();
  expect(port.act(back, binding(0), chosen, noDraw(15012))).toBeNull();
  const expired = restored(port.timeout(back, due, ctx(15012)).state);
  expect(view(expired, 0).game.players[0]).toMatchObject({ active: false, remainingFuses: 3 });
  expect(port.act(expired, binding(0), chosen, noDraw(15013))).toBeNull();
  const next = restored(port.act(back, binding(0), chosen, ctx(15011)).state);
  expect(view(next, 0).game).toMatchObject({ actor: 0, round: 2, ownFuses: [2, 3] });
  expect(port.version(next)).toBe(chosen.expectedVersion + 1);
  expect(port.snapshot(next)).toMatchObject({ stateVersion: 5, eventSeq: 5 });
  expect(port.act(next, binding(0), chosen, noDraw(15011))).toBeNull();
  expect(port.timeout(next, due, noDraw(15012))).toBeNull();
});

test("待剪线首次掉线加一分钟，恢复保留已剪颜色，安全后旧计时和旧请求失效", () => {
  const opening = start([0, 0, 0, 0, 2]);
  const down = move(opening, 0, play(opening, 0));
  const pending = move(restored(down), 3, challenge);
  const old = port.timer(pending);
  expect(old.deadline).toBe(15012);
  const previous = command(pending, cut(1));
  // 平台暂停不发个人掉线事件，恢复沿用逻辑钟，余下六秒。
  const resumed = restored(pending);
  expect(view(resumed, 3, 9012).clock).toEqual({ now: 9012, deadline: 15012 });
  const off = port.presence(resumed, 3, "offline", noDraw(9012));
  expect(off.events[0].type).toBe("disconnect");
  const back = restored(off.state);
  expect(port.version(back)).toBe(port.version(pending) + 1);
  expect(port.act(back, binding(3), previous, noDraw(9013))).toBeNull();
  expect(view(back, 3, 9012).clock).toEqual({ now: 9012, deadline: 75012 });
  expect(port.presence(back, 3, "online", noDraw(10012))).toBeNull();
  expect(port.presence(back, 3, "offline", noDraw(11012))).toBeNull();
  expect(port.timeout(back, old, noDraw(old.deadline))).toBeNull();
  const request = command(back, cut(1));
  const round2 = restored(port.act(back, binding(3), request, ctx(75011)).state);
  expect(view(round2, 3).game).toMatchObject({
    round: 2,
    actor: 3,
    ownFuses: [2, 3],
    legal: ["play"],
  });
  expect(view(round2, 0).game.ownFuses).toEqual([1, 2, 3]);
  expect(view(round2, null).game).not.toHaveProperty("ownFuses");
  expect(port.presence(round2, 3, "offline", noDraw(75012))).toBeNull();
  expect(port.act(round2, binding(3), request, noDraw(75012))).toBeNull();
  const claim = move(round2, 3, play(round2, 3));
  const again = restored(move(claim, 2, challenge));
  expect(view(again, 3).game.legal).toEqual(["cut"]);
  const eliminated = restored(move(again, 3, cut(2), { ...ctx(75014), leaving: [2] }));
  expect(port.wonSeat(eliminated, 3)).toBe(true);
  expect(port.wonSeat(eliminated, 2)).toBe(true);
  expect(port.wonSeat(eliminated, 1)).toBe(false);
  expect(port.playerCount(eliminated)).toBe(4);
  expect(view(eliminated, 3).game).toEqual(view(eliminated, null).game);
  expect(view(eliminated, 1).game).toMatchObject({ actor: 1, legal: ["play"], round: 3 });
  expect(port.presence(eliminated, 3, "offline", noDraw(75015))).toBeNull();
});

test("旁席首次断线不改当前截止，轮到本人只加一次，到期与同批退出结清无胜者", () => {
  const s = start();
  const waiting = port.presence(s, 3, "offline", noDraw(100)).state;
  expect(port.timer(waiting).deadline).toBe(30010);
  const next = move(restored(waiting), 0, play(waiting, 0), noDraw(200));
  const due = port.timer(next);
  expect(due.deadline).toBe(90200);
  expect(port.presence(next, 3, "offline", noDraw(90200))).toBeNull();
  expect(port.timeout(next, due, noDraw(90199))).toBeNull();
  const end = restored(port.timeout(next, due, { ...noDraw(90200), leaving: [0, 1, 2] }).state);
  expect(port.timer(end)).toBeNull();
  expect(port.finish(end)).toEqual({ reason: "all-left", winner: null });
  expect(port.summary(port.finish(end), 0)).toBe("本局无胜者");
  expect(port.outcome(end).paint).toBeNull();
  expect(port.timeout(end, due, noDraw(90201))).toBeNull();
  expect(view(end, null).clock).toBeNull();
});

test("四席仅用本人可见动作到唯一胜者，恢复后不会重新裁决，跨局旧动作、计时均拒绝", () => {
  let s = start();
  const old = port.timer(s);
  const first = command(s, play(s, 0));
  // 固定洗序下，甲出太阳、丙出月亮、乙出太阳。依次罚丁、丙、甲。
  const penalties = [];
  for (let i = 0; i < 9; i++) {
    const { game: pub } = view(s, null);
    const me = view(s, pub.actor).game;
    const action = me.legal.includes("cut")
      ? cut(1)
      : me.legal.includes("challenge")
        ? challenge
        : play(s, pub.actor);
    if (action.type === "cut") penalties.push(pub.actor);
    s = move(s, pub.actor, action);
  }
  expect(penalties).toEqual([3, 2, 0]);
  const end = restored(s);
  const result = port.finish(end);
  expect(result).toEqual({ reason: "last", winner: 1 });
  expect(port.outcome(end)).toEqual({ paint: 0 });
  expect(port.summary(result, 1)).toBe("本局获胜");
  expect(port.summary(result, 0)).toBe("本局落败");
  expect(port.summary(result, null)).toBe("本局结束");
  expect(port.leave(end, [1], noDraw(100))).toBeNull();
  expect(port.finish(end)).toEqual(result);
  const nextId = randomUUID();
  const fresh = port.init(nextId, ctx(), 4).state;
  expect(port.act(fresh, { ...binding(0), gameId: nextId }, first, noDraw(11))).toBeNull();
  expect(port.timeout(fresh, old, noDraw(old.deadline))).toBeNull();
});

test("离席只淘汰一次，保留原席与最近暗手，最后两席同批离开无人获胜", () => {
  const fresh = start();
  const down = move(fresh, 0, play(fresh, 0));
  const pair = restored(port.leave(down, [1, 3], noDraw(12)).state);
  expect(port.playerCount(pair)).toBe(4);
  expect(view(pair, 2).game).toMatchObject({
    actor: 2,
    legal: ["play", "challenge"],
    last: { seat: 0, count: 1 },
    reveal: null,
  });
  expect(view(pair, 1).game).toEqual(view(pair, null).game);
  expect(port.leave(pair, [1], noDraw(13))).toBeNull();
  const end = restored(port.leave(pair, [0, 2], noDraw(14)).state);
  expect(port.finish(end)).toEqual({ reason: "all-left", winner: null });
  expect(port.playerCount(end)).toBe(4);
  expect(port.timer(end)).toBeNull();
});

test("旧版局和夹带额外字段的快照拒绝接入", () => {
  const engine = api.fogHarborEngine;
  const legacy = start();
  legacy.journal.input.ruleVersion = "fog-harbor-draft-1";
  expect(() => port.restore(engine.snapshot(legacy))).toThrow();
  expect(port.project(legacy, audience(0), 10)).toBeNull();
  const saved = copy(port.snapshot(start()));
  saved.data.draws.pop();
  expect(() => port.restore(saved)).toThrow();
  expect(() => port.restore({ ...port.snapshot(start()), extra: true })).toThrow();
});

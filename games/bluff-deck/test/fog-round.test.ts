import { seats } from "@odysseia/game-sdk";
import { expect, test } from "vitest";
import {
  disconnectFogSeat,
  FOG_VERSION_2,
  type FogAction,
  type FogInput,
  type FogState,
  fogHarborEngine as game,
} from "../src/fog-harbor.js";

const input: FogInput = { gameId: "fog-round", ruleVersion: FOG_VERSION_2 };
const challenge = { type: "challenge" } as const;
const zero = () => 0;
const noDraw = () => {
  throw new Error("不应抽取随机数");
};

function start(draws: number[] = [], now = 10) {
  let index = 0;
  return game.init(input, { now, random: () => draws[index++] ?? 0 }).state;
}

function json<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

function restored(s: FogState) {
  const saved = json(game.snapshot(s));
  const back = game.restore(saved);
  expect(game.snapshot(back)).toEqual(saved);
  expect(back.actionVersion).toBe(s.actionVersion);
  expect(game.timer(back)).toEqual(game.timer(s));
  expect(game.finish(back)).toEqual(game.finish(s));
  for (const seat of [...seats, null])
    expect(game.project(back, seat)).toEqual(game.project(s, seat));
  return back;
}

function command(s: FogState, action: FogAction) {
  if (s.actor === null) throw new Error("缺少行动席");
  return {
    gameId: s.gameId,
    seat: s.actor,
    actionId: `op-${s.version}`,
    expectedVersion: s.actionVersion,
    action,
  };
}

function move(s: FogState, action: FogAction) {
  const step = game.reduce(s, command(s, action), {
    now: s.now,
    random: action.type === "cut" ? zero : noDraw,
  });
  if (!step) throw new Error("合法操作被拒绝");
  return step.state;
}

function play(s: FogState, count: number) {
  const cardIds = game
    .project(s, s.actor)
    .hand.slice(0, count)
    .map((c) => c.id);
  expect(cardIds).toHaveLength(count);
  return move(s, { type: "play", cardIds });
}

function timer(s: FogState) {
  const due = game.timer(s);
  if (!due) throw new Error("缺少计时");
  return due;
}

test("安全剪不同颜色后只有本人可区分，恢复后只能剪余线，重试不重复消耗", () => {
  // 甲首发真牌、丁质疑失败，丁的第三根为危险线。
  const pending = move(play(start([0, 0, 0, 0, 2]), 1), challenge);
  const first = command(pending, { type: "cut", fuse: 1 });
  const red = restored(move(pending, first.action));
  const yellow = restored(move(pending, { type: "cut", fuse: 2 }));
  const own = game.project(red, 3);
  expect(own).toMatchObject({
    fuses: [2, 3],
    round: 2,
    actor: 3,
    legal: ["play"],
  });
  expect(game.project(yellow, 3).fuses).toEqual([1, 3]);
  for (const seat of [0, 1, 2, null] as const) {
    const view = game.project(red, seat);
    expect(view).toEqual(game.project(yellow, seat));
    expect(view.players[3]).toEqual({ seat: 3, active: true, count: 5, remainingFuses: 2 });
    expect(view.fuses).toEqual(seat === null ? [] : [1, 2, 3]);
    expect(view.hand.every((c) => !own.hand.some((mine) => mine.id === c.id))).toBe(true);
  }
  expect(JSON.stringify(own)).not.toMatch(/"(?:trigger|remaining|deck|journal|draws)"/);
  own.fuses.pop();
  expect(game.project(red, 3).fuses).toEqual([2, 3]);
  expect(game.reduce(red, first, { now: 10, random: noDraw })).toBeNull();
  let s = red;
  for (const fuse of [2, 3] as const) {
    s = restored(move(play(s, 1), challenge));
    expect(game.project(s, 3)).toMatchObject({ legal: ["cut"], fuses: fuse === 2 ? [2, 3] : [3] });
    const next = command(s, { type: "cut", fuse });
    for (const invalid of [
      { ...first, expectedVersion: s.actionVersion },
      { ...next, actionId: first.actionId },
      command(s, first.action),
    ])
      expect(game.reduce(s, invalid, { now: 10, random: noDraw })).toBeNull();
    s = restored(move(s, next.action));
    expect(game.reduce(s, next, { now: 10, random: noDraw })).toBeNull();
  }
  expect(game.project(s, 3)).toEqual(game.project(s, null));
  expect(game.project(s, null)).toMatchObject({
    actor: 2,
    round: 4,
    reveal: { penalized: 3, eliminated: true },
  });
});

test.each([
  { name: "剪中安全线", fuse: 2, eliminated: false, remainingFuses: 2 },
  { name: "剪中危险线", fuse: 1, eliminated: true, remainingFuses: 2 },
  { name: "超时未剪", fuse: null, eliminated: true, remainingFuses: 3 },
] as const)(
  "丁$name，与离席同批结清，重发和恢复均保留裁决",
  ({ fuse, eliminated, remainingFuses }) => {
    // 甲出真牌，丁质疑受罚，第一根危险。丁和丙离桌后只剩甲乙。
    const pending = restored(move(play(start(), 1), challenge));
    const due = timer(pending);
    const step =
      fuse === null
        ? game.timeout(pending, due, { now: due.deadline, random: zero, leaving: [2] })
        : game.reduce(pending, command(pending, { type: "cut", fuse }), {
            now: due.deadline - 1,
            random: zero,
            leaving: [3, 2],
          });
    if (!step) throw new Error("未结清本批惩罚和离席");
    expect(step.events.map((e) => e.type)).toEqual([fuse === null ? "timeout" : "cut"]);
    const next = restored(step.state);
    const pub = game.project(next, null);
    expect(pub).toMatchObject({
      phase: "play",
      round: 2,
      actor: 1,
      reveal: { round: 1, penalized: 3, eliminated },
    });
    expect(pub.players.map((p) => p.active)).toEqual([true, true, false, false]);
    expect(pub.players[3]).toMatchObject({ count: 0, remainingFuses });
    expect(game.project(next, 3)).toEqual(pub);
  },
);

function lastPair() {
  const pair = game.leave(start(), [1, 2], { now: 11, random: noDraw });
  if (pair?.state.actor !== 0 || game.finish(pair.state)) throw new Error("应剩甲丁两席");
  return pair.state;
}

test.each(["甲丁退出", "丁甲退出", "甲到期和丁退出", "丁剪中危险和甲退出"])(
  "同批清场：%s，无人获胜，不再发牌或计时，恢复一致",
  (kind) => {
    const pair = lastPair();
    const due = game.timer(pair);
    if (!due) throw new Error("缺少到期计时");
    const ctx = { now: 12, random: noDraw };
    const clear = () => {
      if (kind === "甲到期和丁退出")
        return game.timeout(pair, due, { ...ctx, now: due.deadline, leaving: [3] });
      if (kind !== "丁剪中危险和甲退出")
        return game.leave(pair, kind === "甲丁退出" ? [0, 3] : [3, 0], ctx);
      const pending = move(play(pair, 1), challenge);
      return game.reduce(pending, command(pending, { type: "cut", fuse: 1 }), {
        ...ctx,
        leaving: [0],
      });
    };
    const step = clear();
    if (!step) throw new Error("未受理清场");
    const end = step.state;
    expect(game.finish(end)).toEqual({ reason: "all-left", winner: null });
    expect(game.timer(end)).toBeNull();
    expect(step.events).toHaveLength(1);
    expect(step.events[0]).toMatchObject({ round: 1, actor: null, phase: "finished" });
    const pub = game.project(end, null);
    expect(pub.players.every((p) => !p.active && p.count === 0)).toBe(true);
    expect(pub).toMatchObject({ hand: [], legal: [], fuses: [], last: null });
    for (const seat of seats) expect(game.project(end, seat)).toEqual(pub);
    if (kind === "丁剪中危险和甲退出")
      expect(pub.reveal).toMatchObject({ cards: ["sun"], penalized: 3, eliminated: true });
    const restored = game.restore(json(game.snapshot(end)));
    expect(restored).toEqual(end);
    expect(game.finish(restored)).toEqual({ reason: "all-left", winner: null });
  },
);

test("同批清场对照：分两批即使时间相同，第一批已经结清的胜者不被后续退出或到期改写", () => {
  const pair = lastPair();
  const due = game.timer(pair);
  if (!due) throw new Error("缺少计时");
  const ctx = { now: 12, random: noDraw };
  const step = game.leave(pair, [3], ctx);
  if (!step) throw new Error("未受理丁退出");
  const end = game.restore(json(game.snapshot(step.state)));
  expect(game.finish(end)).toEqual({ reason: "last", winner: 0 });
  expect(game.leave(end, [0], ctx)).toBeNull();
  expect(game.timeout(end, due, { ...ctx, now: due.deadline })).toBeNull();
  expect(game.finish(end)).toEqual({ reason: "last", winner: 0 });
});

test("固定四席、独立引线、随机首家、主题不耗牌，拒绝人数选项和混版快照", () => {
  const bounds: number[] = [];
  const state = game.init(input, {
    now: 10,
    random: (max) => {
      bounds.push(max);
      return max - 1;
    },
  }).state;
  expect(bounds).toEqual([4, 3, 3, 3, 3, 3, ...Array.from({ length: 19 }, (_, i) => 20 - i)]);
  expect(state.actor).toBe(3);
  expect(state.target).toBe("star");
  expect(state.deck).toEqual([
    "wild",
    "wild",
    ...Array(6).fill("star"),
    ...Array(6).fill("moon"),
    ...Array(6).fill("sun"),
  ]);
  const hands = seats.flatMap((seat) => {
    const view = game.project(state, seat);
    expect(view.hand).toHaveLength(5);
    expect(view.legal).toEqual(seat === 3 ? ["play"] : []);
    return view.hand.map((c) => c.id);
  });
  expect(new Set(hands).size).toBe(20);
  const saved = game.snapshot(state);
  expect(game.restore(json(saved))).toEqual(state);
  const legacy = { ...saved, ruleVersion: "fog-harbor-draft-1" };
  expect(() => game.restore(legacy as typeof saved)).toThrow();
  const mixed = { ...saved.data, input: { ...input, ruleVersion: legacy.ruleVersion } };
  expect(() => game.restore({ ...saved, data: mixed } as typeof saved)).toThrow();
  for (const patch of [
    { seatCount: 2 },
    { seatCount: 3 },
    { seatCount: 4 },
    { first: 1 },
    { lastHand: "lastHolderChallenges" },
  ]) {
    const data = { ...saved.data, input: { ...input, ...patch } as FogInput };
    expect(() => game.restore({ ...saved, data })).toThrow();
    expect(() => game.init(data.input, { now: 10, random: noDraw })).toThrow("开局");
  }
});

test.each([
  { draws: [18], cards: ["wild"], punished: 3 },
  { draws: [18, 18], cards: ["wild", "wild"], punished: 3 },
  { draws: [0, 17, 4], cards: ["sun", "wild", "sun"], punished: 3 },
  { draws: [0, 17, 5], cards: ["sun", "wild", "moon"], punished: 0 },
])("整手 $cards 只要出现非主题普通牌就惩罚出牌者，安全后罚者首发", ({ draws, cards, punished }) => {
  const values = [0, 0, 0, 0, 0, 0, ...draws];
  const down = play(start(values), cards.length);
  expect(game.project(down, null)).toMatchObject({
    target: "sun",
    last: { seat: 0, count: cards.length },
    reveal: null,
    hand: [],
    legal: [],
  });
  const pending = move(down, challenge);
  expect(game.project(pending, null).reveal).toEqual({
    round: 1,
    target: "sun",
    seat: 0,
    challenger: 3,
    cards,
    penalized: punished,
    eliminated: null,
  });
  expect(timer(pending).deadline).toBe(15010);
  expect(pending.actor).toBe(punished);
  const next = move(pending, { type: "cut", fuse: 2 });
  expect(next.actor).toBe(punished);
  expect(next.round).toBe(2);
  expect(timer(next).deadline).toBe(30010);
  expect(game.project(next, null).players[punished]).toMatchObject({
    active: true,
    remainingFuses: 2,
    count: 5,
  });
  expect(game.project(next, null)).toMatchObject({
    hand: [],
    legal: [],
    reveal: { eliminated: false },
  });
});

test("出空仍可质疑，跟牌后跳过空手，只翻最近一手，重发恢复空手席", () => {
  let s = start();
  for (const count of [3, 1, 1, 1, 2]) s = play(s, count);
  expect(game.project(s, 3)).toMatchObject({
    last: { seat: 0, count: 2 },
    actor: 3,
    legal: ["play", "challenge"],
  });
  for (const count of [1, 1, 2]) s = play(s, count);
  expect(s.actor).toBe(3);
  const pending = move(s, challenge);
  expect(game.project(pending, null).reveal).toMatchObject({
    seat: 1,
    challenger: 3,
    cards: ["moon", "moon"],
    penalized: 1,
  });
  const next = move(pending, { type: "cut", fuse: 1 });
  expect(next.actor).toBe(0);
  expect(game.project(next, 0).players[0]).toMatchObject({ active: true, count: 5 });
});

test("四席逆序，空手受罚，唯一持牌人只能手动质疑，逐段恢复至独胜", () => {
  let s = start();
  const order = [0, 3, 2, 1] as const;
  for (const seat of order) {
    expect(s.actor).toBe(seat);
    s = play(s, 3);
  }
  for (const seat of order.slice(0, -1)) {
    expect(s.actor).toBe(seat);
    s = play(s, 2);
    const after = game.project(s, seat);
    expect(after).toMatchObject({ last: { seat, count: 2 }, reveal: null, hand: [] });
    expect(after.players[seat]).toMatchObject({ active: true, count: 0 });
  }
  s = restored(s);
  const forced = game.project(s, 1);
  expect(forced).toMatchObject({
    actor: 1,
    last: { seat: 2, count: 2 },
    legal: ["challenge"],
    reveal: null,
  });
  const invalid = command(s, { type: "play", cardIds: forced.hand.map((c) => c.id) });
  expect(game.reduce(s, invalid, { now: 10, random: noDraw })).toBeNull();
  const ask = command(s, challenge);
  s = restored(move(s, challenge));
  expect(game.reduce(s, ask, { now: 10, random: noDraw })).toBeNull();
  expect(game.project(s, 2)).toMatchObject({
    phase: "cut",
    actor: 2,
    hand: [],
    legal: ["cut"],
    reveal: { seat: 2, challenger: 1, penalized: 2, eliminated: null, cards: ["star", "star"] },
  });
  const cut = command(s, { type: "cut", fuse: 1 });
  s = restored(move(s, cut.action));
  expect(game.project(s, 2)).toEqual(game.project(s, null));
  expect(game.project(s, 2).players[2]).toMatchObject({ active: false, count: 0 });
  expect(game.reduce(s, cut, { now: 10, random: noDraw })).toBeNull();
  for (const [actor, count, next, punished] of [
    [1, 1, 0, 0],
    [3, 2, 1, 3],
  ] as const) {
    expect(s.actor).toBe(actor);
    s = play(s, count);
    expect(s.actor).toBe(next);
    s = move(s, challenge);
    expect(s.actor).toBe(punished);
    s = restored(move(s, cut.action));
  }
  expect(game.timer(s)).toBeNull();
  expect(game.finish(s)).toEqual({ reason: "last", winner: 1 });
  expect(
    game
      .project(s, null)
      .players.filter((p) => p.active)
      .map((p) => p.seat),
  ).toEqual([1]);
});

test("旁席接连断线仍可按原窗出牌，快照按持久版本逐笔重放", () => {
  const s = start();
  const play = command(s, {
    type: "play",
    cardIds: game
      .project(s, 0)
      .hand.slice(0, 1)
      .map((c) => c.id),
  });
  const d = disconnectFogSeat(s, 3, 1000);
  if (!d) throw new Error("未记录丁掉线");
  const c = disconnectFogSeat(d.state, 2, 1001);
  if (!c) throw new Error("未记录丙掉线");
  const back = restored(c.state);
  expect(back.actionVersion).toBe(1);
  expect(timer(back).deadline).toBe(30010);
  expect(game.snapshot(back)).toMatchObject({ stateVersion: 3, eventSeq: 3 });
  const ctx = { now: 30009, random: noDraw };
  const accepted = game.reduce(back, play, ctx);
  if (!accepted) throw new Error("旁席掉线误拒甲的原窗出牌");
  expect(accepted.events).toEqual([
    { type: "play", version: 4, now: 30009, round: 1, phase: "play", actor: 3 },
  ]);
  const next = restored(accepted.state);
  expect(next.actionVersion).toBe(2);
  expect(timer(next).deadline).toBe(120009);
  expect(game.reduce(back, { ...play, expectedVersion: 3 }, ctx)).toBeNull();
  expect(game.reduce(back, play, { ...ctx, now: 30010 })).toBeNull();
  expect(game.reduce(next, play, ctx)).toBeNull();
  const saved = game.snapshot(next);
  const op = saved.data.steps.at(-1);
  if (!op || !("command" in op)) throw new Error("缺少出牌记录");
  expect(op.command.expectedVersion).toBe(3);
  op.command.expectedVersion = 1;
  expect(() => game.restore(saved)).toThrow("非法");
});

test("旁席首次断线不重启动作钟，轮到本人只加一次，弃权保留上手", () => {
  const s = start();
  const original = timer(s);
  const off = disconnectFogSeat(s, 3, 1000);
  if (!off) throw new Error("未记录掉线");
  expect(off.events.map((e) => e.type)).toEqual(["disconnect"]);
  expect(timer(off.state).deadline).toBe(30010);
  const down = restored(play(restored(off.state), 1));
  expect(down.actor).toBe(3);
  const due = timer(down);
  expect(due.deadline).toBe(91000);
  expect(disconnectFogSeat(down, 3, 1001)).toBeNull();
  const ctx = { now: 91000, random: noDraw };
  expect(game.timeout(down, original, ctx)).toBeNull();
  expect(game.timeout(down, due, { ...ctx, now: 90999 })).toBeNull();
  expect(game.reduce(down, command(down, challenge), ctx)).toBeNull();
  const step = game.timeout(down, due, ctx);
  if (!step) throw new Error("未执行到期弃权");
  expect(step.events.map((e) => e.type)).toEqual(["timeout"]);
  const next = restored(step.state);
  expect(game.project(next, 3)).toEqual(game.project(next, null));
  expect(game.project(next, 2)).toMatchObject({
    phase: "play",
    actor: 2,
    last: { seat: 0, count: 1 },
    reveal: null,
    legal: ["play", "challenge"],
  });
  expect(timer(next).deadline).toBe(121000);
});

test("待剪线掉线，宽限跨恢复，截止未剪弃权不代剪，重发轮到逆时针下家", () => {
  const pending = move(play(start([], 100), 1), challenge);
  const old = timer(pending);
  expect(old.deadline).toBe(15100);
  const off = disconnectFogSeat(pending, 3, 15099);
  if (!off) throw new Error("宽限未生效");
  const back = restored(off.state);
  const due = timer(back);
  expect(due.deadline).toBe(75100);
  expect(disconnectFogSeat(back, 3, 15100)).toBeNull();
  expect(game.timeout(back, old, { now: 75099, random: noDraw })).toBeNull();
  expect(game.timeout(back, due, { now: 75099, random: noDraw })).toBeNull();
  const cut = command(back, { type: "cut", fuse: 1 });
  const ctx = { now: 75100, random: noDraw };
  expect(game.reduce(back, cut, ctx)).toBeNull();
  const step = game.timeout(back, due, { now: 75100, random: zero });
  if (!step) throw new Error("未执行剪线弃权");
  const next = restored(step.state);
  expect(game.timeout(next, due, ctx)).toBeNull();
  expect(game.reduce(next, cut, ctx)).toBeNull();
  const pub = game.project(next, null);
  expect(pub).toMatchObject({
    round: 2,
    actor: 2,
    reveal: { penalized: 3, eliminated: true },
    legal: [],
    hand: [],
  });
  expect(pub.players[3]).toEqual({ seat: 3, active: false, count: 0, remainingFuses: 3 });
  expect(timer(next).deadline).toBe(105100);
  const saved = game.snapshot(next);
  const last = saved.data.steps.at(-1);
  if (!last || !("kind" in last) || last.kind !== "timeout") throw new Error("未记录弃权");
  last.now--;
  expect(() => game.restore(saved)).toThrow();
});

test("同刻动作优先、退出按序，上一手不作废，截止拒绝和异局计时不消耗随机", () => {
  const s = start();
  const card = game.project(s, 0).hand.at(0);
  const due = game.timer(s);
  if (!card || !due) throw new Error("缺少初始条件");
  const request = {
    seat: 0 as const,
    actionId: "act",
    expectedVersion: 1,
    gameId: s.gameId,
    action: { type: "play" as const, cardIds: [card.id] },
  };
  const ctx = {
    now: 30010,
    random: () => {
      throw new Error("额外抽值");
    },
  };
  expect(game.reduce(s, request, ctx)).toBeNull();
  expect(game.timeout(s, { ...due, windowId: "another" }, ctx)).toBeNull();
  const step = game.reduce(s, request, { ...ctx, now: 30009, leaving: [0, 3] });
  if (!step) throw new Error("合法出牌未受理");
  expect(game.project(step.state, 2)).toMatchObject({
    actor: 2,
    last: { seat: 0, count: 1 },
    reveal: null,
    legal: ["play", "challenge"],
  });
  const result = game.reduce(
    step.state,
    { ...request, expectedVersion: 2, actionId: "ask", seat: 2, action: { type: "challenge" } },
    ctx,
  );
  expect(result?.state.reveal).toMatchObject({ seat: 0, penalized: 2, cards: ["sun"] });
  expect(game.restore(json(game.snapshot(step.state)))).toEqual(step.state);
  const forfeits = game.timeout(s, due, { ...ctx, leaving: [3, 2] });
  if (!forfeits) throw new Error("同刻退出未处理");
  expect(game.finish(forfeits.state)).toEqual({ reason: "last", winner: 1 });
  expect(game.timer(forfeits.state)).toBeNull();
  expect(game.restore(json(game.snapshot(forfeits.state)))).toEqual(forfeits.state);
});

test("两席待剪时另一方离开，保留已翻的上一手，胜者无需剪线", () => {
  const pending = move(play(lastPair(), 1), challenge);
  const { reveal } = game.project(pending, 3);
  expect(reveal).toMatchObject({ cards: ["sun"], penalized: 3, eliminated: null });
  const step = game.leave(pending, [0], { now: 12, random: noDraw });
  if (!step) throw new Error("未受理甲退出");
  const end = restored(step.state);
  expect(game.finish(end)).toEqual({ reason: "last", winner: 3 });
  const view = game.project(end, 3);
  expect(view.reveal).toEqual({ ...reveal, eliminated: false });
  expect(view.players[3]).toMatchObject({ active: true, remainingFuses: 3 });
  expect(view.legal).toEqual([]);
  expect(game.timer(end)).toBeNull();
});

test("动作号按局和席隔离，手牌编号相同的下一局仍拒绝旧指令与旧计时", () => {
  const s = start();
  const opening = command(s, {
    type: "play",
    cardIds: game
      .project(s, 0)
      .hand.slice(0, 1)
      .map((c) => c.id),
  });
  const down = restored(move(s, opening.action));
  const ask = { ...command(down, challenge), actionId: opening.actionId };
  const ctx = { now: 10, random: noDraw };
  const pending = game.reduce(down, ask, ctx);
  if (!pending) throw new Error("不同席位的同号动作被误拒");
  const back = restored(pending.state);
  const repeated = { ...command(back, { type: "cut", fuse: 1 }), actionId: ask.actionId };
  expect(game.reduce(back, repeated, ctx)).toBeNull();
  const next = game.init({ ...input, gameId: "fog-new" }, { now: 10, random: zero }).state;
  expect(game.project(next, 0)).toEqual(game.project(s, 0));
  expect(game.reduce(next, opening, ctx)).toBeNull();
  expect(game.timeout(next, timer(s), { ...ctx, now: 30010 })).toBeNull();
  expect(game.reduce(next, { ...opening, gameId: next.gameId }, ctx)?.state.actor).toBe(3);
});

test("重发抽值异常不消耗剪线号或动作号，恢复后原命令仍可提交一次", () => {
  const pending = move(play(start(), 1), challenge);
  const cut = command(pending, { type: "cut", fuse: 2 });
  const saved = json(game.snapshot(pending));
  let draws = 0;
  expect(() =>
    game.reduce(pending, cut, { now: 11, random: (n) => (++draws === 4 ? n : 0) }),
  ).toThrow("越界");
  expect(game.snapshot(pending)).toEqual(saved);
  const next = game.reduce(game.restore(saved), cut, { now: 11, random: zero });
  if (!next) throw new Error("恢复后未受理剪线");
  const back = restored(next.state);
  expect(game.project(back, 3)).toMatchObject({ round: 2, actor: 3, fuses: [1, 3] });
  expect(game.reduce(back, cut, { now: 11, random: noDraw })).toBeNull();
});

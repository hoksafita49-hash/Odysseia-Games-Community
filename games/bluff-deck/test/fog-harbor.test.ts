import type { GameContext, Seat } from "@odysseia/game-sdk";
import { seats } from "@odysseia/game-sdk";
import { expect, test } from "vitest";
import {
  FOG_VERSION_2,
  type FogAction,
  type FogInput,
  type FogState,
  fogHarborEngine as game,
} from "../src/fog-harbor.js";
import { bluffEngine } from "../src/index.js";

const input: FogInput = { ruleVersion: FOG_VERSION_2, gameId: "fog-test" };
const challenge = { type: "challenge" } as const;
const cut = (fuse: 1 | 2 | 3) => ({ type: "cut", fuse }) as const;

// S、M、T、W 分别是太阳、月亮、星星、魔术师。逐次检查无放回抽样的上界。
type Draw = [bound: number, value: number];
function deal(prefix = "", target = 0): Draw[] {
  const draws: Draw[] = [[3, target]];
  const pool = Array.from("SSSSSSMMMMMMTTTTTTWW");
  for (let i = 0; i < 19; i++) {
    const at = prefix[i] === undefined ? 0 : pool.indexOf(prefix.charAt(i));
    if (at < 0) throw new Error("夹具牌量超限");
    draws.push([pool.length, at]);
    pool.splice(at, 1);
  }
  return draws;
}

function withClock<T>(now: number, draws: Draw[], run: (ctx: GameContext) => T) {
  let cursor = 0;
  const result = run({
    now,
    random(n) {
      const item = draws[cursor++];
      if (!item || item[0] !== n) throw new Error("多抽或抽取上界有误");
      return item[1];
    },
  });
  expect(cursor).toBe(draws.length);
  return result;
}

function start(prefix = "SWMTT", triggers = [0, 1, 2, 1]) {
  const fuses = triggers.map<Draw>((value) => [3, value]);
  return withClock(0, [[4, 0], ...fuses, ...deal(prefix)], (ctx) => game.init(input, ctx).state);
}

function play(s: FogState, count: number): FogAction {
  const hand = game.project(s, s.actor).hand;
  return { type: "play", cardIds: hand.slice(0, count).map((c) => c.id) };
}

function command(s: FogState, action: FogAction, seat = s.actor) {
  if (seat === null) throw new Error("当前无行动席");
  return {
    gameId: s.gameId,
    expectedVersion: s.actionVersion,
    actionId: `f${s.version}`,
    seat,
    action,
  };
}

function act(s: FogState, action: FogAction, draws: Draw[] = []) {
  const before = structuredClone(s);
  const step = withClock(s.now + 1, draws, (ctx) => game.reduce(s, command(s, action), ctx));
  if (!step) throw new Error("合法指令被拒绝");
  expect(s).toEqual(before);
  expect(step.state.version).toBe(s.version + 1);
  expect(step.events).toEqual([
    expect.objectContaining({ type: action.type, version: s.version + 1, now: s.now + 1 }),
  ]);
  return step.state;
}

function restored(s: FogState) {
  const saved = game.snapshot(s);
  expect(saved).toMatchObject({
    ruleVersion: FOG_VERSION_2,
    stateVersion: s.version,
    eventSeq: s.version,
  });
  const copy = game.restore(JSON.parse(JSON.stringify(saved)));
  expect(copy).toEqual(s);
  return copy;
}

test("四席五张，主题不扣实体，公开视图只有牌数与引线数", () => {
  const s = start();
  const hands = seats.map((seat) => game.project(s, seat).hand);
  expect(hands.map((h) => h.length)).toEqual([5, 5, 5, 5]);
  expect(new Set(hands.flat().map((c) => c.id)).size).toBe(20);
  expect(
    hands
      .flat()
      .map((c) => c.rank)
      .sort(),
  ).toEqual([
    ...Array(6).fill("moon"),
    ...Array(6).fill("star"),
    ...Array(6).fill("sun"),
    "wild",
    "wild",
  ]);
  expect(game.project(s, null)).toEqual({
    round: 1,
    phase: "play",
    actor: 0,
    target: "sun",
    players: seats.map((seat) => ({ seat, active: true, count: 5, remainingFuses: 3 })),
    hand: [],
    legal: [],
    fuses: [],
    last: null,
    reveal: null,
  });
  expect(game.project(s, 0).legal).toEqual(["play"]);
  expect(game.finish(s)).toBeNull();
  restored(s);
});

test("主题与魔术师都匹配，质疑者受罚，安全剪线后换主题且不重抽触发线", () => {
  const s = start();
  const down = restored(act(s, play(s, 2)));
  expect(game.project(down, 3)).toMatchObject({
    legal: ["play", "challenge"],
    last: { seat: 0, count: 2 },
    reveal: null,
  });
  const pending = restored(act(down, challenge));
  const reveal = {
    round: 1,
    target: "sun",
    seat: 0,
    cards: ["sun", "wild"],
    challenger: 3,
    penalized: 3,
    eliminated: null,
  };
  expect(game.project(pending, null)).toMatchObject({ actor: 3, phase: "cut", reveal, last: null });
  expect(game.project(pending, 3)).toMatchObject({ legal: ["cut"], fuses: [1, 2, 3] });
  const next = restored(act(pending, cut(1), deal("MMMMM", 1)));
  expect(game.project(next, null)).toMatchObject({
    phase: "play",
    actor: 3,
    round: 2,
    target: "moon",
    reveal: { ...reveal, eliminated: false },
  });
  expect(game.project(next, null).players[3]).toEqual({
    seat: 3,
    active: true,
    count: 5,
    remainingFuses: 2,
  });
  const nextDown = act(next, play(next, 2));
  expect(game.project(nextDown, null).reveal).toBeNull();
  const d = act(nextDown, challenge);
  expect(game.project(d, 3)).toMatchObject({ legal: ["cut"], fuses: [2, 3] });
  const out = restored(act(d, cut(2), deal("", 2)));
  expect(game.project(out, 3)).toEqual(game.project(out, null));
  expect(game.project(out, null)).toMatchObject({
    actor: 2,
    target: "star",
    reveal: { eliminated: true, penalized: 3 },
  });
});

test("三张含一张异色，出牌者受罚，裁决前不淘汰、不重发", () => {
  const s = start();
  const down = act(s, play(s, 3));
  const pending = act(down, challenge);
  expect(game.project(pending, 0)).toMatchObject({
    phase: "cut",
    actor: 0,
    round: 1,
    fuses: [1, 2, 3],
    reveal: {
      seat: 0,
      cards: ["sun", "wild", "moon"],
      penalized: 0,
      challenger: 3,
      eliminated: null,
    },
  });
  expect(game.project(pending, 0).hand).toHaveLength(2);
  const next = act(pending, cut(1), deal());
  expect(game.project(next, 0).players[0]).toMatchObject({ active: false, count: 0 });
  expect(game.project(next, 0)).toEqual(game.project(next, null));
  expect(game.project(next, 0).players.map((p) => p.count)).toEqual([0, 5, 5, 5]);
});

function refuse(s: FogState, cmd: ReturnType<typeof command>, now = s.now) {
  const before = structuredClone(s);
  expect(withClock(now, [], (ctx) => game.reduce(s, cmd, ctx))).toBeNull();
  expect(s).toEqual(before);
}

function sameFor(left: FogState, right: FogState, viewers: readonly (Seat | null)[]) {
  for (const seat of viewers) {
    expect(game.project(left, seat)).toEqual(game.project(right, seat));
  }
}

test("对手首张真假不同，跟牌后只揭末次出牌，旧暗牌不因裁决或恢复外泄", () => {
  const a = start("SMWTT");
  const b = start("MSWTT");
  const viewers = [null, 1, 2, 3] as const;
  expect(game.project(a, 0).hand).not.toEqual(game.project(b, 0).hand);
  sameFor(a, b, viewers);
  const x = act(a, play(a, 1));
  const y = act(b, play(b, 1));
  sameFor(restored(x), restored(y), viewers);
  expect(game.project(act(x, challenge), null).reveal?.penalized).toBe(3);
  expect(game.project(act(y, challenge), null).reveal?.penalized).toBe(0);
  const followX = act(x, play(x, 1));
  const followY = act(y, play(y, 1));
  sameFor(followX, followY, viewers);
  const cutX = act(followX, challenge);
  const cutY = act(followY, challenge);
  sameFor(restored(cutX), restored(cutY), viewers);
  expect(game.project(cutX, null).reveal).toEqual({
    seat: 3,
    cards: ["star"],
    penalized: 3,
    challenger: 2,
    round: 1,
    target: "sun",
    eliminated: null,
  });
  for (const seat of [null, 0, 1, 2] as const) {
    expect(game.project(cutX, seat)).toMatchObject({
      legal: [],
      fuses: seat === null ? [] : [1, 2, 3],
    });
  }
  const outX = act(cutX, cut(2), deal());
  const outY = act(cutY, cut(2), deal());
  sameFor(restored(outX), restored(outY), [...seats, null]);
  expect(game.project(outX, 3)).toEqual(game.project(outX, null));
  const after = act(outX, play(outX, 1));
  expect(after.actor).toBe(1);
});

test("仅触发线不同，连受罚者也只能看见可选引线，命中后才分歧", () => {
  const withTrigger = (trigger: number) => start("M", [trigger, 0, 0, 0]);
  const views = [...seats, null];
  const initial = [withTrigger(1), withTrigger(2)] as const;
  sameFor(initial[0], initial[1], views);
  function pending(s: FogState) {
    return act(act(s, play(s, 1)), challenge);
  }
  const x = pending(initial[0]);
  const y = pending(initial[1]);
  sameFor(x, y, views);
  const nextX = act(x, cut(1), deal("M"));
  const nextY = act(y, cut(1), deal("M"));
  sameFor(nextX, nextY, views);
  const x2 = restored(pending(nextX));
  const y2 = restored(pending(nextY));
  sameFor(x2, y2, views);
  refuse(x2, command(x2, cut(1)));
  const privateView = game.project(x2, 0);
  privateView.fuses.pop();
  privateView.hand.pop();
  privateView.reveal?.cards.pop();
  expect(game.project(x2, 0)).toMatchObject({ fuses: [2, 3], reveal: { cards: ["moon"] } });
  expect(game.project(x2, 0).hand).toHaveLength(4);
  expect(game.project(act(x2, cut(2), deal()), null).reveal?.eliminated).toBe(true);
  expect(game.project(act(y2, cut(2), deal()), null).reveal?.eliminated).toBe(false);
});

test("拒绝抢先质疑、越席、超量、重复实体、伪造牌、重复号、旧版与跨轮旧牌，零抽取", () => {
  const s = start();
  const ids = game.project(s, 0).hand.map((c) => c.id);
  const other = game.project(s, 3).hand.map((c) => c.id);
  for (const cardIds of [
    [],
    ids.slice(0, 4),
    ids.slice(0, 1).concat(ids.slice(0, 1)),
    ["fake"],
    other.slice(0, 1),
  ]) {
    refuse(s, command(s, { type: "play", cardIds }));
  }
  refuse(s, command(s, challenge));
  refuse(s, command(s, cut(1)));
  const first = command(s, play(s, 1));
  refuse(s, { ...first, gameId: "other" });
  refuse(s, { ...first, seat: 1 });
  refuse(s, { ...first, actionId: " " });
  refuse(s, {
    ...first,
    action: { type: "play", cardIds: ids.slice(0, 1), target: "sun" } as FogAction,
  });
  const down = act(s, first.action);
  refuse(down, first);
  const ask = command(down, challenge);
  refuse(down, { ...ask, seat: 2 });
  refuse(down, { ...ask, expectedVersion: 1 });
  refuse(down, ask, 0);
  const pending = act(down, challenge);
  refuse(pending, command(pending, challenge));
  refuse(pending, command(pending, play(pending, 1)));
  refuse(pending, command(pending, cut(2), 0));
  const invalidCut: unknown = { type: "cut", fuse: 4 };
  refuse(pending, command(pending, invalidCut as FogAction));
  refuse(pending, { ...command(pending, cut(2)), actionId: ask.actionId });
  const next = act(pending, cut(1), deal());
  refuse(next, command(next, { type: "play", cardIds: other.slice(0, 1) }));
  refuse(next, command(next, challenge));
});

test("最多十一轮剪线，三席逐个出局，终局不再发牌，只有一个胜者", () => {
  // 甲安全两次，第三轮出真牌使丁受罚，之后丁、丙、乙各剪三次。
  let s = start("M", [2, 2, 2, 2]);
  const rounds = [
    [0, 1],
    [0, 2],
    [3, 1],
    [3, 2],
    [3, 3],
    [2, 1],
    [2, 2],
    [2, 3],
    [1, 1],
    [1, 2],
    [1, 3],
  ] as const;
  const out: Seat[] = [];
  for (const [i, [penalized, fuse]] of rounds.entries()) {
    expect(s.actor).toBe(i === 2 ? 0 : penalized);
    expect(s.round).toBe(i + 1);
    expect(game.finish(s)).toBeNull();
    const pending = act(act(s, play(s, 2)), challenge);
    expect(pending.actor).toBe(penalized);
    expect(game.project(pending, pending.actor).fuses).toEqual([1, 2, 3].slice(fuse - 1));
    const op = command(pending, cut(fuse));
    if (fuse === 3) out.push(penalized);
    s = restored(act(pending, op.action, out.length === 3 ? [] : deal(i === 0 ? "M" : "")));
    refuse(s, op);
    for (const seat of out) expect(game.project(s, seat)).toEqual(game.project(s, null));
  }
  expect(game.finish(s)).toEqual({ reason: "last", winner: 0 });
  expect(game.project(s, null)).toMatchObject({
    round: 11,
    phase: "finished",
    actor: null,
    last: null,
    reveal: { penalized: 1, eliminated: true },
  });
  expect(game.project(s, 0).legal).toEqual([]);
  expect(game.timer(s)).toBeNull();
  refuse(s, command(s, challenge, 0));
});

test("淘汰与空手同时存在时，末手真假只在唯一持牌人主动质疑后可见", () => {
  // 第一轮丁出真牌、丙质疑出局。第二轮乙、甲依次清手，只替换甲末张与未发的牌。
  function toLast(hand: string) {
    let s = start("SSSSSMMMMMMTTTTS");
    for (const n of [1, 1]) s = act(s, play(s, n));
    s = act(act(s, challenge), cut(3), deal(`${hand}MMTTTMTTSS`));
    expect(game.project(s, 2).players[2]?.active).toBe(false);
    for (const n of [3, 3, 3, 2]) s = act(s, play(s, n));
    s = restored(s);
    expect(game.project(s, 0)).toMatchObject({
      actor: 0,
      last: { seat: 1, count: 2 },
      legal: ["play", "challenge"],
      reveal: null,
    });
    const last = restored(act(s, play(s, 2)));
    expect(game.project(last, null).players.map((p) => [p.active, p.count])).toEqual([
      [true, 0],
      [true, 0],
      [false, 0],
      [true, 2],
    ]);
    expect(game.project(last, 3)).toMatchObject({
      phase: "play",
      actor: 3,
      last: { seat: 0, count: 2 },
      reveal: null,
      legal: ["challenge"],
    });
    for (const seat of [0, 1, 2] as const) refuse(last, command(last, challenge, seat));
    refuse(last, command(last, play(last, 1)));
    expect(game.timer(last)?.deadline).toBe(last.now + 30000);
    expect(game.finish(last)).toBeNull();
    return last;
  }

  const real = toLast("SSSWW");
  const mixed = toLast("SSSWM");
  sameFor(real, mixed, [...seats, null]);
  const caught = restored(act(mixed, challenge));
  expect(game.project(caught, 0)).toMatchObject({
    hand: [],
    legal: ["cut"],
    reveal: { seat: 0, cards: ["wild", "moon"], penalized: 0, challenger: 3 },
  });
  expect(game.project(act(real, challenge), null).reveal).toMatchObject({
    seat: 0,
    cards: ["wild", "wild"],
    penalized: 3,
    challenger: 3,
  });
  const next = act(caught, cut(2), deal("", 2));
  expect(game.project(next, null).players.map((p) => p.count)).toEqual([5, 5, 0, 5]);
  expect(game.project(next, 0).players[0]?.remainingFuses).toBe(2);
});

test("旧 Y 快照双向隔离，坏开局和损坏的回放记录拒绝恢复", () => {
  const ctx = { now: 0, random: () => 0 };
  const old = bluffEngine.init(
    { gameId: "legacy", ruleVersion: "Y-0.3", turnMs: 20000 },
    ctx,
  ).state;
  const prior = bluffEngine.snapshot(old);
  const s = start();
  const saved = game.snapshot(act(s, play(s, 1)));
  expect(() => game.restore(prior as unknown as typeof saved)).toThrow();
  expect(() => bluffEngine.restore(saved as unknown as typeof prior)).toThrow();
  expect(bluffEngine.restore(prior)).toEqual(old);
  for (const patch of [
    { gameId: " " },
    { ruleVersion: "fog-harbor-draft-1", first: 0, redeal: "rotate" },
    { redeal: undefined },
    { ruleVersion: "Y-0.3" },
    { turnMs: 20000 },
  ]) {
    expect(() => game.init({ ...input, ...patch } as FogInput, ctx)).toThrow("开局");
  }
  expect(() => game.init(input, { now: 0, random: (n) => n })).toThrow("越界");
  expect(() => game.restore({ ...saved, eventSeq: 1 })).toThrow();
  for (const draws of [
    saved.data.draws.slice(1),
    [...saved.data.draws, 0],
    [-1, ...saved.data.draws.slice(1)],
  ]) {
    expect(() => game.restore({ ...saved, data: { ...saved.data, draws } })).toThrow();
  }
  const op = saved.data.steps[0];
  if (!op || !("command" in op)) throw new Error("缺少出牌记录");
  op.draws.push(0);
  expect(() => game.restore(saved)).toThrow();
  op.draws.pop();
  op.command.seat = 2;
  expect(() => game.restore(saved)).toThrow("非法");
  expect(s.players[0].hand).toHaveLength(5);
});

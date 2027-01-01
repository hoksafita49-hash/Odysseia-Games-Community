import { expect, it } from "vitest";
import { type Action, doudizhuEngine as game, rank, type Seat, seats } from "../src/index.js";
import {
  act,
  command,
  ctx,
  doubleWindow,
  fixture,
  input,
  leave,
  need,
  pass,
  play,
  tick,
} from "./fixtures.js";

it("无人叫轮换首席，完整洗回，第三副强制且不记抢，旧窗不重复发牌", () => {
  let s = fixture("", "", "", 2);
  for (const first of [2, 0, 1]) {
    expect(s.board.first).toBe(first);
    expect(s.board.hands.map((h) => h.length)).toEqual([17, 17, 17]);
    expect(new Set([...s.board.hands.flat(), ...s.board.bottom]).size).toBe(54);
    expect(game.project(s, null).bottom).toBeNull();
    for (let i = 0; i < 3; i++) {
      const timer = need(game.timer(s));
      const last = command(s, need(s.board.actor), { type: "call", yes: false });
      s = i === 2 ? need(game.reduce(s, last, ctx(timer.deadline - 1))).state : tick(s);
      expect(game.timeout(s, timer, ctx(timer.deadline))).toBeNull();
      expect(game.reduce(s, last, ctx(timer.deadline))).toBeNull();
    }
  }
  expect(s.board.deal).toBe(3);
  expect(s.board.landlord).toBe(1);
  expect(s.board.phase).toBe("double");
  expect(s.board.hands.map((h) => h.length)).toEqual([17, 20, 17]);
  expect(s.board.history.at(-1)).toMatchObject({ type: "landlord", forced: true });
  expect(game.project(s, null).multipliers.map((x) => x.raw)).toEqual([1, 1]);
  expect(game.restore(game.snapshot(s))).toEqual(s);
  expect(tick(s).board.actor).toBe(1);
});

it.each([
  { answers: [false, true, true, false], actors: [0, 1, 2, 1], landlord: 2 },
  { answers: [true, true, true, true], actors: [0, 1, 2, 0], landlord: 0 },
  { answers: [true, true, true, false], actors: [0, 1, 2, 0], landlord: 2 },
  { answers: [false, false, true], actors: [0, 1, 2], landlord: 2 },
  { answers: [false, true, false], actors: [0, 1, 2], landlord: 1 },
  { answers: [true, false, true, true], actors: [0, 1, 2, 0], landlord: 0 },
])("叫抢顺序 $answers，回抢最多一次", ({ answers, actors, landlord }) => {
  let s = fixture();
  for (const [i, yes] of answers.entries()) {
    const seat = need(s.board.actor);
    expect(seat).toBe(actors[i]);
    s = act(s, seat, { type: s.board.phase === "call" ? "call" : "rob", yes });
  }
  expect(s.board.phase).toBe("double");
  expect(s.board.landlord).toBe(landlord);
  expect(game.project(s, null).bottom).toEqual(s.board.bottom);
  expect(s.board.hands[need(s.board.landlord)]).toHaveLength(20);
});

it("加倍锁定不推进公开版本、截止或他人视图，反序提交同结果", () => {
  const s = doubleWindow(fixture());
  const original = game.project(s, null);
  const a = act(s, 0, { type: "double", yes: true }, 100);
  expect(game.project(a, 1)).toEqual(game.project(s, 1));
  expect(game.project(a, 0).self?.choice).toBe(true);
  expect(game.snapshot(a).stateVersion).toBe(game.snapshot(s).stateVersion + 1);
  expect(game.reduce(a, command(a, 0, { type: "double", yes: false }), ctx(101))).toBeNull();
  const full = act(
    act(a, 1, { type: "double", yes: false }, 200),
    2,
    { type: "double", yes: true },
    300,
  );
  const reverse = act(
    act(act(s, 2, { type: "double", yes: true }, 100), 1, { type: "double", yes: false }, 200),
    0,
    { type: "double", yes: true },
    300,
  );
  expect(game.project(full, null)).toEqual(original);
  expect(game.timer(full)).toEqual(game.timer(s));
  expect(game.timeout(full, need(game.timer(s)), ctx(7999))).toBeNull();
  expect(game.reduce(s, command(s, 1, { type: "double", yes: true }), ctx(8000))).toBeNull();
  const after = tick(full);
  expect(game.project(after, null)).toEqual(game.project(tick(reverse), null));
  expect(game.project(after, null).multipliers.map((e) => e.raw)).toEqual([2, 4]);
  expect(after.board.deadline).toBe(28000);
  expect(game.project(after, null).history.at(-1)).toMatchObject({
    type: "reveal",
    choices: [true, false, true],
  });
});

it("非法命令、错席、过期、同号异内容、出牌含他人实体均拒绝，不抽随机或修改输入", () => {
  const s = tick(doubleWindow(fixture()));
  const before = structuredClone(s);
  const card = need(s.board.hands[0][0]);
  const invalid: Action[] = [
    { type: "pass" },
    { type: "play", cards: [] },
    { type: "play", cards: [card, card] },
    { type: "play", cards: [need(s.board.hands[1][0])] },
    { type: "double", yes: true },
    { type: "rob", yes: true },
    { type: "play", cards: [-1] },
    { type: "play", cards: [54] },
    { type: "play", cards: [0.25] },
  ];
  const good = command(s, 0, { type: "play", cards: [card] });
  const context = {
    now: 8100,
    random: (): number => {
      throw new Error("拒绝操作不能抽牌");
    },
  };
  for (const cmd of [
    ...invalid.map((action) => command(s, 0, action)),
    { ...good, seat: 1 as const },
    { ...good, seat: 3 as Seat },
    { ...good, gameId: "别局" },
    { ...good, actionId: " " },
    { ...good, expectedVersion: good.expectedVersion - 1 },
    { ...good, actionId: "动作0" },
  ]) {
    expect(game.reduce(s, cmd, context)).toBeNull();
  }
  expect(game.reduce(s, good, ctx(7999))).toBeNull();
  expect(game.reduce(s, good, ctx(28000))).toBeNull();
  const played = need(game.reduce(s, good, context)).state;
  expect(game.reduce(played, good, context)).toBeNull();
  expect(game.leave(s, [], context)).toBeNull();
  expect(game.leave(s, [1, 1], context)).toBeNull();
  expect(game.timeout(s, { ...need(game.timer(s)), windowId: "其他局" }, ctx(28000))).toBeNull();
  expect(s).toEqual(before);
});

it("不能空出实体或提交稀疏离席名单", () => {
  const s = tick(doubleWindow(fixture()));
  const play = command(s, 0, { type: "play", cards: new Array<number>(1) });
  expect(game.reduce(s, play, ctx(8100))).toBeNull();
  expect(game.leave(s, new Array<Seat>(1), ctx(8100))).toBeNull();
});

it("两过后清台，曾过牌者在上家压过后仍可跟，跟牌必须严格更大", () => {
  let s = tick(doubleWindow(fixture("36", "548", "43")));
  s = play(s, "3");
  s = pass(s);
  const equal = need(s.board.hands[2][1]);
  expect(game.reduce(s, command(s, 2, { type: "play", cards: [equal] }), ctx(8000))).toBeNull();
  s = play(s, "4");
  s = pass(s);
  s = play(s, "5");
  s = pass(pass(s));
  expect(s.board.actor).toBe(1);
  expect(s.board.table).toBeNull();
  expect(game.reduce(s, command(s, 1, { type: "pass" }), ctx(8000))).toBeNull();
});

it("宽松档超时不抢、不加倍，领出同点最先发入实体，跟牌过", () => {
  const s = fixture("4A33", "", "", 0, { ...input, clock: "relaxed" });
  expect(s.board.deadline).toBe(16000);
  const call = act(s, 0, { type: "call", yes: true }, 100);
  const reveal = tick(tick(call));
  expect(reveal.board.deadline).toBe(48100);
  const start = tick(reveal);
  expect(start.board.deadline).toBe(88100);
  const played = tick(start);
  expect(played.board.table?.cards).toEqual([start.board.hands[0][2]]);
  const again = tick(tick(played));
  expect(again.board.table).toBeNull();
  expect(again.board.actor).toBe(0);
});

it("玩家和旁观者仅获得授权投影，交换对手隐藏实体不改变可见结果", () => {
  const a = doubleWindow(fixture());
  const b = structuredClone(a);
  const p = need(b.board.hands[1][0]);
  b.board.hands[1][0] = need(b.board.hands[2][0]);
  b.board.hands[2][0] = p;
  expect(game.project(a, 0)).toEqual(game.project(b, 0));
  expect(game.project(a, null)).toEqual(game.project(b, null));
  expect(game.project(a, 1)).not.toEqual(game.project(b, 1));
  const view = game.project(a, null);
  expect(view.self).toBeNull();
  expect(game.project(a, 7 as Seat)).toEqual(view);
  expect(view).not.toHaveProperty("journal");
  expect(view).not.toHaveProperty("hands");
  expect(view).not.toHaveProperty("choices");
  expect(game.project(leave(a, [1], 3), 1).self).toBeNull();
  const own = need(game.project(a, 0).self);
  own.hand.length = 0;
  view.history.length = 0;
  expect(a.board.hands[0]).toHaveLength(20);
  expect(a.board.history.length).toBeGreaterThan(0);
});

it("平台停机不推进逻辑时钟，恢复保留暗选，旧截止和损坏记录无效", () => {
  const s = act(doubleWindow(fixture()), 1, { type: "double", yes: true }, 6000);
  const saved = game.snapshot(s);
  const restored = game.restore(JSON.parse(JSON.stringify(saved)));
  expect(game.timer(restored)).toEqual(game.timer(s));
  expect(game.project(restored, 1)).toEqual(game.project(s, 1));
  expect(
    game.reduce(restored, command(restored, 1, { type: "double", yes: false }), ctx(7000)),
  ).toBeNull();
  expect(tick(restored)).toEqual(tick(s));
  expect(game.timeout(tick(restored), need(game.timer(s)), ctx(8000))).toBeNull();
  expect(() => game.restore({ ...saved, eventSeq: saved.eventSeq + 1 })).toThrow();
  expect(() => game.restore({ ...saved, stateVersion: 1 })).toThrow();
  saved.data.draws[0] = 3;
  expect(() => game.restore(saved)).toThrow();
  expect(game.snapshot(s).data.draws[0]).toBe(0);
});

it("完整超时局可重现，重开不继承状态，免费局保留理论结果", () => {
  for (const seat of seats) {
    const start = fixture("", "", "", seat, { ...input, mode: "free", gameId: `免费${seat}` });
    let s = start;
    let count = 0;
    while (game.timer(s) && count++ < 170) {
      const before = s;
      s = tick(s);
      if (s.board.table && s.board.phase === "play" && s.board.table.seat === before.board.actor) {
        const hand = before.board.hands[s.board.table.seat];
        expect(s.board.table.pattern.high).toBe(Math.min(...hand.map(rank)));
      }
    }
    const result = need(game.finish(s));
    expect(result.mode).toBe("free");
    expect(result.edges).toHaveLength(2);
    expect(result.netNumerators.map(Number).reduce((a, b) => a + b)).toBe(0);
    expect(game.restore(game.snapshot(s))).toEqual(s);
    expect(game.finish(start)).toBeNull();
    expect(start.board.plays).toEqual([0, 0, 0]);
    expect(start.board.history).toHaveLength(1);
    expect(game.timeout(start, need(game.timer(fixture())), ctx(8000))).toBeNull();
  }
});

it("外部随机源和时钟须满足取值边界", () => {
  for (const i of [-1, 3, 0.1, NaN])
    expect(() => game.init(input, { now: 0, random: () => i })).toThrow();
  for (const i of [-1, 0.1, NaN, Number.MAX_SAFE_INTEGER])
    expect(() => game.init(input, ctx(i))).toThrow();
});

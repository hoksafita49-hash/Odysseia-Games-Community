import assert from "node:assert/strict";
import * as d1 from "@odysseia/doudizhu";
import * as mj from "@odysseia/mahjong";
import { freeSummary, launchPort } from "@odysseia/server/four/runtime";
import { test } from "vitest";

const engines = { d1: d1.doudizhuEngine, m1: mj.standardEngine, m2: mj.sichuanEngine };
const seats = [0, 1, 2, 3];
const clock = (now, leaving = []) => ({ now, leaving, random: () => 0 });

// 通过引擎入口发牌。首席单出 3，次席用 4 接牌后可一次出完剩余的 16 张。
const plane = [1, 2, 3, 5, 6, 7, 8, 9, 10, 12, 13, 14, 16, 17, 20, 21];
function start() {
  const deck = Array.from({ length: 54 }, (_, i) => i);
  const second = [4, ...plane];
  const remaining = deck.filter((id) => !second.includes(id));
  const draws = [0];
  for (let i = 0; i < 53; i++) {
    const id = i < 51 && i % 3 === 1 ? second[Math.floor(i / 3)] : remaining.shift();
    const j = deck.indexOf(id);
    draws.push(j);
    deck.splice(j, 1);
  }
  return engines.d1.init(
    { gameId: "D1", ruleVersion: "D1-R0.3", clock: "standard", mode: "free" },
    { now: 0, random: () => draws.shift() },
  ).state;
}
function move(s, seat, action) {
  const expectedVersion = engines.d1.project(s, seat).version;
  return engines.d1.reduce(
    s,
    { seat, gameId: "D1", expectedVersion, action, actionId: String(s.journal.steps.length) },
    clock(s.journal.steps.at(-1)?.now ?? 0),
  ).state;
}
function bidding(s) {
  s = move(s, 0, { type: "call", yes: true });
  s = move(s, 1, { type: "rob", yes: false });
  return move(s, 2, { type: "rob", yes: false });
}
const leaveD = (s, group, t) => engines.d1.leave(s, group, clock(t)).state;

// 大众麻将 M02 的双响牌面，只约束与响应有关的发牌位置。
function standard(double = false) {
  const wall = mj.createWall(136);
  const faces = new Map();
  if (double)
    [
      [2],
      [3, 4, 9, 10, 11, 12, 13, 14, 23, 24, 25, 26, 26],
      [0, 0, 1, 1, 1, 3, 4, 4, 5, 6, 6, 7, 8],
      [2, 2],
    ].forEach((hand, seat) => {
      hand.forEach((face, i) => {
        faces.set(i === 12 ? 48 + seat : Math.floor(i / 4) * 16 + seat * 4 + (i % 4), face);
      });
    });
  const picks = [0];
  const pool = wall.slice();
  const order = [];
  for (const [index, face] of faces) {
    const pos = pool.findIndex((t) => mj.faceOf(t) === face);
    assert(pos >= 0);
    order[index] = pool.splice(pos, 1)[0];
  }
  for (let i = wall.length - 1; i > 0; i--) {
    const j = wall.indexOf(order[i] ?? pool.pop());
    assert(j >= 0);
    picks.push(j);
    wall[j] = wall.at(-1);
    wall.pop();
  }
  return engines.m1.init(
    { gameId: "M1", ruleVersion: "M1-R0.3", timing: "standard", mode: "free" },
    { now: 0, random: () => picks.shift() },
  ).state;
}
function doubleWin(seatsToWin, leaving = []) {
  let s = standard(true);
  for (const seat of [0, ...seatsToWin]) {
    const view = engines.m1.project(s, seat);
    const action =
      seat === 0
        ? view.mine.actions.find((a) => a.kind === "discard" && mj.faceOf(a.tile) === 2)
        : view.mine.actions.find((a) => a.kind === "respond" && a.choice.kind === "win");
    s = engines.m1.reduce(
      s,
      { gameId: "M1", seat, action, expectedVersion: view.version, actionId: String(s.version) },
      clock(s.now + 1, seat === 1 ? leaving : []),
    ).state;
  }
  return expire(engines.m1, s);
}

function check(game, state, reason, expected) {
  const e = engines[game];
  const port = launchPort({ game, count: expected.length }, game === "d1" ? d1 : mj);
  const result = e.finish(state);
  assert.equal(result.reason, reason);
  const restored = e.restore(JSON.parse(JSON.stringify(e.snapshot(state))));
  for (const r of [result, e.finish(restored)]) {
    const before = structuredClone(r);
    const read = (seat) => freeSummary(game, r, seat);
    assert.deepEqual(
      expected.map((_, seat) => read(seat)),
      expected,
    );
    assert.deepEqual(
      expected.map((_, seat) => port.summary(r, seat)),
      expected,
    );
    assert.equal(port.summary(r, null), "本局结束");
    assert.equal(read(null), "本局结束");
    assert.deepEqual(r, before);
  }
  return result;
}

test("D1 农民先出完，同阵营两席都胜，地主负", () => {
  let s = expire(engines.d1, bidding(start()));
  s = move(s, 0, { type: "play", cards: [0] });
  s = move(s, 1, { type: "play", cards: [4] });
  for (const seat of [2, 0]) s = move(s, seat, { type: "pass" });
  check("d1", move(s, 1, { type: "play", cards: plane }), "empty", [
    "本局落败",
    "本局获胜",
    "本局获胜",
  ]);
});

test("D1 受保护、无胜负、弃权与待裁分开", () => {
  const s = start();
  check("d1", leaveD(s, [0], 1), "leave", ["弃权落败", "本局无胜负", "本局无胜负"]);
  const window = bidding(s);
  check("d1", expire(engines.d1, leaveD(window, [1], 2000)), "leave", [
    "本局获胜",
    "弃权落败",
    "队友保护，本局无胜负",
  ]);
  check("d1", expire(engines.d1, leaveD(window, [0, 1], 2000)), "leave", [
    "弃权落败",
    "弃权落败",
    "本局无胜负",
  ]);
  const review = expire(engines.d1, leaveD(leaveD(window, [1], 2000), [2], 5000));
  assert.equal(engines.d1.finish(review), null);
  assert.equal(freeSummary("d1", engines.d1.finish(review), 0), "本局结束");
});

test("M1 双响，锁胡后离席照胜，未付款席也未胡", () => {
  const done = doubleWin([1, 2], [1]);
  check("m1", done, "win", ["未胡牌，本局落败", "胡牌获胜", "胡牌获胜", "未胡牌，本局落败"]);
});

function expire(e, s, leaving = []) {
  const t = e.timer(s);
  return e.timeout(s, t, { now: t.deadline, random: () => 0, leaving }).state;
}

function exhaust(e, state) {
  for (let i = 0; i < 200 && e.timer(state); i++) state = expire(e, state);
  return state;
}

const input = { gameId: "合成桌", ruleVersion: "M2-R0.3", mode: "free", timing: "standard" };
const e = engines.m2;
test("两种麻将流局及全退，定缺前中止与定缺后荒牌均不伪造作废", () => {
  const one = standard();
  const two = e.init(input, { now: 0, random: (n) => n - 1 }).state;
  const all = (label) => seats.map(() => label);
  check("m1", exhaust(engines.m1, one), "draw", all("本局流局"));
  check("m2", exhaust(e, two), "dry", all("本局流局"));
  const leave = (engine, state) => engine.leave(state, seats, clock(1)).state;
  check("m1", leave(engines.m1, one), "abandoned", all("弃权落败（流局）"));
  check("m2", expire(e, leave(e, two)), "beforeMissing", all("弃权落败（定缺前结束）"));
  check("m2", expire(e, expire(e, two), seats), "abandoned", all("弃权落败（流局）"));
});

// 复现四川麻将样例 S01。由换后牌面逆推合法洗牌，三家胡牌前保留分支检查荒牌。
function firstBatch() {
  const pool = mj.createWall(108);
  const pick = (faces) =>
    [...faces].map((digit) => {
      const i = pool.findIndex((t) => mj.faceOf(t) === parseInt(digit, 28) - 1);
      assert.ok(i >= 0);
      return pool.splice(i, 1)[0];
    });
  const hands = ["3iiii", "12456789bcdee", "3444666aaahhh", "33789bcdefggh"].map(pick);
  const head = pick("jjj1f"),
    tail = pick("k");
  hands[0].push(...pool.splice(0, 9));
  const incoming = hands.map(mj.sichuanRules.defaultSwap);
  const sent = seats.map((i) => incoming[mj.nextSeat(i)]);
  const wall = mj.createWall(108);
  const slots = mj.deal(wall, 0).hands;
  for (const i of seats) {
    const before = hands[i].filter((t) => !incoming[i].includes(t)).concat(sent[i]);
    slots[i].forEach((pos, j) => {
      wall[pos] = before[j];
    });
  }
  wall.splice(53, 55, ...head, ...pool, ...tail);
  mj.validateTiles(wall, 108);
  const raw = mj.createWall(108);
  const tape = [0];
  for (let i = 107; i > 0; i--) {
    const j = raw.indexOf(wall[i]);
    tape.push(j);
    raw[j] = raw[i];
  }
  let s = e.init(input, { now: 0, random: () => tape.shift() }).state;
  for (const i of seats) s = act(s, i, { kind: "swap", tiles: sent[i] });
  s = expire(e, s);
  for (const i of seats) s = act(s, i, { kind: "missing", suit: 2 });
  s = act(expire(e, s), 0, { kind: "concealedKong", tile: hands[0][1] });
  for (let i = 0; i < 8; i++) s = expire(e, s);
  s = act(s, 0, { kind: "discard", tile: hands[0][0] });
  for (const i of [1, 2]) s = act(s, i, { kind: "respond", choice: { kind: "win" } });
  return expire(e, s, [1]);
}

function act(s, seat, action) {
  return e.reduce(
    s,
    {
      gameId: input.gameId,
      seat,
      action,
      actionId: String(s.version),
      expectedVersion: e.project(s, seat).version,
    },
    clock(s.now),
  ).state;
}

test("M2 双响后第三家自摸或余局流局，已胡者跨批保留胜场", () => {
  const s = firstBatch();
  assert.equal(e.finish(s), null);
  const normal = check("m2", act(s, 3, { kind: "self" }), "normal", [
    "未胡牌，本局落败",
    "胡牌获胜",
    "胡牌获胜",
    "胡牌获胜",
  ]);
  assert.deepEqual(normal.N, [50, -50, 0, 0]);
  const won = "已胡牌获胜（其余席流局）";
  check("m2", exhaust(e, s), "dry", ["本局流局", won, won, "本局流局"]);
  check("m2", e.leave(s, [0, 3], clock(s.now)).state, "abandoned", [
    "弃权落败（流局）",
    won,
    won,
    "弃权落败（流局）",
  ]);
});

test("缺字段、错席、未知版本或原因保留原文，额外私有字段不读取", () => {
  const r = engines.d1.finish(leaveD(start(), [0], 1));
  for (const seat of [undefined, null, -1, 3, 0.5, "0"])
    assert.equal(freeSummary("d1", r, seat), "本局结束");
  for (const bad of [
    null,
    {},
    { kind: "void" },
    { ...r, reason: "review" },
    { ...r, mode: "coin" },
    { ...r, ruleVersion: "未知" },
    { ...r, outcomes: [] },
    { ...r, outcomes: r.outcomes.toReversed() },
  ])
    assert.equal(freeSummary("d1", bad, 0), "本局结束");
  assert.equal(freeSummary("m2", r, 0), "本局结束");
  for (const [game, source, field, label] of [
    ["d1", r, "outcomes", "弃权落败"],
    ["m1", engines.m1.finish(doubleWin([1])), "stats", "未胡牌，本局落败"],
    ["m2", e.finish(act(firstBatch(), 3, { kind: "self" })), "players", "未胡牌，本局落败"],
  ]) {
    assert.equal(freeSummary(game, { ...source, [field]: null }, 0), "本局结束");
    assert.equal(freeSummary(game, { ...source, reason: "未知" }, 0), "本局结束");
    assert.equal(freeSummary(game, { ...source, mode: "coins" }, 0), "本局结束");
    const forbid = () => assert.fail("不应访问无关字段");
    for (const key of [
      "history",
      "gameId",
      "hands",
      "review",
      "theory",
      "classes",
      "netNumerators",
      "N",
      "transfers",
    ])
      Object.defineProperty(source, key, { get: forbid });
    Object.defineProperty(source[field], 1, { get: forbid });
    assert.equal(freeSummary(game, source, 0), label);
  }
});

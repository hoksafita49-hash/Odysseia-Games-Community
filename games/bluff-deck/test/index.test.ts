import { isDeepStrictEqual } from "node:util";
import type { Action, GameContext, GameInput, Seat } from "@odysseia/game-sdk";
import { seats } from "@odysseia/game-sdk";
import { expect, test } from "vitest";
import { bluffEngine as game, type State } from "../src/index.js";
import { redealFirst } from "../src/redeal.js";

const input: GameInput = { gameId: "test-game", ruleVersion: "Y-0.3", turnMs: 20000 };
const challenge = { type: "challenge" } as const;

// 用牌面指定逐张无放回抽样的下标，余牌按原顺序补齐。禁止多抽或错用上界。
function randomFor(draws: [number, number][]): GameContext["random"] {
  return (max) => {
    const pair = draws.shift();
    if (!pair || pair[0] !== max) throw new Error("随机调用顺序错误");
    return pair[1];
  };
}

function deal(target: number, hands: string): [number, number][] {
  const pool = Array.from("777777778888888899999999★★");
  const draws: [number, number][] = [[3, target - 7]];
  for (let i = 0; i < 25; i++) {
    const rank = hands[i] ?? pool[0];
    if (!rank) throw new Error("测试牌池为空");
    const at = pool.indexOf(rank);
    if (at < 0) throw new Error("测试发牌超出牌组");
    draws.push([pool.length, at]);
    pool.splice(at, 1);
  }
  return draws;
}

function clock(now = 0, draws: [number, number][] = []): GameContext {
  return { now, random: randomFor(draws) };
}
function start(hands = "8★789", first: Seat = 0, turnMs: GameInput["turnMs"] = 20000) {
  return game.init({ ...input, turnMs }, clock(0, [[4, first], ...deal(8, hands)])).state;
}

function command(s: State, action: Action, seat = s.actor) {
  if (seat === null) throw new Error("已终局");
  return { gameId: s.gameId, expectedVersion: s.version, actionId: `a${s.version}`, seat, action };
}

function select(s: State, ranks: string): Action {
  const hand = game.project(s, s.actor).hand;
  const cardIds = Array.from(ranks, (rank) => {
    const at = hand.findIndex((card) => card.rank === (rank === "★" ? "wild" : Number(rank)));
    const card = at < 0 ? undefined : hand.splice(at, 1)[0];
    if (!card) throw new Error("没有指定手牌");
    return card.id;
  });
  return { type: "play", cardIds };
}
function act(s: State, action: Action, ctx = clock()) {
  const step = game.reduce(s, command(s, action), ctx);
  if (!step) throw new Error("合法动作被拒绝");
  return step.state;
}
function restore(s: State) {
  return game.restore(JSON.parse(JSON.stringify(game.snapshot(s))));
}

test("Y20144 按十轮教学牌局复现，逐手恢复，最后 D 独胜", () => {
  const rounds: [number, string, string, Seat, Seat, number, number, number][] = [
    [9, "98978797778988789789", "A989 B77", 2, 1, 10, 40, 23],
    [7, "779997★798898799★787", "B89★", 2, 1, 20, 15, 39],
    [7, "77999★878978777", "C8★", 3, 2, 10, 47, 55],
    [8, "7★7799997998★87", "D8 A77", 2, 0, 10, 45, 78],
    [9, "8★7778887899998", "A★ C88 D999", 0, 0, 20, 13, 108],
    [8, "98897★7898", "C9 D★88", 2, 2, 20, 100, 131],
    [7, "8777789798", "D7 C777 D9", 2, 3, 10, 85, 161],
    [9, "99877★98★9", "C799 D★", 2, 2, 35, 64, 184],
    [8, "8899797989", "D8 C8 D99 C979 D79", 2, 3, 20, 57, 228],
    [8, "★87898★987", "C★88 D8★9 C97", 3, 2, 55, 28, 258],
  ];
  const draws: [number, number][] = [[4, 0]];
  for (const [target, hands, , , , , roll] of rounds) {
    draws.push(...deal(target, hands), [100, roll - 1]);
  }
  const random = randomFor(draws);
  let s = game.init(input, { now: 0, random }).state;
  let time = 0;
  for (const [i, [target, , moves, challenger, penalized, risk, roll, end]] of rounds.entries()) {
    expect(game.project(s, null)).toMatchObject({ round: i + 1, target });
    const plays = moves.split(" ");
    const interval = Math.floor((end * 1000 - time) / (plays.length + 1));
    for (const move of plays) {
      expect(s.actor).toBe("ABCD".indexOf(move.charAt(0)));
      time += interval;
      s = act(restore(s), select(s, move.slice(1)), { now: time, random });
    }
    expect(s.actor).toBe(challenger);
    expect(game.project(s, null).players[penalized]?.risk).toBe(risk);
    if (i >= 8) expect(game.project(s, challenger).legal).toEqual(["challenge"]);
    time = end * 1000;
    s = act(restore(s), challenge, { now: time, random });
    expect(game.project(s, null).reveal).toMatchObject({
      challenger,
      penalized,
      roll,
      eliminated: roll <= risk,
    });
  }
  expect(draws).toHaveLength(0);
  expect(game.finish(restore(s))).toEqual({
    winner: 3,
    reason: "last",
    placements: [[3], [0, 1, 2]],
    denominator: "1",
    netNumerators: ["-100", "-100", "-100", "300"],
  });
  expect(game.timer(s)).toBeNull();
});

test("Y01 四席各五张，实体互异，首家独占出牌权", () => {
  const s = start("8★789", 2);
  const hands = seats.flatMap((seat) => game.project(s, seat).hand);
  expect(new Set(hands.map((card) => card.id)).size).toBe(20);
  for (const seat of seats) {
    const v = game.project(s, seat);
    expect(v.hand).toHaveLength(5);
    expect(v.legal).toEqual(seat === 2 ? ["play"] : []);
  }
  expect(game.project(s, null).hand).toEqual([]);
});
function play(s: State, n = 1): Action {
  return {
    type: "play",
    cardIds: game
      .project(s, s.actor)
      .hand.slice(0, n)
      .map((c) => c.id),
  };
}
function leave(s: State, departures: Seat[], ctx = clock()) {
  const step = game.leave(s, departures, ctx);
  if (!step) throw new Error("合法离席被拒绝");
  return step.state;
}
function timer(s: State) {
  const t = game.timer(s);
  if (!t) throw new Error("缺少计时");
  return t;
}
function timeout(s: State, ctx = clock(timer(s).deadline)) {
  const step = game.timeout(s, timer(s), ctx);
  if (!step) throw new Error("合法超时被拒绝");
  return step.state;
}

const rest = "78979".repeat(3);
const fake = `8★789${rest}`;
const trueHand = `8★889${rest}`;

test("Y02 暗手真假互换不改变旁观及其他三席投影，声明不含实体", () => {
  const pair = [fake, trueHand].map((hands) => {
    const s = start(hands);
    return act(s, play(s, 3));
  });
  for (const seat of [null, 1, 2, 3] as const) {
    const views = pair.map((s) => game.project(restore(s), seat));
    expect(views[0]).toEqual(views[1]);
    expect(views[0]).toMatchObject({
      last: { seat: 0, count: 3 },
      actor: 1,
      target: 8,
      reveal: null,
    });
  }
});

test("Y03 拒绝非法张数、重复、越权、改声明、越席、错局和旧版本，不污染输入", () => {
  const s = start();
  const before = structuredClone(s);
  const id = game.project(s, 0).hand[0]?.id ?? "";
  const invalid: Action[] = [
    challenge,
    play(s, 0),
    play(s, 4),
    { type: "play", cardIds: [id, id] },
    {
      type: "play",
      cardIds: game
        .project(s, 1)
        .hand.slice(0, 1)
        .map((c) => c.id),
    },
    { type: "play", cardIds: [id], target: 7 } as Action,
  ];
  for (const action of invalid) expect(game.reduce(s, command(s, action), clock())).toBeNull();
  for (const extra of [{ gameId: "old" }, { actionId: "" }, { expectedVersion: 0 }]) {
    expect(game.reduce(s, { ...command(s, play(s)), ...extra }, clock())).toBeNull();
  }
  const next = act(s, play(s));
  for (const seat of [0, 2, 3] as const)
    expect(game.reduce(next, command(next, challenge, seat), clock())).toBeNull();
  expect(s).toEqual(before);
});

test.each([true, false])("Y04 目标 8，真手 %s，第三罚 35 出局、36 存活", (truth) => {
  const hands = truth ? trueHand : fake;
  const penalized = truth ? 1 : 0;
  let s = start(hands);
  for (let i = 0; i < 3; i++) {
    while (s.actor !== 0) s = act(s, play(s));
    s = act(s, play(s, 3));
    if (i < 2) s = act(s, challenge, clock(0, [[100, 99], ...deal(8, hands)]));
  }
  for (const roll of [35, 36]) {
    const next = act(restore(s), challenge, clock(0, [[100, roll - 1], ...deal(8, hands)]));
    const view = game.project(next, null);
    expect(view.reveal).toEqual({
      seat: 0,
      cards: [8, "wild", truth ? 8 : 7],
      challenger: 1,
      penalized,
      roll,
      eliminated: roll === 35,
    });
    expect(view.players[penalized]).toMatchObject(
      roll === 35 ? { active: false } : { active: true, risk: 55 },
    );
    expect(view.players.filter((p) => p.seat !== penalized).every((p) => p.risk === 10)).toBe(true);
  }
});

test("Y05 跟牌不补翻，旧质疑失效，六档风险跨轮保留", () => {
  let s = start(fake);
  for (const risk of [10, 20, 35, 55, 80, 100]) {
    while (s.actor !== 0) s = act(s, play(s));
    s = act(s, play(s, 3));
    const follow = command(s, select(s, "9"));
    const late = command(s, challenge);
    s = act(s, follow.action);
    for (const old of [late, follow]) expect(game.reduce(s, old, clock())).toBeNull();
    expect(game.project(s, null).players[1]?.risk).toBe(risk);
    s = act(s, challenge, clock(0, [[100, 99], ...deal(8, fake)]));
    expect(game.project(restore(s), null).reveal).toEqual({
      seat: 1,
      cards: [9],
      challenger: 2,
      penalized: 1,
      roll: 100,
      eliminated: risk === 100,
    });
  }
});

test("Y06 跳过出局席，三人留十一、两人留十六。淘汰席退出观战不换人不重发", () => {
  let s = start(trueHand);
  s = act(s, play(s, 3));
  s = act(s, challenge, clock(0, [[100, 0], ...deal(8, "88888")]));
  expect(s.actor).toBe(2);
  expect(s.deck.length - seats.flatMap((seat) => game.project(s, seat).hand).length).toBe(11);
  expect(game.project(s, 1)).toEqual(game.project(s, null));
  const left = leave(s, [1], clock(1));
  expect(game.project(left, null)).toEqual(game.project(s, null));
  expect(game.timer(left)).toEqual(game.timer(s));
  expect(game.leave(left, [1], clock(2))).toBeNull();
  s = act(left, play(left), clock(2));
  s = act(s, challenge, clock(3, [[100, 0], ...deal(8, "")]));
  expect(s.deck.length - seats.flatMap((seat) => game.project(s, seat).hand).length).toBe(16);
  expect(game.project(s, null).target).toBe(8);
});

function forced() {
  let s = leave(start("789★★", 1), [2]);
  for (const n of [3, 2, 3, 2, 2, 2]) s = act(s, play(s, n));
  return s;
}
test("Y07 无牌、出局跳过，双万能清手后强制质疑，只判一次", () => {
  const s = forced();
  expect(game.project(s, 3)).toMatchObject({
    legal: ["challenge"],
    last: { seat: 0, count: 2 },
    reveal: null,
  });
  expect(game.reduce(s, command(s, play(s)), clock())).toBeNull();
  const next = timeout(s, clock(20000, [[100, 0], ...deal(8, "")]));
  expect(game.project(next, null).reveal).toMatchObject({
    cards: ["wild", "wild"],
    penalized: 3,
    eliminated: true,
  });
  expect(game.timeout(next, timer(s), clock(60000))).toBeNull();
});

test.each([20000, 40000] as const)("Y08 %i 毫秒半开窗，临界跟牌按原发牌序，旧回调无效", (ms) => {
  let s = start(fake, 0, ms);
  s = act(s, play(s, 3));
  const cmd = command(s, challenge);
  expect(game.timeout(s, timer(s), clock(ms - 1))).toBeNull();
  expect(act(s, challenge, clock(ms - 1, [[100, 4], ...deal(8, "")])).reveal?.penalized).toBe(0);
  expect(game.reduce(s, cmd, clock(ms))).toBeNull();
  const next = timeout(s, clock(ms + 20));
  expect(game.project(next, null)).toMatchObject({
    actor: 2,
    last: { seat: 1, count: 1 },
    reveal: null,
  });
  expect(game.project(next, 1).hand).toEqual(game.project(s, 1).hand.slice(1));
  expect(timer(next).deadline).toBe(2 * ms);
  expect(game.timeout(next, timer(s), clock(2 * ms))).toBeNull();
  expect(game.reduce(next, cmd, clock(ms))).toBeNull();
});

test("Y09 离席按原席、行动席与上手区分，只有换人重置", () => {
  const startState = start();
  expect(leave(startState, [0], clock(1))).toMatchObject({
    first: 1,
    actor: 1,
    round: 1,
    deadline: 20001,
  });
  const s = act(startState, play(startState), clock(5));
  expect(timer(leave(s, [2], clock(8)))).toEqual(timer(s));
  expect(leave(s, [1], clock(8))).toMatchObject({ actor: 2, deadline: 20008, round: 1 });
  expect(leave(s, [0], clock(8, deal(9, "")))).toMatchObject({
    actor: 1,
    target: 9,
    round: 2,
    last: null,
    reveal: null,
  });
});

test("Y10 仅上手持牌或无人持牌时重发，唯一其他持牌者必须质疑", () => {
  let s = start();
  s = act(s, play(s));
  expect(leave(s, [1, 2, 3], clock()).actor).toBeNull();
  s = leave(start("", 2), [3]);
  for (const n of [3, 3, 1, 2]) s = act(s, play(s, n));
  const one = act(s, play(s, 1));
  expect(leave(one, [1], clock(0, deal(7, ""))).round).toBe(2);
  const none = act(s, play(s, 2));
  expect(leave(none, [1], clock(0, deal(7, ""))).round).toBe(2);
  let other = leave(start("", 0), [3]);
  for (const n of [3, 1, 1, 2]) other = act(other, play(other, n));
  expect(game.project(leave(other, [1]), 2).legal).toEqual(["challenge"]);
});

test("Y11、Y12 原席恢复沿用逻辑截止，平台保时由宿主传逻辑时间", () => {
  const s = start(fake, 1);
  const recovered = restore(s);
  expect(timer(recovered).deadline - 12000).toBe(8000);
  expect(game.project(recovered, 1)).toEqual(game.project(s, 1));
  expect(timer(recovered).deadline - 7000).toBe(13000);
  expect(game.timeout(recovered, timer(s), clock(10000))).toBeNull();
  expect(timeout(recovered).actor).toBe(2);
});

function duel() {
  const s = leave(start(fake), [2, 3]);
  return act(s, play(s, 3));
}
test("Y13 最后两席，首罚抽 10，终局拒绝重投、离席和旧计时", () => {
  const s = duel();
  const end = act(s, challenge, clock(19999, [[100, 9]]));
  expect(game.finish(restore(end))?.winner).toBe(1);
  expect(game.reduce(end, command(s, challenge), clock(19999))).toBeNull();
  expect(game.timeout(end, timer(s), clock(20000))).toBeNull();
  expect(game.leave(end, [1], clock(19999))).toBeNull();
  expect(game.project(end, null).hand).toEqual([]);
});
test("Y14 已锁质疑先裁再合并同刻退出，无中间胜者和额外随机", () => {
  const s = duel();
  const ctx = () => ({ ...clock(500, [[100, 9]]), leaving: [1] as const });
  const end = act(s, challenge, ctx());
  expect(act(restore(s), challenge, ctx())).toEqual(end);
  expect(game.finish(end)).toMatchObject({
    winner: null,
    reason: "all-left",
    netNumerators: ["0", "0", "0", "0"],
  });
  expect(end.reveal?.penalized).toBe(0);
  const all = leave(start(), [3, 2, 0, 1]);
  expect(all).toEqual(leave(start(), [0, 1, 2, 3]));
  expect(game.finish(all)?.winner).toBeNull();
  expect(all.reveal).toBeNull();
  const timed = timeout(forced(), { ...clock(20000, [[100, 0]]), leaving: [0, 1] });
  expect(game.finish(timed)?.winner).toBeNull();
  expect(timed.reveal?.penalized).toBe(3);
});
test("Y15 独存优先，新局拒绝同版本旧动作，风险重置", () => {
  const s = start();
  const end = leave(s, [0, 1, 3]);
  expect(game.finish(end)?.winner).toBe(2);
  const again = game.init(
    { ...input, gameId: "again" },
    clock(500, [[4, 0], ...deal(7, "")]),
  ).state;
  expect(game.project(again, null).players.map((p) => p.risk)).toEqual([10, 10, 10, 10]);
  expect(game.reduce(again, command(s, play(s)), clock(501))).toBeNull();
  expect(timer(again).deadline).toBe(20500);
});
test("Y16 同版先合法受理者生效，恢复不改选择，过期命令不抽随机", () => {
  const s = duel();
  const follow = command(s, play(s));
  const query = command(s, challenge);
  const a = restore(act(s, follow.action));
  const b = restore(act(s, challenge, clock(0, [[100, 10], ...deal(9, "")])));
  expect(a.last?.seat).toBe(1);
  expect(b.reveal?.roll).toBe(11);
  expect(game.reduce(a, query, clock())).toBeNull();
  expect(game.reduce(b, follow, clock())).toBeNull();
  expect(game.project(b, 2)).toEqual(game.project(b, null));
});

test("异常重发待选首家：A 首发，B 覆盖后离席，保留 A 或顺延 C", () => {
  const initial = start();
  const a = act(initial, play(initial));
  const b = act(a, play(a));
  const after = leave(b, [1], clock(1, deal(8, "")));
  expect(after).toMatchObject({ round: 2, last: null, reveal: null });
  const alive = seats.filter((seat) => after.players[seat].active);
  expect(redealFirst(b.first, alive, "retain")).toBe(0);
  expect(redealFirst(b.first, alive, "rotate")).toBe(2);
  expect(redealFirst(1, alive, "retain")).toBe(2);
});

test("拒绝不合规开局、随机输入、快照版本、牌序、持牌及揭示", () => {
  expect(() => game.init({ ...input, risk: [0] }, clock())).toThrow("开局参数");
  expect(() => game.init(input, { now: 0, random: (n) => n })).toThrow("抽取");
  const s = start();
  const snapshot = game.snapshot(s) as { data: State };
  const data = snapshot.data;
  for (const patch of [
    { stateVersion: 2 },
    { eventSeq: 2 },
    { ruleVersion: "Y-0.2" },
    { data: { ...data, deck: [] } },
    { data: { ...data, actor: 2 } },
    { data: { ...data, reveal: { cards: [8] } } },
  ]) {
    expect(() => game.restore({ ...snapshot, ...patch })).toThrow();
  }
  data.players[0].hand[0] = 6;
  expect(() => game.restore(snapshot)).toThrow();
  expect(game.project(s, 0).hand[0]?.rank).toBe(8);
  const view = game.project(s, 0);
  view.hand.splice(0);
  expect(game.project(s, 0).hand).toHaveLength(5);
});

test("固定随机下连续超时完成整局，逐步验牌、截止、独胜和快照往返", () => {
  for (const seed of [1, 17, 255, 20144, 73139]) {
    let x = seed;
    const random = (n: number) => {
      x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
      return Math.floor((x / 4294967296) * n);
    };
    let s = game.init(input, { now: 0, random }).state;
    let transitions = 0;
    while (!game.finish(s)) {
      // 独胜前最多三人受罚六次及一人五次，四人每轮至多 19 手加一次质疑。
      if (++transitions > 23 * 20) throw new Error("未按手牌与风险上限终止");
      const t = timer(s);
      const previous = structuredClone(s);
      const next = timeout(s, { now: t.deadline, random });
      expect(s).toEqual(previous);
      expect(next.version).toBe(s.version + 1);
      expect(restore(next)).toEqual(next);
      s = next;
    }
    expect(game.finish(s)?.reason).toBe("last");
  }
});

// 拒绝路径不提供随机数，任何抽牌或裁决都会立刻使测试失败。
function rejectUnchanged(s: State, cmd: ReturnType<typeof command>, now: number) {
  const snapshot = game.snapshot(s);
  const before = timer(s);
  expect(game.reduce(s, cmd, clock(now)) === null).toBe(true);
  expect(isDeepStrictEqual(game.snapshot(s), snapshot)).toBe(true);
  expect(timer(s)).toEqual(before);
}

test.each([20000, 40000] as const)(
  "Y02、05～08 同一历史下仅 A 暗牌不同，%i 毫秒到点才公开最后一手",
  (ms) => {
    // 仅在 A 本人五张牌内换位。两局牌面总数、底牌、其他人手牌及命令完全一致。
    const run = (first: string, second: string) => {
      const trace: unknown[] = [];
      function observe(state: State) {
        const copy = restore(state);
        const pub = game.project(copy, null);
        const views = seats.map((seat) => {
          const view = game.project(copy, seat);
          expect(isDeepStrictEqual(view, game.project(state, seat))).toBe(true);
          expect(isDeepStrictEqual({ ...view, hand: [], legal: [] }, pub)).toBe(true);
          if (!pub.players[seat]?.active) expect(view).toEqual(pub);
          // A 本人可以知道暗牌差别，仍须核对实体、可选动作和所有公共字段。
          return seat === 0 ? { ...view, hand: view.hand.map((card) => card.id) } : view;
        });
        trace.push({ pub, views, timer: timer(copy) });
        return copy;
      }
      let s = observe(start(`${first}87979${"78979".repeat(2)}`, 0, ms));
      // 先从本人投影确认第一手确有真假差别，避免两条相同轨迹误通过。
      const actual = game
        .project(s, 0)
        .hand.slice(0, 3)
        .map((c) => (c.rank === "wild" ? "★" : c.rank))
        .join("");
      expect(actual === first.slice(0, 3)).toBe(true);
      function submit(action: Action, ctx: GameContext) {
        trace.push(command(s, action), ctx.now);
        s = observe(act(s, action, ctx));
      }
      submit(play(s, 3), clock(0));
      const old = command(s, challenge);
      rejectUnchanged(s, command(s, challenge, 2), ms - 1);
      rejectUnchanged(s, old, ms);
      submit(play(s), clock(ms - 1));
      rejectUnchanged(s, old, ms);
      const now = timer(s).deadline - 1;
      submit(challenge, clock(now, [[100, 9], ...deal(8, second + "78979".repeat(2))]));
      expect(game.project(s, null).reveal).toEqual({
        seat: 1,
        cards: [8],
        challenger: 2,
        penalized: 2,
        roll: 10,
        eliminated: true,
      });
      expect(game.project(s, 2).players[2]?.active).toBe(false);
      rejectUnchanged(s, command(s, play(s), 2), now);

      // B、D、A 各出两次，B 已清手，C 真实出局，D 余一张。
      for (const n of [3, 2, 3, 2, 2, 2]) submit(play(s, n), clock(now));
      expect(game.project(s, 3)).toMatchObject({
        actor: 3,
        last: { seat: 0, count: 2 },
        legal: ["challenge"],
        reveal: null,
      });
      expect(game.project(s, null).players.map((p) => p.count)).toEqual([0, 0, 0, 1]);
      const due = timer(s);
      expect(due.deadline).toBe(now + ms);
      rejectUnchanged(s, command(s, play(s)), due.deadline - 1);
      rejectUnchanged(s, command(s, challenge), due.deadline);
      expect(game.timeout(s, due, clock(due.deadline - 1)) === null).toBe(true);
      const after = restore(timeout(s, clock(due.deadline, [[100, 9], ...deal(8, "")])));
      expect(game.timeout(after, due, clock(due.deadline + ms)) === null).toBe(true);
      expect(game.project(after, 2)).toEqual(game.project(after, null));
      return { trace, after };
    };
    const truth = run("8★789", "789★★");
    const bluff = run("8★879", "78★9★");
    expect(isDeepStrictEqual(truth.trace, bluff.trace)).toBe(true);
    for (const [after, cards, penalized] of [
      [truth.after, ["wild", "wild"], 3],
      [bluff.after, [9, "wild"], 0],
    ] as const) {
      const pub = game.project(after, null);
      expect(pub.reveal).toEqual({
        seat: 0,
        cards,
        challenger: 3,
        penalized,
        roll: 10,
        eliminated: true,
      });
      for (const seat of seats) {
        const view = game.project(after, seat);
        expect(view.reveal).toEqual(pub.reveal);
        if (seat === penalized || seat === 2) expect(view).toEqual(pub);
        else expect(view.hand).toHaveLength(5);
      }
    }
  },
);

test.each([20000, 40000] as const)(
  "Y09、Y16 上手离席重发后保留风险，拒绝旧实体与旧质疑（%i 毫秒）",
  (ms) => {
    // D 真报，A 首罚抽 11 存活。第二轮 A 首家，B 跟牌后在 C 质疑前退出。
    let s = start(fake, 3, ms);
    s = act(s, select(s, "8"), clock(1));
    s = act(s, challenge, clock(2, [[100, 10], ...deal(8, fake)]));
    const ids = (state: State) =>
      seats.flatMap((seat) => game.project(state, seat).hand.map((card) => card.id));
    const previous = new Set(ids(s));
    expect(previous.size).toBe(20);
    const oldPlay = command(s, select(s, "7"));
    s = act(s, oldPlay.action, clock(3));
    s = act(s, play(s, 2), clock(4));
    const oldChallenge = command(s, challenge);
    const stale = timer(s);
    const at = stale.deadline - 1;
    const risks = game.project(s, null).players.map((p) => p.risk);
    expect(risks).toEqual([20, 10, 10, 10]);

    function redeal(state: State) {
      // 仅提供目标和洗牌抽取，不允许额外抽罚。
      const draws = deal(8, "7★8898797997879");
      const step = game.leave(state, [1], clock(at, draws));
      if (!step) throw new Error("上手离席未重发");
      expect(draws).toHaveLength(0);
      return step;
    }
    const step = redeal(s);
    expect(isDeepStrictEqual(redeal(restore(s)), step)).toBe(true);
    const next = restore(step.state);
    const pub = game.project(next, null);
    expect(pub).toMatchObject({
      round: 3,
      target: 8,
      last: null,
      reveal: null,
      hand: [],
      legal: [],
    });
    expect(pub.players.map((p) => p.risk)).toEqual(risks);
    expect(pub.players.map((p) => p.count)).toEqual([5, 0, 5, 5]);
    expect(game.project(next, 1)).toEqual(pub);
    for (const seat of seats) {
      const { hand, legal, ...shared } = game.project(next, seat);
      expect({ ...shared, hand: [], legal: [] }).toEqual(pub);
      expect(hand).toHaveLength(seat === 1 ? 0 : 5);
      expect(legal).toEqual(seat === pub.actor ? ["play"] : []);
    }
    const fresh = ids(next);
    expect(new Set(fresh).size).toBe(15);
    expect(fresh.some((id) => previous.has(id))).toBe(false);
    for (const state of [s, next]) {
      expect(state.deck).toHaveLength(26);
      expect(
        [7, 8, 9, "wild"].map((rank) => state.deck.filter((card) => card === rank).length),
      ).toEqual([8, 8, 8, 2]);
    }
    expect(timer(next).deadline).toBe(at + ms);
    expect(game.timeout(next, stale, clock(at + ms)) === null).toBe(true);
    expect(isDeepStrictEqual(next, step.state)).toBe(true);

    // D-Y 两案都允许。若 C 先出，先让 C、D 各出一次，再对照同一 A → C 决策。
    expect([0, 2]).toContain(pub.actor);
    let current = next;
    if (pub.actor === 2) {
      current = act(current, play(current), clock(at));
      current = act(current, play(current), clock(at));
    }
    expect(current.actor).toBe(0);
    rejectUnchanged(current, oldPlay, at);
    rejectUnchanged(current, command(current, oldPlay.action), at);
    current = act(current, select(current, "7"), clock(at));
    expect(game.project(current, 2).legal).toContain("challenge");
    rejectUnchanged(current, oldChallenge, at + ms - 1);
    const resolved = act(current, challenge, clock(at + ms - 1, [[100, 19], ...deal(8, "")]));
    expect(game.project(resolved, null).reveal).toEqual({
      seat: 0,
      cards: [7],
      challenger: 2,
      penalized: 0,
      roll: 20,
      eliminated: true,
    });
  },
);

test("Y10 旁席离开使原行动席改为强制质疑，原截止不延长", () => {
  let s = leave(start(trueHand), [3]);
  // A 扣两张，B、C 各跟一张，A 再清手。B 原本仍可跟牌。
  for (const n of [2, 1, 1, 3]) s = act(s, play(s, n));
  const follow = command(s, play(s));
  const due = timer(s);
  expect(game.project(s, 1).legal).toContain("play");
  const forced = restore(leave(s, [2], clock(due.deadline - 1)));
  expect(timer(forced)).toEqual(due);
  expect(game.project(forced, 1).legal).toEqual(["challenge"]);
  rejectUnchanged(forced, follow, due.deadline - 1);
  rejectUnchanged(forced, command(forced, follow.action), due.deadline - 1);
  const end = game.timeout(forced, due, clock(due.deadline, [[100, 9]]));
  if (!end) throw new Error("保留的计时器未触发强制质疑");
  expect(game.project(end.state, null).reveal).toMatchObject({
    seat: 0,
    cards: [8, 8, 9],
    challenger: 1,
    penalized: 0,
    eliminated: true,
  });
  expect(game.finish(end.state)?.winner).toBe(1);
  expect(game.timeout(restore(end.state), due, clock(due.deadline)) === null).toBe(true);
});

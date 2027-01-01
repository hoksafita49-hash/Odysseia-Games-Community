import {
  createWall,
  deal,
  type Four,
  faceOf,
  four,
  nextSeat,
  type Seat,
  seats,
  validateTiles,
} from "@odysseia/mahjong";
import { expect, it } from "vitest";
import {
  sichuanEngine as engine,
  type SichuanAction,
  type SichuanInput,
  type SichuanState,
  sichuanRules,
} from "../src/sichuan/index.js";

const input: SichuanInput = {
  gameId: "S04",
  ruleVersion: "M2-R0.3",
  mode: "free",
  timing: "standard",
};
const { required } = sichuanRules;
function ctx(now: number, leaving: readonly Seat[] = []) {
  return { now, leaving, random: () => 0 };
}
function start(config = input) {
  return engine.init(config, { now: 0, random: (n) => n - 1 }).state;
}
function tick(t: SichuanState, leaving: readonly Seat[] = []) {
  const timer = required(engine.timer(t) ?? undefined);
  const step = engine.timeout(t, timer, ctx(t.deadline, leaving));
  if (!step) throw Error("超时被拒");
  return step.state;
}
function cmd(t: SichuanState, seat: Seat, action: SichuanAction) {
  return {
    gameId: t.input.gameId,
    expectedVersion: engine.project(t, seat).version,
    actionId: String(t.version),
    seat,
    action,
  };
}
function submit(t: SichuanState, seat: Seat, action: SichuanAction) {
  const result = engine.reduce(t, cmd(t, seat, action), ctx(t.now));
  if (!result) throw Error("合法动作被拒");
  return result.state;
}
function checkTiles(t: SichuanState) {
  const tiles = [
    ...t.wall,
    ...t.hands.flatMap((h) => [...h.concealed, ...h.melds.flatMap((m) => m.tiles)]),
    ...t.river.filter((r) => !r.taken).map((r) => r.tile),
    ...t.batches.filter((b) => b.kind === "rob").map((b) => b.tile),
  ];
  if (t.phase.kind === "response" && t.phase.window.kind === "rob") tiles.push(t.phase.window.tile);
  expect(tiles).toHaveLength(108);
  validateTiles(tiles, 108);
}

it("T01 同开窗版本四人暗选，直到截止只本人可见，重连不重抽", () => {
  let t = start();
  const timer = required(engine.timer(t) ?? undefined);
  const publicView = engine.project(t, null);
  const other = engine.project(t, 1);
  const first = cmd(t, 0, { kind: "swap", tiles: [6, 4, 5] });
  let randomCalls = 0;
  const clock = {
    now: 2000,
    random: () => {
      randomCalls++;
      return 1;
    },
  };
  for (const tiles of [
    [4, 4, 5],
    [0, 1],
    [0, 1, 4],
    [4, 5, 36],
    [-1, 0, 1],
  ]) {
    expect(engine.reduce(t, cmd(t, 0, { kind: "swap", tiles }), clock)).toBeNull();
  }
  expect(engine.reduce(t, first, ctx(t.deadline))).toBeNull();
  t = required(engine.reduce(t, first, clock)?.state);
  expect(engine.project(t, 1)).toEqual(other);
  expect(engine.project(t, 0).mine).toMatchObject({ locked: [4, 5, 6] });
  expect(engine.reduce(t, first, clock)).toBeNull();
  expect(engine.reduce(t, cmd(t, 0, { kind: "swap", tiles: [4, 5, 7] }), clock)).toBeNull();
  for (const s of [1, 2, 3] as const)
    t = submit(t, s, { kind: "swap", tiles: sichuanRules.defaultSwap(t.hands[s].concealed) });
  expect(engine.project(t, null)).toEqual(publicView);
  expect(engine.timeout(t, timer, ctx(19999))).toBeNull();
  expect(randomCalls).toBe(0);
  t = required(engine.timeout(t, timer, { ...clock, now: 20000 })?.state);
  expect(randomCalls).toBe(1);
  expect(t.exchange?.received[3]).toEqual([4, 5, 6]);
  expect(t.deadline).toBe(30000);
  expect(engine.timeout(t, timer, ctx(30000))).toBeNull();
  expect(engine.restore(JSON.parse(JSON.stringify(engine.snapshot(t))))).toEqual(t);
  checkTiles(t);
  const before = engine.project(t, null);
  for (const s of seats) t = submit(t, s, { kind: "missing", suit: 0 });
  expect(engine.project(t, null)).toEqual(before);
  expect(engine.reduce(t, first, ctx(t.now))).toBeNull();
  t = tick(t);
  expect(t.missing).toEqual([0, 0, 0, 0]);
  expect(t.deadline).toBe(45000);
  expect(t.phase).toMatchObject({ kind: "turn", seat: 3 });
});

it("S04 全退保留固定窗，定缺截止同刻则先揭示再收尾", () => {
  const initial = start();
  for (const t of [initial, tick(initial)]) {
    const gone = required(engine.leave(t, seats, ctx(t.now + 1))?.state);
    expect(engine.project(gone, null)).toEqual(engine.project(t, null));
    expect(engine.finish(gone)).toBeNull();
    const done = tick(gone);
    expect(engine.finish(done)).toMatchObject({
      reason: "beforeMissing",
      N: [0, 0, 0, 0],
      transfers: [],
    });
    expect(done.missing).toBeNull();
    expect(done.replay.entries.at(-1)?.random).toEqual([]);
  }
  const at = tick(tick(initial), seats);
  expect(at.missing).not.toBeNull();
  expect(at.river).toHaveLength(1);
  expect(at.wall).toHaveLength(55);
  expect(engine.finish(at)?.reason).toBe("abandoned");
});

it("定缺强制、动作幂等与过期拒绝，无选择只等基础展示时间", () => {
  let t = tick(start());
  t = submit(t, 3, { kind: "missing", suit: 0 });
  t = tick(t);
  const before = structuredClone(t);
  // 3 号实体下家可碰杠，16 号实体才是无人响应。
  const claim = submit(t, 3, { kind: "discard", tile: 3 });
  expect(claim.deadline - t.now).toBe(6000);
  expect(engine.project(claim, 0).mine).toMatchObject({
    responses: expect.arrayContaining([
      { kind: "pass" },
      expect.objectContaining({ kind: "pong" }),
      expect.objectContaining({ kind: "openKong" }),
    ]),
  });
  const declined = submit(claim, 0, { kind: "respond", choice: { kind: "pass" } });
  expect(reconnect(declined).deadline).toBe(t.now + 600);
  expect(engine.project(declined, null)).toEqual(engine.project(claim, null));
  const forced = t.hands[3].concealed.find((x) => x === 16);
  const move = cmd(t, 3, { kind: "discard", tile: required(forced) });
  const bad = cmd(t, 3, {
    kind: "discard",
    tile: required(t.hands[3].concealed.find((x) => x >= 36)),
  });
  for (const command of [
    bad,
    { ...move, gameId: "旧局" },
    { ...move, expectedVersion: 1 },
    { ...move, seat: 0 as const },
    { ...move, actionId: "" },
  ]) {
    expect(engine.reduce(t, command, ctx(t.now))).toBeNull();
  }
  expect(t).toEqual(before);
  const response = required(engine.reduce(t, move, ctx(t.now))?.state);
  expect(response.deadline - t.now).toBe(600);
  expect(engine.project(response, null).deadline).toBe(t.now + 6000);
  expect(engine.reduce(response, move, ctx(t.now))).toBeNull();
  const illegal = cmd(response, 0, { kind: "respond", choice: { kind: "chi", tiles: [1, 2] } });
  expect(engine.reduce(response, illegal, ctx(t.now))).toBeNull();
  expect(
    engine.reduce(
      response,
      cmd(response, 3, { kind: "respond", choice: { kind: "pass" } }),
      ctx(t.now),
    ),
  ).toBeNull();
  const locked = reconnect(response);
  for (const s of [0, 1, 2] as const) {
    expect(engine.project(locked, s).mine).toMatchObject({ responses: [], locked: null });
    expect(
      engine.reduce(
        locked,
        cmd(locked, s, { kind: "respond", choice: { kind: "pass" } }),
        ctx(t.now),
      ),
    ).toBeNull();
  }
  expect(tick(locked).passed).toEqual([false, false, false, false]);
  expect(engine.project(locked, null)).toEqual(engine.project(response, null));
  expect(
    engine.timeout(locked, required(engine.timer(locked) ?? undefined), ctx(locked.deadline - 1)),
  ).toBeNull();
  expect(tick(locked).phase).toMatchObject({ kind: "turn", seat: 0 });
});

it("两局连续运行至末弃荒牌，固定输入重现、快照重放、损坏拒绝", () => {
  for (const timing of ["standard", "relaxed"] as const) {
    let t = start({ ...input, timing });
    expect(t.version).toBe(1);
    expect(t.deadline).toBe(timing === "standard" ? 20000 : 40000);
    for (let step = 0; step < 120 && t.phase.kind !== "end"; step++) {
      if (t.phase.kind === "response") {
        const duration = timing === "standard" ? 6000 : 12000;
        const eligible = seats.some((s) => {
          const m = engine.project(t, s).mine;
          return m && "responses" in m && m.responses.some((c) => c.kind !== "pass");
        });
        expect(t.deadline - t.now).toBe(eligible ? duration : 600);
        expect(engine.project(t, null).deadline).toBe(t.now + duration);
        if (!t.wall.length)
          for (const s of seats) {
            const mine = engine.project(t, s).mine;
            if (mine && "responses" in mine)
              expect(mine.responses.every((r) => ["win", "pass"].includes(r.kind))).toBe(true);
          }
      }
      checkTiles(t);
      t = tick(t);
    }
    expect(t.river).toHaveLength(56);
    expect(t.wall).toHaveLength(0);
    expect(engine.timer(t)).toBeNull();
    expect(engine.finish(t)?.reason).toBe("dry");
    expect(engine.finish(t)?.N.reduce((a, b) => a + b, 0)).toBe(0);
    const snapshot = engine.snapshot(t);
    expect(engine.restore(snapshot)).toEqual(t);
    expect(engine.leave(t, seats, ctx(t.now))).toBeNull();
    snapshot.data.random.pop();
    expect(() => engine.restore(snapshot)).toThrow();
    expect(t.replay.random).toHaveLength(108);
  }
});
// 从换牌后的目标手牌反推测试随机序列，全部操作仍经过 init、reduce 和 timeout。
function arranged(
  patterns: Four<string>,
  heads: string,
  tail: string,
  mode: SichuanInput["mode"] = input.mode,
) {
  const pool = createWall(108);
  function choose(pattern: string) {
    return [...pattern].map((digit) => {
      const index = pool.findIndex((tile) => faceOf(tile) === Number.parseInt(digit, 28) - 1);
      if (index < 0) throw Error(`样例牌面超过四枚 ${digit}`);
      return required(pool.splice(index, 1)[0]);
    });
  }
  const hands = four((s) => choose(patterns[s]));
  const head = choose(heads),
    last = choose(tail);
  for (const s of seats) {
    while (hands[s].length < (s === 0 ? 14 : 13)) hands[s].push(required(pool.shift()));
  }
  const incoming = four((s) => sichuanRules.defaultSwap(hands[s]));
  const sent = four((s) => incoming[nextSeat(s)]);
  const slots = deal(createWall(108), 0);
  const wall = createWall(108);
  for (const s of seats) {
    const before = [...hands[s].filter((x) => !incoming[s].includes(x)), ...sent[s]];
    slots.hands[s].forEach((pos, i) => {
      wall[pos] = required(before[i]);
    });
  }
  wall.splice(53, 55, ...head, ...pool, ...last);
  let t = fromWall(wall, mode);
  for (const s of seats) t = submit(t, s, { kind: "swap", tiles: sent[s] });
  t = tick(t);
  expect(t.firstDraw).toBe(incoming[0][2]);
  for (const s of seats) {
    expect(t.hands[s].concealed).toEqual(expect.arrayContaining(hands[s]));
    t = submit(t, s, { kind: "missing", suit: 2 });
  }
  return tick(t);
}
function same(t: SichuanState, s: Seat, digit: string) {
  return t.hands[s].concealed.filter((tile) => faceOf(tile) === Number.parseInt(digit, 28) - 1);
}
function discard(t: SichuanState, s: Seat, digit: string) {
  return submit(t, s, { kind: "discard", tile: required(same(t, s, digit)[0]) });
}
const hu: SichuanAction = { kind: "respond", choice: { kind: "win" } };

it("S01/T03 暗杠后隔轮双响、锁胡离席、逆序到包、D 自摸，整局与重放同额", () => {
  // a～i 表示一至九筒，j～r 表示一至九条。
  let t = arranged(["3iiii", "12456789bcdee", "3444666aaahhh", "33789bcdefggh"], "jjj1f", "k");
  const hidden = required(same(t, 0, "i")[0]);
  t = submit(t, 0, { kind: "concealedKong", tile: hidden });
  expect(engine.project(t, 1).hands[0].melds).toEqual([{ kind: "concealedKong" }]);
  expect(engine.project(t, 0).mine?.hand.melds[0]?.tiles).toHaveLength(4);
  expect(t.phase).toMatchObject({ kind: "turn", seat: 0, afterKong: true });
  for (let i = 0; i < 4; i++) t = tick(tick(t));
  t = discard(t, 0, "3");
  const pong: SichuanAction = { kind: "respond", choice: { kind: "pong", tiles: same(t, 3, "3") } };
  const seen = engine.project(t, 3);
  const b = submit(t, 1, hu);
  expect(engine.project(b, 3)).toEqual(seen);
  const locked = submit(submit(b, 2, hu), 3, pong);
  const restored = engine.restore(engine.snapshot(locked));
  const a = tick(restored, [1]);
  const reverse = tick(submit(submit(submit(t, 3, pong), 2, hu), 1, hu), [1]);
  expect(a.batches).toEqual(reverse.batches);
  expect(a.phase).toMatchObject({ kind: "turn", seat: 3 });
  expect(a.batches[0]?.wins.map((w) => w.score.weight)).toEqual([1, 2]);
  expect(engine.project(a, 2)).toEqual(engine.project(a, null));
  expect(engine.leave(a, [2], ctx(a.now))).toBeNull();
  expect(engine.reduce(a, cmd(a, 2, { kind: "self" }), ctx(a.now))).toBeNull();
  const done = submit(a, 3, { kind: "self" });
  checkTiles(done);
  const result = engine.finish(done);
  expect(result?.N).toEqual([50, -50, 0, 0]);
  expect(result?.players[1]).toMatchObject({ won: true, first: true, left: true, forfeit: false });
  expect(result?.batches[1]?.active).toEqual([0, 3]);
  expect(engine.finish(engine.restore(engine.snapshot(done)))).toEqual(result);
  expect(engine.finish(submit(reverse, 3, { kind: "self" }))).toEqual(result);
});

function addedWindow() {
  let t = arranged(["123456789bcdaa", "33", "12456789bcdgg", "12456789bcdii"], "jjj3", "k");
  t = discard(t, 0, "3");
  t = submit(t, 1, { kind: "respond", choice: { kind: "pong", tiles: same(t, 1, "3") } });
  t = tick(t);
  expect(t.passed).toEqual([false, false, true, true]);
  expect(t.phase).toMatchObject({ kind: "turn", seat: 1, drawn: null });
  expect(engine.reduce(t, cmd(t, 1, { kind: "self" }), ctx(t.now))).toBeNull();
  for (let i = 0; i < 4; i++) t = tick(tick(t));
  expect(t.passed).toEqual([false, false, false, false]);
  return submit(t, 1, { kind: "addedKong", tile: required(same(t, 1, "3")[0]) });
}

it("S03 三家抢补杠合批，碰仍在、不补牌、不收杠分", () => {
  let t = addedWindow();
  checkTiles(t);
  const remaining = t.wall.length;
  for (const s of [0, 2, 3] as const) t = submit(t, s, hu);
  expect(t.facts).toEqual([]);
  t = tick(t);
  checkTiles(t);
  expect(t.hands[1].melds[0]?.kind).toBe("pong");
  expect(t.wall).toHaveLength(remaining);
  expect(engine.finish(t)?.N).toEqual([100, -300, 100, 100]);
  expect(engine.finish(t)?.transfers.map((e) => e.reason)).toEqual(["rob", "rob", "rob"]);
  expect(engine.restore(engine.snapshot(t))).toEqual(t);
});
it("抢杠全过才成杠，取尾补牌；全退完成补牌与一次强制打牌", () => {
  const t = addedWindow();
  const next = tick(t);
  checkTiles(next);
  expect(next.phase).toMatchObject({
    kind: "turn",
    seat: 1,
    drawn: t.wall.at(-1),
    afterKong: true,
  });
  expect(next.passed).toEqual([true, false, true, true]);
  expect(next.facts).toEqual([{ kind: "added", seat: 1 }]);
  const done = tick(t, seats);
  checkTiles(done);
  expect(done.river.at(-1)?.tile).toBe(t.wall.at(-1));
  expect(done.wall).toHaveLength(t.wall.length - 1);
  expect(engine.finish(done)?.reason).toBe("abandoned");
});
it("直杠只收放杠者，错误实体、缺门弃牌与碰后自摸均被拒绝", () => {
  let t = arranged(["3", "333", "", ""], "", "j");
  t = discard(t, 0, "3");
  const tiles = same(t, 1, "3");
  const illegal: SichuanAction = {
    kind: "respond",
    choice: { kind: "openKong", tiles: [...tiles.slice(1), required(tiles[2])] },
  };
  expect(engine.reduce(t, cmd(t, 1, illegal), ctx(t.now))).toBeNull();
  const next = tick(submit(t, 1, { kind: "respond", choice: { kind: "openKong", tiles } }));
  checkTiles(next);
  expect(next.facts).toEqual([{ kind: "open", seat: 1, payer: 0 }]);
  expect(next.phase).toMatchObject({ kind: "turn", seat: 1, drawn: t.wall.at(-1) });
  expect(
    engine.reduce(
      next,
      cmd(next, 1, { kind: "discard", tile: required(next.hands[1].concealed[0]) }),
      ctx(next.now),
    ),
  ).toBeNull();
});
function supplementThenSix(dealer: string, mode: SichuanInput["mode"] = input.mode) {
  let t = arranged([dealer, "33124578abcdg", "1245678945611", "jjjjkkkkllllm"], "non36", "o", mode);
  t = discard(t, 0, "3");
  t = tick(submit(t, 1, { kind: "respond", choice: { kind: "pong", tiles: same(t, 1, "3") } }));
  t = tick(discard(t, 1, "g"));
  for (let i = 0; i < 3; i++) t = tick(tick(t));
  t = tick(submit(t, 1, { kind: "addedKong", tile: required(same(t, 1, "3")[0]) }));
  t = tick(tick(t));
  return discard(t, 2, "6");
}
it("放过可抢的三万后，摸牌前仍不能胡六万", () => {
  const t = supplementThenSix("345789abcghiee");
  expect(t.passed[0]).toBe(true);
  expect(engine.reduce(t, cmd(t, 0, hu), ctx(t.now))).toBeNull();
  expect(tick(tick(tick(t))).passed[0]).toBe(false);
});
it("S02 实体开局到荒牌，按 DABC 排座，已胡的 D 收退税和花猪款", () => {
  let t = tick(submit(supplementThenSix("378789abcghiee"), 0, hu));
  expect(t.batches[0]?.wins[0]?.score.weight).toBe(1);
  expect(t.phase).toMatchObject({ kind: "turn", seat: 1 });
  for (let i = 0; i < 110 && t.phase.kind !== "end"; i++) {
    checkTiles(t);
    t = tick(t);
  }
  checkTiles(t);
  expect(t.phase).toEqual({ kind: "end", reason: "dry", classes: { 1: "cold", 2: 4, 3: "pig" } });
  const result = engine.finish(t);
  expect(result?.transfers.filter((e) => e.reason === "refund")).toHaveLength(3);
  expect(result?.N).toEqual([450, 200, 550, -1200]);
  expect(engine.finish(engine.restore(engine.snapshot(t)))).toEqual(result);
});

it("S06 末两摸连续自摸，第二家仅向未胡席收款", () => {
  // 按 CDAB 排座，庄家先打出多余的牌。至第 54 摸轮到 A。
  let t = arranged(["124589abdeghif", "124589abdeghi", "1234567bcdfgh", "1234567bcdfgh"], "", "77");
  t = tick(discard(t, 0, "f"));
  for (let i = 0; i < 53; i++) t = tick(tick(t));
  expect(t.wall).toHaveLength(1);
  expect(t.phase).toMatchObject({ kind: "turn", seat: 2 });
  t = submit(t, 2, { kind: "self" });
  expect(t.phase).toMatchObject({ kind: "turn", seat: 3 });
  expect(t.wall).toHaveLength(0);
  t = submit(t, 3, { kind: "self" });
  checkTiles(t);
  expect(engine.finish(t)).toMatchObject({ reason: "dry", N: [-200, -200, 300, 100] });
});
it("S05 无人胡仍按花猪付款", () => {
  let t = arranged(["1245789abdeghf", "1245789abdegh", "jjjjkkkkllllm", "1245789abdegh"], "", "");
  t = tick(discard(t, 0, "f"));
  for (let i = 0; i < 55; i++) t = tick(tick(t));
  checkTiles(t);
  expect(engine.finish(t)).toMatchObject({
    reason: "dry",
    classes: { 0: "cold", 1: "cold", 2: "pig", 3: "cold" },
    N: [400, 400, -1200, 400],
    batches: [],
  });
});
it("R1 客户端按公共窗号提交，私下响应不使其他席的版本失效", () => {
  const t = tick(start());
  const a = cmd(t, 0, { kind: "missing", suit: 1 });
  const b = cmd(t, 1, { kind: "missing", suit: 2 });
  const first = required(engine.reduce(t, a, ctx(t.now))?.state);
  expect(engine.reduce(first, { ...b, expectedVersion: first.version }, ctx(t.now))).toBeNull();
  expect(engine.reduce(first, b, ctx(t.now))).not.toBeNull();
});
it("R2 抢杠成三响时，封局同刻离席仅作受理记录", () => {
  let t = addedWindow();
  for (const s of [0, 2, 3] as const) t = submit(t, s, hu);
  const expected = engine.finish(tick(t));
  const actual = tick(t, [1]);
  expect(engine.finish(actual)).toEqual(expected);
  expect(actual.replay.entries.at(-1)?.leaving).toEqual([1]);
});
it("自摸同刻余席全退，不得再摸一张", () => {
  const t = arranged(["12345677aaabcd", "", "", ""], "", "");
  const done = required(
    engine.reduce(t, cmd(t, 0, { kind: "self" }), ctx(t.now, [1, 2, 3]))?.state,
  );
  expect(done.wall.length).toBe(t.wall.length);
  expect(done.river).toHaveLength(0);
  expect(engine.finish(done)?.reason).toBe("abandoned");
});
it("4 秒仅作为对照，开局与摸打时限仍为标准值", () => {
  const t = start({ ...input, timing: "control4" });
  expect(t.deadline).toBe(20000);
  const turn = tick(tick(t));
  expect(turn.deadline).toBe(45000);
  expect(engine.project(tick(turn), null).deadline).toBe(49000);
  expect(tick(turn).deadline).toBe(45600);
});
function fromWall(wall: number[], mode: SichuanInput["mode"] = input.mode) {
  validateTiles(wall, 108);
  const remaining = createWall(108);
  const draws = [0];
  for (const tile of wall.toReversed().slice(0, -1)) {
    const index = remaining.indexOf(tile);
    draws.push(index);
    const end = required(remaining.pop());
    if (index < remaining.length) remaining[index] = end;
  }
  return engine.init({ ...input, mode }, { now: 0, random: () => required(draws.shift()) }).state;
}
function reviewDeal() {
  const sent: Four<number[]> = [
    [36, 37, 38],
    [20, 21, 22],
    [24, 25, 26],
    [16, 17, 18],
  ];
  const dealer = [0, 1, 2, 4, 5, 6, 8, 9, 10, 12, 13, ...sent[0]];
  const rest = createWall(108).filter(
    (tile) => !dealer.includes(tile) && !sent.flat().includes(tile),
  );
  const slots = deal(createWall(108), 0);
  const wall = createWall(108);
  for (const seat of seats) {
    const hand = seat === 0 ? dealer : [...rest.splice(0, 10), ...sent[seat]];
    slots.hands[seat].forEach((pos, i) => {
      wall[pos] = required(hand[i]);
    });
  }
  wall.splice(53, 55, ...rest);
  let t = fromWall(wall);
  expect(t.hands[0].concealed).toEqual(dealer);
  for (const seat of seats) t = submit(t, seat, { kind: "swap", tiles: sent[seat] });
  t = tick(t);
  expect(t.exchange?.received[0]).toEqual([16, 17, 18]);
  for (const seat of seats) t = submit(t, seat, { kind: "missing", suit: 2 });
  return tick(t);
}
it.each([0, 1, 4])("R1 上窗 %i 人提交，仅凭本人投影进入定缺，拒绝旧窗", (count) => {
  let t = start();
  const old = engine.project(t, 0).version;
  for (const s of seats.slice(0, count)) {
    const view = engine.project(t, s);
    const mine = required(view.mine ?? undefined);
    t = submit(t, s, { kind: "swap", tiles: sichuanRules.defaultSwap(mine.hand.concealed) });
  }
  t = tick(t);
  for (const s of seats) {
    const view = engine.project(t, s);
    expect(view.version).toBe(2);
    const c = {
      gameId: view.gameId,
      seat: s,
      expectedVersion: view.version,
      actionId: "定缺",
      action: { kind: "missing", suit: 2 } as const,
    };
    expect(engine.reduce(t, { ...c, expectedVersion: old }, ctx(20001))).toBeNull();
    t = required(engine.reduce(t, c, ctx(20001))?.state);
  }
  expect(tick(t).missing).toEqual([2, 2, 2, 2]);
});
it.each([0, 1, 3])("R2 庄自摸样本，已有 %i 人离席，同刻余席全退保留付款、不摸不弃", (count) => {
  let t = reviewDeal();
  if (count) t = required(engine.leave(t, seats.slice(1, count + 1), ctx(t.now))?.state);
  const done = required(
    engine.reduce(t, cmd(t, 0, { kind: "self" }), ctx(t.now, seats.slice(count + 1)))?.state,
  );
  expect(done.wall).toHaveLength(55);
  expect(done.river).toEqual([]);
  const result = engine.finish(done);
  expect(result?.reason).toBe("abandoned");
  expect(
    result?.transfers.filter((e) => e.reason === "self").map((e) => [e.from, e.to, e.amount]),
  ).toEqual([
    [1, 0, 400],
    [2, 0, 400],
    [3, 0, 400],
  ]);
  expect(engine.restore(JSON.parse(JSON.stringify(engine.snapshot(done))))).toEqual(done);
});
it("R2 余席仍有人在场，自摸后正常续摸，重放无副作用", () => {
  const t = reviewDeal();
  const next = required(engine.reduce(t, cmd(t, 0, { kind: "self" }), ctx(t.now, [2, 3]))?.state);
  expect(next.wall).toHaveLength(54);
  expect(next.phase).toMatchObject({ kind: "turn", seat: 1, drawn: t.wall[0] });
  expect(engine.restore(engine.snapshot(next))).toEqual(next);
  expect(engine.finish(next)).toBeNull();
});
it("受众投影只依赖公开事实和自己的牌，修改投影不污染牌桌", () => {
  const t = reviewDeal();
  const other = structuredClone(t);
  const a = other.hands[1],
    b = other.hands[2];
  other.hands[1] = { ...a, concealed: a.concealed.with(0, required(b.concealed[0])) };
  other.hands[2] = { ...b, concealed: b.concealed.with(0, required(a.concealed[0])) };
  for (const seat of [null, 0, 3] as const)
    expect(engine.project(t, seat)).toEqual(engine.project(other, seat));
  expect(engine.project(t, 1)).not.toEqual(engine.project(other, 1));
  const view = engine.project(t, 0);
  view.missing?.fill(1);
  expect(t.missing).toEqual([2, 2, 2, 2]);
});

// M2-G2 收窗前后分别恢复，终局只产生一次，旧计时事件不得再次结算。
function closeOnce(t: SichuanState, leaving: readonly Seat[]) {
  const before = engine.project(t, null);
  const timer = required(engine.timer(t) ?? undefined);
  const restored = engine.restore(JSON.parse(JSON.stringify(engine.snapshot(t))));
  expect(engine.project(restored, null)).toEqual(before);
  expect(engine.finish(restored)).toBeNull();
  const step = required(engine.timeout(restored, timer, ctx(timer.deadline, leaving)) ?? undefined);
  const done = step.state;
  expect(step.events.map((e) => e.type)).toEqual(["end"]);
  expect(done.wall).toEqual(t.wall);
  expect(done.river).toEqual(t.river);
  expect(engine.project(done, null).version).toBe(before.version + 1);
  expect(engine.timer(done)).toBeNull();
  expect(engine.timeout(done, timer, ctx(timer.deadline, leaving))).toBeNull();
  checkTiles(done);
  const result = required(engine.finish(done) ?? undefined);
  expect(result).toEqual(engine.finish(tick(t, leaving)));
  expect(engine.finish(engine.restore(JSON.parse(JSON.stringify(engine.snapshot(done)))))).toEqual(
    result,
  );
  expect(result).toMatchObject({
    gameId: t.input.gameId,
    ruleVersion: "M2-R0.3",
    game: "sichuan",
    mode: t.input.mode,
    seats: [0, 1, 2, 3],
    unit: "amount",
    d: 1,
    finalVersion: before.version + 1,
  });
  const net = four<number>(() => 0);
  for (const edge of result.transfers) {
    expect(edge.from).not.toBe(edge.to);
    expect(edge.amount).toBe(edge.weight * 50);
    net[edge.from] -= edge.amount;
    net[edge.to] += edge.amount;
  }
  expect(net).toEqual(result.N);
  expect(net.reduce((a, b) => a + b, 0)).toBe(0);
  return result;
}

function secondWinWindow(kong: boolean) {
  // 庄先自摸，1 席离席后固定摸打，2、3 同听三万。末弃前两席各摸条子，解除可能存在的过胡锁。
  let t = arranged(
    ["12345677aaabcd", "iiii", "12456789bcdee", "12456789bcdgg"],
    "1",
    kong ? "3" : "jj3",
  );
  t = submit(t, 0, { kind: "self" });
  if (kong) t = submit(t, 1, { kind: "concealedKong", tile: required(same(t, 1, "i")[0]) });
  t = required(engine.leave(t, [1], ctx(t.now))?.state);
  if (!kong) for (let i = 0; i < 54; i++) t = tick(tick(t));
  return tick(t);
}

it.each(["杠上炮", "末弃"] as const)(
  "M2-G2 %s双响仅余一席，先正常结束，不转荒牌或退税",
  (source) => {
    const kong = source === "杠上炮";
    let t = secondWinWindow(kong);
    const before = engine.project(t, null);
    expect(before).toMatchObject({
      phase: "response",
      remaining: kong ? 53 : 0,
      offer: { source: 1, face: 2 },
    });
    t = submit(t, 3, hu);
    expect(engine.project(t, null)).toEqual(before);
    t = required(engine.leave(t, [3], ctx(t.now))?.state);
    expect(engine.project(t, null)).toEqual(before);
    t = submit(t, 2, hu);
    expect(engine.project(t, null)).toEqual(before);
    const r = closeOnce(t, [2]);
    expect(r.reason).toBe("normal");
    expect(r.classes).toEqual({});
    expect(r.batches.map((b) => b.wins.map((w) => w.seat))).toEqual([[0], [2, 3]]);
    expect(r.batches[1]?.active).toEqual([1, 2, 3]);
    expect(r.players.map((p) => [p.won, p.left, p.forfeit])).toEqual([
      [true, false, false],
      [false, true, true],
      [true, false, false],
      [true, true, false],
    ]);
    expect(r.transfers.map((e) => [e.event, e.reason, e.from, e.to, e.amount])).toEqual([
      [1, "self", 1, 0, 100],
      [1, "self", 2, 0, 100],
      [1, "self", 3, 0, 100],
      ...(kong
        ? [
            [2, "concealed", 2, 1, 100],
            [2, "concealed", 3, 1, 100],
            [3, "discard", 1, 2, 100],
            [3, "discard", 1, 3, 100],
          ]
        : [
            [2, "discard", 1, 2, 50],
            [2, "discard", 1, 3, 50],
          ]),
    ]);
    expect(r.N).toEqual(kong ? [300, -100, -100, -100] : [300, -200, -50, -50]);
  },
);

it.each(["余席全退", "墙尽"] as const)(
  "M2-G2 S02 %s与离席同刻，逐笔复核原杠、退税、花猪与查叫",
  (reason) => {
    let t = supplementThenSix("378789abcghiee", "coins");
    const before = engine.project(t, null);
    t = submit(t, 0, hu);
    expect(engine.project(t, null)).toEqual(before);
    t = required(engine.leave(t, [0, 1], ctx(t.now))?.state);
    expect(engine.project(t, null)).toEqual(before);
    const exhausted = reason === "墙尽";
    if (exhausted) {
      t = tick(t);
      for (let draws = t.wall.length; draws > 0; draws--) t = tick(tick(t));
      expect(t.wall).toHaveLength(0);
      t = tick(t);
    } else expect(t.wall.length).toBeGreaterThan(0);
    const r = closeOnce(t, [2, 3]);
    expect(r.mode).toBe("coins");
    expect(r.reason).toBe(exhausted ? "dry" : "abandoned");
    expect(r.classes).toEqual({ 1: "cold", 2: 4, 3: "pig" });
    expect(r.players.map((p) => p.forfeit)).toEqual([false, true, !exhausted, !exhausted]);
    // 按 DABC 排座，D 虽已胡仍收回此前的杠款，但不参与查叫。
    expect(
      r.transfers.map((e) => [e.event, e.reason, e.from, e.to, e.amount, e.original ?? null]),
    ).toEqual([
      [1, "added", 0, 1, 50, null],
      [1, "added", 2, 1, 50, null],
      [1, "added", 3, 1, 50, null],
      [2, "discard", 2, 0, 50, null],
      [3, "refund", 1, 0, 50, 1],
      [3, "refund", 1, 2, 50, 1],
      [3, "refund", 1, 3, 50, 1],
      [4, "pig", 3, 0, 400, null],
      [4, "pig", 3, 1, 400, null],
      [4, "pig", 3, 2, 400, null],
      [5, "ready", 1, 2, 200, null],
    ]);
    expect(r.N).toEqual([450, 200, 550, -1200]);
  },
);

function reconnect(t: SichuanState) {
  return engine.restore(JSON.parse(JSON.stringify(engine.snapshot(t))));
}

function checkSpectator(t: SichuanState) {
  const view = engine.project(t, null);
  expect(view.mine).toBeNull();
  for (const field of ["exchange", "sent", "received", "passed", "locked", "responses"]) {
    expect(view).not.toHaveProperty(field);
    for (const hand of view.hands) expect(hand).not.toHaveProperty(field);
  }
  return view;
}

it("M2-R 同窗恢复保留本人换牌与过胡锁，响应锁随收窗清除，过胡锁等本人摸牌才清除", () => {
  const original = supplementThenSix("345789abcghiee");
  const timer = required(engine.timer(original) ?? undefined);
  const before = checkSpectator(original);
  const exchange = { sent: [37, 41, 45], received: [8, 12, 16] };
  const pass: SichuanAction = { kind: "respond", choice: { kind: "pass" } };
  let t = reconnect(original);
  expect(engine.timer(t)).toStrictEqual(timer);
  expect(before).toMatchObject({ direction: 1, offer: { source: 2, face: 5 } });
  // 顺换时仅相邻席知道与自己有关的那一组，隔席的两组均独立。
  expect(engine.project(t, 1).mine?.received).toEqual(exchange.sent);
  expect(engine.project(t, 3).mine?.sent).toEqual(exchange.received);
  expect(engine.project(t, 2).mine).toMatchObject({ sent: [72, 73, 74], received: [1, 2, 3] });
  expect(engine.project(t, 0)).toStrictEqual(engine.project(original, 0));
  expect(engine.project(t, 0).mine).toMatchObject({
    ...exchange,
    passed: true,
    locked: null,
    responses: [],
  });
  expect(engine.reduce(t, cmd(t, 0, hu), ctx(timer.deadline - 2))).toBeNull();

  const request = cmd(t, 0, pass);
  expect(engine.reduce(t, request, ctx(timer.deadline - 2))).toBeNull();
  t = reconnect(t);
  expect(engine.timer(t)).toStrictEqual(timer);
  expect(engine.project(t, 0).mine).toMatchObject({
    ...exchange,
    passed: true,
    locked: null,
    responses: [],
  });
  expect(engine.project(t, null)).toStrictEqual(before);
  for (const seat of [1, 2, 3] as const) {
    expect(engine.project(t, seat)).toStrictEqual(engine.project(original, seat));
  }
  const late = ctx(timer.deadline - 1);
  expect(engine.reduce(t, request, late)).toBeNull();
  expect(engine.reduce(t, cmd(t, 0, pass), late)).toBeNull();
  expect(engine.timeout(t, timer, late)).toBeNull();

  t = tick(t);
  expect(engine.project(t, null).actor).toBe(3);
  expect(engine.project(t, 0).mine).toMatchObject({ ...exchange, passed: true });
  t = tick(t);
  expect(engine.project(t, 0).mine).toMatchObject({ ...exchange, passed: true, locked: null });
  t = tick(t);
  expect(engine.project(t, null).actor).toBe(0);
  expect(engine.project(t, 0).mine).toMatchObject({ ...exchange, passed: false });
});

it.each([2, 3] as const)("M2-R 第二批双响由 %i 席先锁，首胡席恢复前后只见公开批次", (first) => {
  const second = first === 2 ? 3 : 2;
  let t = secondWinWindow(true);
  const before = checkSpectator(t);
  const timer = required(engine.timer(t) ?? undefined);
  expect(before.batches.map((b) => b.wins.map((w) => w.seat))).toEqual([[0]]);
  expect(before.hands[1].melds).toStrictEqual([{ kind: "concealedKong" }]);
  expect(engine.project(t, 0)).toStrictEqual(before);
  const pending = engine.project(t, second);
  expect(pending.mine).toMatchObject({
    locked: null,
    responses: expect.arrayContaining([{ kind: "win" }]),
  });

  t = reconnect(submit(t, first, hu));
  expect(engine.project(t, first).mine).toMatchObject({ locked: { kind: "win" }, responses: [] });
  expect(engine.project(t, second)).toStrictEqual(pending);
  expect(engine.project(t, 0)).toStrictEqual(before);
  expect(engine.project(t, null)).toStrictEqual(before);
  expect(engine.reduce(t, cmd(t, 0, hu), ctx(t.now))).toBeNull();

  t = reconnect(submit(t, second, hu));
  expect(engine.timer(t)).toStrictEqual({ ...timer, deadline: t.now + 600 });
  expect(engine.timeout(t, timer, ctx(timer.deadline))).toBeNull();
  expect(engine.project(t, 0)).toStrictEqual(before);
  expect(engine.project(t, null)).toStrictEqual(before);
  expect(engine.timeout(t, timer, ctx(timer.deadline - 1))).toBeNull();
  const done = tick(t);
  const after = checkSpectator(done);
  expect(after).toMatchObject({ phase: "end", version: before.version + 1 });
  expect(after.hands[1].melds).toStrictEqual([{ kind: "concealedKong" }]);
  expect(after.batches.map((b) => b.wins.map((w) => w.seat))).toEqual([[0], [2, 3]]);
  const restored = reconnect(done);
  for (const seat of [0, 2, 3, null] as const) {
    expect(engine.project(done, seat)).toStrictEqual(after);
    expect(engine.project(restored, seat)).toStrictEqual(after);
  }
});

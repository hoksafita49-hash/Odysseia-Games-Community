import { standardEngine as e, type Seat } from "@odysseia/mahjong";
import { expect, it } from "vitest";
import {
  B,
  C,
  clock,
  discard,
  double,
  fixture,
  play,
  respond,
  restore,
  send,
  tick,
} from "./fixture.js";

it.each(["free", "coins"] as const)("M02、F01、T02、T05 同窗双响，%s 只报权重", (mode) => {
  for (const order of [
    [1, 2],
    [2, 1],
  ] as const) {
    const s = double(mode);
    const publicBefore = e.project(s, null);
    const afterPong = respond(s, 3, "pong");
    let locked = afterPong;
    for (const seat of order)
      locked = respond(locked, seat, "win", locked.now + 1, seat === 1 ? [1] : []);
    expect(e.project(locked, null)).toEqual(publicBefore);
    expect(e.project(locked, 0)).toEqual(e.project(s, 0));
    expect(e.project(locked, 1).mine).toBeNull();
    expect(e.project(restore(locked), 2).mine?.locked).toEqual({ kind: "win" });
    expect(locked.table.phase).toMatchObject({ window: { choices: { 1: { kind: "win" } } } });
    expect(send(locked, 2, { kind: "respond", choice: { kind: "win" } })).toBeNull();
    const timer = e.timer(s);
    if (!timer) throw Error();
    expect(e.timeout(locked, timer, clock(timer.deadline - 1))).toBeNull();
    const done = tick(restore(locked));
    expect(e.finish(done)).toMatchObject({
      reason: "win",
      winners: [1, 2],
      mode,
      theory: {
        numerators: [-5, 1, 4, 0],
        denominator: 1,
        unit: "weight",
        transfers: [
          { from: 0, to: 1, weight: 1 },
          { from: 0, to: 2, weight: 4 },
        ],
      },
    });
    expect(e.finish(done)?.stats[1]).toMatchObject({ won: true, left: true, forfeited: false });
    expect(done.table.hands[3]).toEqual(s.table.hands[3]);
    expect(e.timeout(done, timer, clock(timer.deadline))).toBeNull();
    expect(e.finish(restore(done))).toEqual(e.finish(done));
  }
});
it("T04 先退或踩截止都不能胡，同窗其他人仍计胜", () => {
  const s = double();
  const left = e.leave(s, [1], clock(2))?.state;
  if (!left) throw Error();
  expect(e.project(left, null)).toEqual(e.project(s, null));
  for (const state of [s, left]) {
    const c = respond(state, 2, "win");
    expect(
      send(c, 1, { kind: "respond", choice: { kind: "win" } }, state === s ? 6001 : 5),
    ).toBeNull();
    expect(e.finish(tick(c))?.theory.numerators).toEqual([-4, 0, 4, 0]);
  }
});
it("M05 逻辑时间暂停十秒，重放不重开窗，不丢已锁胡", () => {
  const s = respond(double(), 1, "win", 1001);
  const left = e.leave(s, [1], clock(2001))?.state;
  if (!left) throw Error();
  const resumed = restore(left);
  expect(e.timer(resumed)?.deadline).toBe(6001);
  const c = respond(resumed, 2, "win", 14501 - 10000);
  const d = respond(c, 3, "pong", 15001 - 10000);
  expect(e.finish(tick(d))?.theory.numerators).toEqual([-5, 1, 4, 0]);
});
it("M01 胡优先于碰吃，碰压吃，落选者不扣牌，只有下家能吃", () => {
  const s = discard(fixture([[2], [0, 1], [2, 2], B]), 0, 2);
  const chi = respond(s, 1, "chi");
  const pong = respond(chi, 2, "pong");
  const win = respond(pong, 3, "win");
  expect(e.finish(tick(win))?.theory.numerators).toEqual([-1, 0, 0, 1]);
  const claimed = tick(pong);
  expect(claimed.table.hands[1]).toEqual(s.table.hands[1]);
  expect(claimed.table.river[0]?.takenBy).toBe(2);
  expect(claimed.table.wall).toEqual(s.table.wall);
  expect(send(claimed, 2, { kind: "self" })).toBeNull();
  const onlyChi = tick(chi);
  expect(onlyChi.table.hands[1].melds[0]?.kind).toBe("chi");
  expect(e.project(onlyChi, 1).mine?.actions.every((a) => a.kind === "discard")).toBe(true);
  const discarded = tick(onlyChi);
  const sorted = [...onlyChi.table.hands[1].concealed].sort(
    (a, b) => Math.floor(a / 4) - Math.floor(b / 4),
  );
  expect(discarded.table.river.at(-1)?.tile).toEqual(sorted[0]);
  expect(send(s, 2, { kind: "respond", choice: { kind: "chi", tiles: [0, 4] } })).toBeNull();
});
it("公开投影不随对手暗牌和响应改变，改投影不改局面", () => {
  const a = fixture([[2], B, C, [2, 2]]);
  const b = structuredClone(a);
  const tile = b.table.hands[2].concealed[0] as number;
  b.table.hands[2].concealed = b.table.hands[2].concealed.with(0, b.table.wall[0] as number);
  b.table.wall[0] = tile;
  for (const viewer of [null, 0, 1, 3] as const)
    expect(e.project(a, viewer)).toEqual(e.project(b, viewer));
  const view = e.project(a, 1);
  if (!view.mine) throw Error();
  view.mine.hand.concealed = [];
  expect(a.table.hands[1].concealed).toHaveLength(13);
  expect(e.project(a, null).mine).toBeNull();
  expect(() => e.project(a, 4 as Seat)).toThrow();
});
it("全体离席仍等已锁响应，空窗到点封为异常荒牌", () => {
  for (const withWin of [true, false]) {
    const s = withWin ? respond(double(), 1, "win") : double();
    const left = e.leave(s, [0, 1, 2, 3], clock(5))?.state;
    if (!left) throw Error();
    expect(e.finish(left)).toBeNull();
    const result = e.finish(tick(left));
    expect(result?.reason).toBe(withWin ? "win" : "abandoned");
    expect(result?.winners).toEqual(withWin ? [1] : []);
  }
});
it("庄家自摸、再开局独立重置，免费模式只交理论值", () => {
  const s = fixture([[0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6]], {}, { mode: "free" });
  const done = play(s, 0, { kind: "self" });
  expect(e.finish(done)?.theory.numerators).toEqual([96, -32, -32, -32]);
  expect(e.timer(done)).toBeNull();
  const fresh = fixture([], {}, { gameId: "另局" });
  expect(fresh.version).toBe(1);
  expect(fresh.table.river).toEqual([]);
  expect(e.finish(fresh)).toBeNull();
  expect(e.finish(s)).toBeNull();
});

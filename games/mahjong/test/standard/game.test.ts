import { standardEngine as e, faceOf, type StandardState } from "@odysseia/mahjong";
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

function added() {
  const start = fixture([[2], [2, 2, 27], B, C], { 56: 2 });
  const open = discard(start, 0, 2);
  const claimed = tick(respond(open, 1, "pong"));
  let s = tick(discard(claimed, 1, 27));
  for (let i = 0; i < 3; i++) s = tick(tick(s));
  const fourth = s.table.wall.length;
  expect(fourth).toBe(79);
  const choice = e.project(s, 1).mine?.actions.find((a) => a.kind === "addedKong");
  if (!choice) throw Error();
  return play(s, 1, choice);
}
it("抢补杠双响共用一个实体，原碰不动，不记杠上炮、不补牌", () => {
  const s = added();
  expect(e.project(s, null).phase).toEqual({ kind: "rob", seat: 1, face: 2 });
  expect(e.project(s, 2).mine?.actions).toEqual([
    { kind: "respond", choice: { kind: "pass" } },
    { kind: "respond", choice: { kind: "win" } },
  ]);
  const done = tick(respond(respond(s, 3, "win"), 2, "win"));
  expect(done.table.wall).toEqual(s.table.wall);
  expect(done.table.hands[1].melds[0]?.kind).toBe("pong");
  expect(e.finish(done)?.theory).toMatchObject({
    numerators: [0, -10, 2, 8],
    wins: [
      { source: "rob", total: 1 },
      { source: "rob", total: 3 },
    ],
  });
  expect(restore(done)).toEqual(done);
});
it("无人抢杠到点才完成，直杠也只补墙尾一张", () => {
  const w = added();
  const a = tick(w);
  expect(a.table.hands[1].melds[0]?.kind).toBe("addedKong");
  expect(a.table.phase).toMatchObject({
    kind: "turn",
    seat: 1,
    drawn: w.table.wall.at(-1),
    kong: true,
  });
  const s = discard(fixture([[2], [2, 2, 2]]), 0, 2);
  const kong = tick(respond(s, 1, "openKong"));
  expect(kong.table.phase).toMatchObject({ drawn: s.table.wall.at(-1), kong: true });
  expect(kong.table.hands[1].melds[0]?.kind).toBe("openKong");
  expect(kong.table.wall.length).toBe(82);
});
it("暗杠隐藏牌面，连杠后只能打最新补牌或合法行动", () => {
  const s = fixture([[0, 0, 0, 0, 1, 1, 1, 1]]);
  const one = play(s, 0, { kind: "concealedKong", tile: 0 });
  expect(e.project(one, 1).players[0].melds).toEqual([{ kind: "concealedKong" }]);
  expect(e.project(one, 0).mine?.hand.melds[0]?.tiles).toEqual([0, 1, 2, 3]);
  const two = play(one, 0, { kind: "concealedKong", tile: 4 });
  expect(two.table.wall.length).toBe(81);
  expect(tick(two).table.river.at(-1)?.tile).toBe(s.table.wall.at(-2));
  expect(send(two, 0, { kind: "discard", tile: 4 })).toBeNull();
});

function runToLast(s: StandardState) {
  for (let i = 0; i < 83; i++) {
    const wait = tick(s);
    expect(wait.table.river.at(-1)?.tile).toBe(e.project(s, (i % 4) as 0 | 1 | 2 | 3).mine?.drawn);
    s = tick(wait);
  }
  return s;
}
it("M03 完整摸打至最后一摸，清七对海底自摸每家付 32", () => {
  const s = runToLast(fixture([[], [], [], [0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6]], { 135: 6 }));
  expect(s.table.wall).toHaveLength(0);
  const done = play(s, 3, { kind: "self" });
  expect(e.finish(done)?.theory).toMatchObject({
    numerators: [-32, -32, -32, 96],
    wins: [{ total: 6, capped: 5, last: true }],
  });
  expect(e.finish(restore(done))).toEqual(e.finish(done));
});
it("M04 墙尽仍开弃牌窗，仅胡或过，流局全零、迟到拒绝，重放一致", () => {
  const s = runToLast(fixture([[], B, [2, 2], []], { 135: 2 }));
  expect(
    e.project(s, 3).mine?.actions.every((a) => a.kind === "self" || a.kind === "discard"),
  ).toBe(true);
  const w = tick(s);
  expect(e.project(w, 2).mine?.actions).toEqual([{ kind: "respond", choice: { kind: "pass" } }]);
  expect(send(w, 1, { kind: "respond", choice: { kind: "win" } }, w.table.deadline)).toBeNull();
  expect(e.finish(tick(respond(w, 1, "win")))?.theory.numerators).toEqual([0, 2, 0, -2]);
  const done = tick(w);
  expect(e.finish(done)).toMatchObject({
    reason: "draw",
    winners: [],
    theory: { numerators: [0, 0, 0, 0] },
  });
  expect(done.table.river).toHaveLength(84);
  expect(restore(done)).toEqual(done);
});
it("剩最后一张仍可暗杠，尾补自摸叠杠上花与海底", () => {
  const hand = [27, 27, 27, 27, 0, 1, 2, 9, 10, 11, 18, 19, 20];
  let s = fixture([[], [], hand], { 134: 31, 135: 31 });
  for (let i = 0; i < 82; i++) s = tick(tick(s));
  const tile = s.table.hands[2].concealed.find((t) => faceOf(t) === 27);
  if (tile === undefined) throw Error();
  const kong = play(s, 2, { kind: "concealedKong", tile });
  expect(kong.table.wall.length).toBe(0);
  const win = play(kong, 2, { kind: "self" });
  expect(e.finish(win)?.theory).toMatchObject({
    numerators: [-8, -8, 24, -8],
    wins: [{ fan: { 普通: 0, 海底: 1, 自摸: 1, 杠上花: 1 } }],
  });
});
it.each([
  ["standard", 15000, 6000],
  ["relaxed", 30000, 12000],
  ["control4", 15000, 4000],
] as const)("计时 %s，旧包、重复、跨局、越权和非法手牌无副作用", (timing, turn, window) => {
  const s = fixture([], {}, { timing });
  expect(s.table.deadline).toBe(turn);
  const before = structuredClone(s);
  const tile = s.table.hands[0].concealed[0] as number;
  const action = { kind: "discard", tile } as const;
  expect(send(s, 1, action)).toBeNull();
  expect(send(s, 0, { kind: "discard", tile: 136 })).toBeNull();
  expect(send(s, 0, action, turn)).toBeNull();
  const command = {
    action,
    seat: 0,
    actionId: "动作",
    gameId: "试桌",
    expectedVersion: 1,
  } as const;
  expect(e.reduce(s, { ...command, gameId: "另局" }, clock(1))).toBeNull();
  expect(e.reduce(s, { ...command, expectedVersion: 0 }, clock(1))).toBeNull();
  expect(s).toEqual(before);
  const w = e.reduce(s, command, clock(1))?.state;
  if (!w) throw Error();
  expect(e.reduce(w, command, clock(1))).toBeNull();
  expect(w.table.deadline).toBe(window + 1);
  const timer = e.timer(s);
  if (!timer) throw Error();
  expect(e.timeout(w, timer, clock(turn))).toBeNull();
  expect(e.timeout(s, { ...timer, windowId: "旧局" }, clock(turn))).toBeNull();
  const next = tick(w);
  const own = next.table.hands[1].concealed[0] as number;
  expect(send(next, 1, { kind: "discard", tile: own })).not.toBeNull();
});
it("快照拒绝错版本、实体重复、非法重放及多次响应", () => {
  const s = respond(double(), 1, "win");
  const snapshot = e.snapshot(s);
  expect(() => e.restore({ ...snapshot, eventSeq: 0 })).toThrow();
  snapshot.data.seed.wall[1] = snapshot.data.seed.wall[0] as number;
  expect(() => e.restore(snapshot)).toThrow();
  const forged = e.snapshot(s);
  forged.data.steps.push(
    structuredClone(forged.data.steps[1] as (typeof forged.data.steps)[number]),
  );
  forged.stateVersion++;
  forged.eventSeq++;
  expect(() => e.restore(forged)).toThrow();
  expect(restore(s)).toEqual(s);
});

import { standardEngine as e, type Seat, standardVersion } from "@odysseia/mahjong";
import { expect, it } from "vitest";
import { B, clock, discard, double, fixture, play, respond, send, tick } from "./fixture.js";

it("P1 离席后恢复与终局投影均不补发手牌和私有响应", () => {
  const state = respond(double(), 1, "win", 2, [1]);
  const recovered = e.restore(e.snapshot(state));
  expect(e.project(recovered, 1)).toEqual(e.project(recovered, null));
  const done = tick(recovered);
  for (const viewer of [0, 1, 2, 3] as const)
    expect(e.project(done, viewer)).toEqual(e.project(done, null));
});
it("P1 已弃权玩家的后续摸牌不可恢复", () => {
  const s = e.leave(double(), [1], clock(2))?.state;
  if (!s) throw Error();
  const t = tick(s);
  expect(t.table.hands[1].concealed).toHaveLength(14);
  expect(e.project(t, 1)).toEqual(e.project(t, null));
});
it("仅公开输入白名单，拒绝将多余开局字段带入视图和结果", () => {
  const extra = { mode: "free" as const, privateMarker: "内部夹具" };
  const s = fixture([], {}, extra);
  expect(e.project(s, null)).not.toHaveProperty("privateMarker");
  const done = e.leave(s, [0, 1, 2, 3], clock(1));
  if (!done) throw Error();
  expect(e.finish(done.state)).not.toHaveProperty("privateMarker");
});
it("非法输入在抽随机前拒绝", () => {
  let calls = 0;
  expect(() =>
    e.init(
      { gameId: "", ruleVersion: standardVersion, mode: "free", timing: "standard" },
      {
        now: 0,
        random() {
          calls++;
          return 0;
        },
      },
    ),
  ).toThrow();
  expect(calls).toBe(0);
});
it("正常自摸同刻离席不追判已成终局的其他席弃负", () => {
  const s = fixture([[0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6]]);
  const done = play(s, 0, { kind: "self" }, 1, [1]);
  expect(e.finish(done)?.stats[1].forfeited).toBe(false);
});
it("关窗时同刻离席不能推翻已锁胡或改写其他人统计", () => {
  const s = respond(double(), 1, "win");
  const done = tick(s, [1, 2]);
  expect(e.finish(done)?.winners).toEqual([1]);
  expect(e.finish(done)?.stats[2].forfeited).toBe(false);
});
it("锁碰离席后照常碰，随后按固定规则弃牌且本人不可再操作", () => {
  const s = discard(fixture([[2], [2, 2], B]), 0, 2);
  const locked = respond(s, 1, "pong", 2, [1]);
  const turn = tick(locked);
  expect(turn.table.hands[1].melds[0]?.kind).toBe("pong");
  expect(e.project(turn, 1)).toEqual(e.project(turn, null));
  expect(
    send(turn, 1, { kind: "discard", tile: turn.table.hands[1].concealed[0] as number }),
  ).toBeNull();
  expect(tick(turn).table.river.at(-1)?.seat).toBe(1);
});
it("杠上炮仅紧接补牌后的第一弃，过胡后不锁", () => {
  const s = fixture([[27, 27, 27, 27, 2], B], { 135: 2 });
  const kong = play(s, 0, { kind: "concealedKong", tile: 108 });
  const w = tick(kong);
  expect(e.finish(tick(respond(w, 1, "win")))?.theory.wins[0]?.fan).toEqual({ 普通: 0, 杠上炮: 1 });
  let turn = tick(respond(w, 1, "pass"));
  for (let i = 0; i < 3; i++) turn = tick(tick(turn));
  const normal = discard(turn, 0, 2);
  expect(e.finish(tick(respond(normal, 1, "win")))?.theory.wins[0]?.fan).toEqual({ 普通: 0 });
});
it("全程同号异内容和重复用牌均拒绝，席位间动作号相互独立", () => {
  const s = double();
  const respondAs = (seat: Seat, kind: "pass" | "win") => ({
    gameId: "试桌",
    actionId: "重复",
    expectedVersion: 2,
    seat,
    action: { kind: "respond" as const, choice: { kind } },
  });
  const a = e.reduce(s, respondAs(1, "win"), clock(2));
  if (!a) throw Error();
  expect(e.reduce(a.state, respondAs(1, "pass"), clock(3))).toBeNull();
  expect(e.reduce(a.state, respondAs(2, "win"), clock(3))).not.toBeNull();
  const mine = e.project(s, 3).mine?.hand.concealed[0] as number;
  expect(send(s, 3, { kind: "respond", choice: { kind: "pong", tiles: [mine, mine] } })).toBeNull();
});

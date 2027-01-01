import { expect, it } from "vitest";
import { countUnplayed } from "../src/doudizhu-v2-count.js";
import { countVisible } from "../src/mahjong-visible.js";
import { countSichuan } from "../src/sichuan-visible.js";
import type { DView, MahjongView } from "../src/table-views.js";
import { d1Pair } from "./state-d1.js";
import { m1Pair } from "./state-m1.js";
import { m2Pair } from "./state-m2.js";

function sameTurn(left: DView | MahjongView, right: DView | MahjongView) {
  expect(left.gameId).toBe(right.gameId);
  expect(left.version).toBe(right.version);
  expect(left.seconds).toBe(right.seconds);
  expect(left.seconds).toBeGreaterThan(5);
  expect(left.actor).toBe(right.actor);
  expect(left.counts).toEqual(right.counts);
  expect(left.viewerSeat).not.toBe(right.viewerSeat);
  const hand = (view: DView | MahjongView) =>
    ("self" in view ? view.self?.hand : view.mine?.hand.concealed) ?? [];
  const a = hand(left);
  const b = hand(right);
  expect(a.length).toBeGreaterThan(0);
  expect(b.length).toBeGreaterThan(0);
  expect(new Set([...a, ...b]).size).toBe(a.length + b.length);
}

it("地主与农民在同一首出窗分别扣除本人手牌", () => {
  const [owner, peer] = d1Pair();
  sameTurn(owner, peer);
  expect(owner.viewerSeat).toBe(owner.landlord);
  expect(peer.viewerSeat).not.toBe(peer.landlord);
  expect(owner.phase).toBe("play");
  expect(peer.phase).toBe("play");
  expect(owner.played).toEqual([]);
  expect(peer.played).toEqual([]);
  expect(countUnplayed(owner)?.reduce((a, b) => a + b, 0)).toBe(34);
  expect(countUnplayed(peer)?.reduce((a, b) => a + b, 0)).toBe(37);
});

it("大众碰牌双方看到同一组二万，原弃牌不重复计算", () => {
  const [caller, discarder] = m1Pair();
  sameTurn(caller, discarder);
  expect([caller.viewerSeat, discarder.viewerSeat]).toEqual([1, 0]);
  expect(caller.river).toEqual(discarder.river);
  expect(caller.river[0]?.takenBy).toBe(1);
  const expected = Array(34).fill(0);
  expected[1] = 3;
  expect(countVisible(caller)).toEqual(expected);
  expect(countVisible(discarder)).toEqual(expected);
});

it("四川首胡后两个在局席公开已见相同，仍能分别使用记牌器", () => {
  const [first, second] = m2Pair();
  sameTurn(first, second);
  expect([first.viewerSeat, second.viewerSeat]).toEqual([0, 1]);
  expect(first.batches?.[0]?.wins.map((win) => win.seat)).toEqual([2]);
  expect(first.batches).toEqual(second.batches);
  const expected = Array(27).fill(0);
  expected[0] = 3;
  expected[12] = 1;
  expect(countSichuan(first)).toEqual(expected);
  expect(countSichuan(second)).toEqual(expected);
});

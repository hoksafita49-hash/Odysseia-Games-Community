import assert from "node:assert/strict";
import { test } from "vitest";
import {
  type SichuanDry as Dry,
  type SichuanFact as Fact,
  settleSichuan as settle,
} from "../src/sichuan/index.js";

const seats = [0, 1, 2, 3];
test("S01 双响后只向仍在打的座位收自摸款", () => {
  const result = settle(seats, [
    { kind: "concealed", seat: 0 },
    {
      kind: "discard",
      seat: 0,
      wins: [
        { seat: 1, weight: 1 },
        { seat: 2, weight: 2 },
      ],
    },
    { kind: "self", seat: 3, wins: [{ seat: 3, weight: 2 }] },
  ]);
  assert.deepEqual(result.N, [50, -50, 0, 0]);
  assert.equal(result.transfers.length, 6);
});
test("S02 原杠三笔退税含已胡席，荒牌小计不二次累加", () => {
  const facts: Fact<number>[] = [
    { kind: "added", seat: 0 },
    { kind: "discard", seat: 1, wins: [{ seat: 3, weight: 1 }] },
  ];
  const dry = new Map<number, Dry>([
    [0, "cold"],
    [1, 4],
    [2, "pig"],
  ]);
  const result = settle(seats, facts, dry);
  assert.deepEqual(result.N, [200, 550, -1200, 450]);
  assert.deepEqual(
    result.transfers
      .filter((e) => e.reason === "refund")
      .map((e) => [e.original, e.from, e.to, e.amount]),
    [
      [1, 0, 1, 50],
      [1, 0, 2, 50],
      [1, 0, 3, 50],
    ],
  );
  assert.deepEqual(settle(seats, facts, dry), result);
});
test("S03 三家抢杠，未成立的补杠没有收入", () => {
  assert.deepEqual(
    settle(seats, [{ kind: "rob", seat: 0, wins: [1, 2, 3].map((seat) => ({ seat, weight: 2 })) }])
      .N,
    [-300, 100, 100, 100],
  );
});

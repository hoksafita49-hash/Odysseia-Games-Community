import { expect, it } from "vitest";
import { MemoryLedger, projectResult } from "../src/index.js";

import { d1, m2 } from "./fixtures.js";

const now = () => Date.UTC(2026, 11, 19);
const accounts = ["a", "b", "c", "d"];
function ready() {
  const ledger = new MemoryLedger(now);
  for (const [i, account] of accounts.entries())
    ledger.post({ kind: "register", account, discordId: String(i + 100) });
  return ledger;
}
function opening(game: "D1" | "M2") {
  return {
    kind: "freeze",
    mode: "coins",
    visibility: "private",
    match: "sample",
    risk: 1600n,
    game,
    rules: game === "D1" ? "D1-R0.3" : "M2-R0.3",
    seats: accounts.slice(0, game === "D1" ? 3 : 4),
  } as const;
}
it.each(["D1", "M2"] as const)("%s 规则原值可冻结，游戏和版本必须匹配", (game) => {
  const ledger = ready();
  const open = opening(game);
  for (const rules of ["v1", "unknown", game === "D1" ? "M2-R0.3" : "D1-R0.3", `${open.rules}.1`])
    expect(() => ledger.post({ ...open, rules })).toThrow();
  expect(ledger.post(open).entries).toHaveLength(open.seats.length);
});
it.each(["D1", "M2"] as const)("%s 真实版本的冻结与恢复", (game) => {
  const ledger = ready(),
    open = opening(game);
  ledger.post(open);
  const replay = MemoryLedger.restore(ledger.audit());
  expect(replay.balance("a").frozen).toBe(1600n);
});

it.each(["D1", "M2"] as const)("%s 按实际付款边计价一次，错版拒绝，恢复沿用原单位", (game) => {
  const ledger = ready();
  const theory = game === "D1" ? d1 : m2;
  const open = { ...opening(game), match: theory.gameId };
  const close = {
    kind: "settle",
    match: open.match,
    rules: open.rules,
    seats: open.seats,
    theory,
    evidence: "end",
  } as const;
  ledger.post(open);
  expect(() => ledger.post({ ...close, rules: "other" })).toThrow();
  expect(() => ledger.post({ ...close, theory: { ...theory, gameId: "another" } })).toThrow();
  expect(() =>
    ledger.post({ ...close, theory: { numerators: [0n, 0n, 0n], denominator: 1n } }),
  ).toThrow();
  const before = ledger.audit();
  const receipt = ledger.post(close);
  expect(receipt.settlement?.net).toEqual(
    game === "D1" ? [1200n, -800n, -400n] : [200n, 550n, -1200n, 450n],
  );
  expect(MemoryLedger.restore(before, now).post(close)).toEqual(receipt);
  expect(MemoryLedger.restore(ledger.audit()).post(close)).toEqual(receipt);
  expect(ledger.reconcile().frozen).toBe(0n);
});

it("斗地主拒绝二次计价、错单位、错位、重复边及非规范数字", () => {
  const ledger = ready(),
    open = { ...opening("D1"), match: d1.gameId };
  ledger.post(open);
  for (const bad of [
    { ...d1, netNumerators: ["1200", "-800", "-400"] },
    { ...d1, netNumerators: ["024", "-16", "-8"] },
    { ...d1, denominator: "2" },
    { ...d1, seatOrder: [1, 0, 2] },
    { ...d1, edges: [d1.edges[0], d1.edges[0]], netNumerators: ["32", "-32", "0"] },
    {
      ...d1,
      netNumerators: ["8", "-16", "8"],
      edges: [d1.edges[0], { ...d1.edges[1], from: 0, to: 2 }],
    },
    { ...d1, ruleVersion: "D1-R0.4" },
    { ...d1, mode: "free" },
  ]) {
    expect(() =>
      ledger.post({
        kind: "settle",
        match: open.match,
        seats: open.seats,
        rules: open.rules,
        evidence: "end",
        theory: bad,
      }),
    ).toThrow();
  }
  expect(() => projectResult({ ...d1, mode: "free" })).toThrow();
  // @ts-expect-error 单个字符串不能被展开成全零向量。
  expect(() => projectResult({ ...d1, netNumerators: "000" })).toThrow();
  const untagged = { ...d1, amountKind: "coins" };
  // @ts-expect-error 运行时也要拒绝已折单位冒充引擎权重。
  expect(() => projectResult(untagged)).toThrow();
  expect(ledger.balance("a").frozen).toBe(1600n);
});

it("四川麻将以已折金额对账，拒绝权重冒充金额、单位污染和不安全整数", () => {
  const ledger = ready(),
    open = { ...opening("M2"), match: m2.gameId };
  ledger.post(open);
  for (const bad of [
    { ...m2, N: m2.N.map((n) => n * 50) },
    { ...m2, N: m2.N.map((n) => n / 50) },
    { ...m2, d: 50 },
    { ...m2, seats: [1, 0, 2, 3] },
    { ...m2, transfers: m2.transfers.map((e) => ({ ...e, amount: e.amount * 50 })) },
    { ...m2, transfers: m2.transfers.map((e) => ({ ...e, amount: 2 ** 54 })) },
    { ...m2, mode: "free" },
  ]) {
    expect(() =>
      ledger.post({
        kind: "settle",
        match: open.match,
        seats: open.seats,
        rules: open.rules,
        evidence: "end",
        theory: bad,
      }),
    ).toThrow();
  }
  const tagged = { ...m2, amountKind: "weight" };
  expect(() => projectResult(tagged)).toThrow();
  expect(ledger.balance("a").frozen).toBe(1600n);
});
it("只提取计价数据，不把原始手牌或回放写入钱包", () => {
  const raw = { ...d1, history: ["模拟手牌"] };
  expect(projectResult(raw)).toEqual(d1);
  const { amountKind: unit, ...original } = m2;
  expect(unit).toBe("coins");
  expect(projectResult(original)).toEqual(m2);
});

it("四川麻将显式单位只能为 amount，已有 coins 投影也不能覆盖错误标签", () => {
  const { amountKind, ...original } = m2;
  for (const unit of ["weight", "coins", "AMOUNT", "", null, undefined, 50]) {
    const raw = { ...original, unit };
    expect(() => projectResult(raw)).toThrow("不支持的金额来源");
    const conflicting = { ...raw, amountKind };
    expect(() => projectResult(conflicting)).toThrow("不支持的金额来源");
  }
});

it("四川麻将新旧终局生成同一份金额投影，免费拒绝，重放不重复计价", () => {
  const { amountKind, ...original } = m2;
  const tagged = { ...original, unit: "amount" } as const;
  const free = { ...tagged, mode: "free" };
  expect(() => projectResult(free)).toThrow("不支持的金额来源");
  const theory = projectResult(tagged);
  expect(theory).toEqual(m2);
  expect(theory.amountKind).toBe(amountKind);
  const ledger = ready();
  const open = { ...opening("M2"), match: tagged.gameId };
  ledger.post(open);
  const close = {
    kind: "settle",
    match: open.match,
    rules: open.rules,
    seats: open.seats,
    theory,
    evidence: "end",
  } as const;
  const receipt = ledger.post(close);
  expect(receipt.settlement?.net).toEqual([200n, 550n, -1200n, 450n]);
  const restored = MemoryLedger.restore(ledger.audit(), now);
  expect(restored.post({ ...close, theory: projectResult(original) })).toEqual(receipt);
  expect(restored.audit()).toEqual(ledger.audit());
  expect(restored.reconcile()).toEqual({ issued: 40000n, available: 40000n, frozen: 0n });
});

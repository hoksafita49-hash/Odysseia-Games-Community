import { expect, it } from "vitest";
import { beijingDay, type Command, MemoryLedger } from "../src/index.js";

const seats = ["u1", "u2", "u3", "u4"];
const beforeMidnight = Date.UTC(2026, 11, 18, 15, 59, 59, 999);
const open = {
  kind: "freeze",
  match: "g",
  mode: "coins",
  visibility: "public",
  seats,
  game: "M1",
  rules: "v1",
  risk: 1600n,
} as const;
const finish = {
  kind: "settle",
  match: "g",
  seats,
  rules: "v1",
  evidence: "result1",
  theory: { numerators: [4800n, -1600n, -1600n, -1600n], denominator: 1n },
} as const;
const cancel = {
  kind: "refund",
  match: "g",
  operator: "owner",
  reason: "无法恢复",
  approval: "c1",
} as const;
const reverse = {
  ...cancel,
  kind: "reverse",
  approval: "c2",
  operator: "reviewer",
  reason: "经核对作废",
} as const;
function setup() {
  const clock = { now: beforeMidnight };
  const ledger = new MemoryLedger(() => clock.now, "simulation");
  for (const [i, account] of seats.entries())
    ledger.post({ kind: "register", account, discordId: String(101 + i) });
  return { ledger, clock };
}
function race(ledger: MemoryLedger, ...commands: Command[]) {
  return Promise.allSettled(commands.map((c) => Promise.resolve().then(() => ledger.post(c))));
}
it("身份一一对应，跨服、重复登录及同日多端领取只记一次", async () => {
  const { ledger, clock } = setup();
  const register = { kind: "register", account: "u1", discordId: "101" } as const;
  const day = beijingDay(clock.now);
  expect(day).toBe("2026-12-18");
  const sign = { kind: "signIn", account: "u1", day } as const;
  const results = await race(ledger, register, sign, sign, register, sign);
  expect(results.every((r) => r.status === "fulfilled")).toBe(true);
  expect(ledger.balance("u1")).toEqual({ available: 10200n, frozen: 0n });
  expect(ledger.audit()).toHaveLength(5);
  expect(() => ledger.post({ ...register, discordId: "555" })).toThrow();
  expect(() => ledger.post({ ...register, account: "u5" })).toThrow();
  clock.now++;
  expect(beijingDay(clock.now)).toBe("2026-12-19");
  ledger.post(sign);
  expect(() => ledger.post({ ...sign, account: "u2" })).toThrow();
  ledger.post({ ...sign, day: beijingDay(clock.now) });
  expect(ledger.balance("u1").available).toBe(10400n);
});
it("整桌原子冻结，未开户、重复席位、错误档位与免费模式拒绝，作废只释放一次", async () => {
  const { ledger } = setup();
  for (const bad of [
    { ...open, seats: ["u1", "u2", "u3", "missing"] },
    { ...open, seats: ["u1", "u2", "u3", "u3"] },
    { ...open, risk: 1200n },
  ]) {
    expect(() => ledger.post(bad)).toThrow();
  }
  // @ts-expect-error 非金币模式连运行时也不可进入钱包。
  expect(() => ledger.post({ ...open, mode: "free" })).toThrow();
  expect(ledger.audit()).toHaveLength(4);
  await race(ledger, open, open);
  expect(ledger.balance("u1")).toEqual({ available: 8400n, frozen: 1600n });
  expect(() => ledger.post({ ...open, match: "other" })).toThrow();
  expect(ledger.post(cancel)).toEqual(ledger.post(cancel));
  expect(ledger.balance("u1")).toEqual({ available: 10000n, frozen: 0n });
  expect(() => ledger.post(finish)).toThrow();
  expect(ledger.audit()).toHaveLength(6);
});
it("终局、退款竞争同一终态；重放原始回执，冲正按原实际到账取反", async () => {
  const { ledger } = setup();
  ledger.post(open);
  const done = await race(ledger, finish, cancel, finish);
  expect(done.map((r) => r.status)).toEqual(["fulfilled", "rejected", "fulfilled"]);
  expect(ledger.balance("u1")).toEqual({ available: 14800n, frozen: 0n });
  expect(ledger.balance("u2")).toEqual({ available: 8400n, frozen: 0n });
  expect(ledger.post(finish).entries.map((e) => e.competitive)).toEqual([
    4800n,
    -1600n,
    -1600n,
    -1600n,
  ]);
  expect(() => ledger.post({ ...finish, evidence: "conflict" })).toThrow();
  expect(ledger.post(reverse)).toEqual(ledger.post(reverse));
  expect(ledger.balance("u1").available).toBe(10000n);
  expect(ledger.audit()).toHaveLength(7);
  expect(ledger.reconcile()).toEqual({ issued: 40000n, available: 40000n, frozen: 0n });
});

function reduceTo(balance: bigint) {
  const h = setup();
  const { ledger } = h;
  for (let i = 0; i < 7; i++) {
    const match = String(i);
    ledger.post({ ...open, match, risk: i < 6 ? 1600n : 400n });
    // 使用合成净额构造门槛余额，不表示真实番型。
    const loss = i < 6 ? 1600n : 400n - balance;
    ledger.post({
      ...finish,
      match,
      theory: { numerators: [-loss, loss, 0n, 0n], denominator: 1n },
    });
  }
  expect(ledger.balance("u1").available).toBe(balance);
  return h;
}
it("救济与签到按锁内先后处理，失败不占次数，次日重新校验", () => {
  const relief = { kind: "relief", day: beijingDay(beforeMidnight), account: "u1" } as const;
  const sign = { ...relief, kind: "signIn" } as const;
  const first = reduceTo(99n).ledger;
  expect(() => first.post({ ...open, risk: 100n })).toThrow();
  const receipt = first.post(relief);
  expect(receipt.entries[0]?.delta.available).toBe(201n);
  first.post(sign);
  expect(first.post(relief)).toEqual(receipt);
  expect(first.balance("u1").available).toBe(500n);
  const second = reduceTo(99n).ledger;
  second.post(sign);
  expect(() => second.post(relief)).toThrow();
  expect(second.balance("u1").available).toBe(299n);
  const { ledger, clock } = reduceTo(100n);
  expect(() => ledger.post(relief)).toThrow();
  ledger.post({ ...open, risk: 100n });
  expect(() => ledger.post(relief)).toThrow();
  ledger.post({ ...finish, theory: { numerators: [-100n, 100n, 0n, 0n], denominator: 1n } });
  expect(ledger.balance("u1").available).toBe(0n);
  ledger.post(relief);
  ledger.post({ ...open, match: "next", risk: 300n });
  ledger.post({
    ...finish,
    match: "next",
    theory: { numerators: [-300n, 300n, 0n, 0n], denominator: 1n },
  });
  ledger.post(relief);
  expect(ledger.balance("u1").available).toBe(0n);
  clock.now++;
  ledger.post({ ...relief, day: beijingDay(clock.now) });
  expect(ledger.balance("u1").available).toBe(300n);
  expect(ledger.reconcile().issued).toBe(40600n);
});
it("签到改变报价须重新确认，开局后签到不改变已冻风险，恢复不重抽", () => {
  const { ledger, clock } = reduceTo(101n);
  const sign = { kind: "signIn", day: beijingDay(clock.now), account: "u1" } as const;
  ledger.post(sign);
  expect(() => ledger.post({ ...open, risk: 100n })).toThrow();
  const frozen = { ...open, risk: 300n } as const;
  const original = ledger.post(frozen);
  clock.now++;
  ledger.post({ ...sign, day: beijingDay(clock.now) });
  const replay = MemoryLedger.restore(ledger.audit(), () => clock.now, "simulation");
  expect(replay.post(frozen)).toEqual(original);
  expect(replay.balance("u1")).toEqual({ available: 201n, frozen: 300n });
  expect(replay.post(finish)).toEqual(ledger.post(finish));
  expect(replay.reconcile()).toEqual({ issued: 40400n, available: 40400n, frozen: 0n });
});
it("冲正余额不足时全部不动，不扣冻结，不占用确认", () => {
  const ledger = reduceTo(0n).ledger;
  // 首局 u2 获利，另开三名对手并连续输至不足。
  for (const account of ["5", "6", "7"])
    ledger.post({ kind: "register", account, discordId: account });
  const others = ["u2", "5", "6", "7"];
  for (let i = 0; i < 12; i++) {
    const match = `drain${i}`;
    ledger.post({ ...open, match, seats: others });
    ledger.post({
      ...finish,
      match,
      seats: others,
      theory: { numerators: [-1600n, 1600n, 0n, 0n], denominator: 1n },
    });
  }
  ledger.post({ ...open, match: "hold", seats: others, risk: 800n });
  const before = ledger.audit();
  expect(() => ledger.post({ ...reverse, match: "0" })).toThrow(/人工核查/);
  expect(ledger.audit()).toEqual(before);
  expect(ledger.reconcile()).toEqual({ issued: 70000n, available: 66800n, frozen: 3200n });
});
it("私房净额不进入竞争统计；冲正为原实际整数取反，修改回执不改账", () => {
  const { ledger } = setup();
  const frozen = ledger.post({ ...open, game: "B1", visibility: "private", risk: 100n });
  const settled = ledger.post({
    ...finish,
    theory: { numerators: [100n, 100n, 100n, -300n], denominator: 3n },
  });
  expect(settled.entries.map((e) => e.competitive)).toEqual([0n, 0n, 0n, 0n]);
  const reversed = ledger.post(reverse);
  expect(reversed.original).toBe(settled.id);
  expect(reversed.entries.map((e) => e.delta.available)).toEqual(
    settled.settlement?.net.map((n) => -n),
  );
  const last = ledger.audit();
  frozen.entries.length = 0;
  const row = last[0]?.entries[0];
  if (!row) throw Error("测试流水缺失");
  row.delta.available++;
  expect(() => MemoryLedger.restore(last, Date.now, "simulation")).toThrow();
  expect(ledger.balance("u1").available).toBe(10000n);
  expect(ledger.reconcile().issued).toBe(40000n);
});
it("规则、席位、分母或零和不合法均不能局部解冻", () => {
  const { ledger } = setup();
  ledger.post(open);
  for (const bad of [
    { ...finish, seats: [...seats].reverse() },
    { ...finish, rules: "v2" },
    { ...finish, theory: { ...finish.theory, denominator: 0n } },
    { ...finish, theory: { numerators: [0n, 0n, 0n, 1n], denominator: 1n } },
  ]) {
    expect(() => ledger.post(bad)).toThrow();
  }
  expect(ledger.reconcile()).toEqual({ issued: 40000n, available: 33600n, frozen: 6400n });
  ledger.post(cancel);
  ledger.post({ ...open, match: "second" });
  expect(() => ledger.post({ ...cancel, match: "second" })).toThrow();
  expect(ledger.balance("u4").frozen).toBe(1600n);
});
it("额外账户字段不能改变业务键或重复冲正", () => {
  const { ledger } = setup();
  ledger.post(open);
  ledger.post(finish);
  ledger.post(reverse);
  const malformed = { ...reverse, account: "u2", approval: "c3" };
  expect(() => ledger.post(malformed)).toThrow();
  expect(ledger.balance("u1").available).toBe(10000n);
});

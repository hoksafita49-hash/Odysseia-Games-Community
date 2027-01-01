import { expect, it } from "vitest";
import { type Balance, type Command, MemoryLedger, projectResult } from "../src/index.js";
import { Economy, type WalletRecord, type WalletTx } from "../src/transactions.js";
import { d1, m2 } from "./fixtures.js";

// 仅模拟锁与事务提交边界。不在替身计算余额、幂等或业务结果。
class Fixture {
  readonly rows = new Map<string, WalletRecord>();
  readonly wallets = new Map<string, Balance>();
  readonly locks = new Map<string, Promise<void>>();
  at = Date.UTC(2026, 11, 19, 15, 59);
  sequence = 0;
  retained?: WalletRecord;
  waiting?: () => void;
  beforeCommit?: () => Promise<void>;
  async run(c: Command, proof = "proof", fail?: "midway" | "unknown", key = Economy.key(c)) {
    const releases: (() => void)[] = [];
    const lock = async (id: string) => {
      const previous = this.locks.get(id);
      this.locks.set(id, new Promise<void>((release) => releases.push(release)));
      if (previous) this.waiting?.();
      await previous;
    };
    const staged = new Map<string, Balance>();
    let pending: WalletRecord | undefined;
    const tx: WalletTx = {
      lock: async (businessKey, match) => {
        if (match) await lock(`match/${match}`);
        await lock(`key/${businessKey}`);
      },
      find: this.find,
      lockWallets: async (ids) => {
        expect(ids).toEqual([...new Set(ids)].sort());
        const rows = [];
        for (const account of ids) {
          await lock(`user/${account}`);
          const balance = this.wallets.get(account);
          if (balance) rows.push({ account, ...balance });
        }
        return rows;
      },
      allocate: async () => ({ at: this.at, id: ++this.sequence }),
      append: async (row) => {
        expect(this.rows.has(row.key)).toBe(false);
        this.retained = row;
        pending = structuredClone(row);
        for (const e of row.entries) {
          expect(this.wallets.get(e.account) ?? { available: 0n, frozen: 0n }).toEqual(e.before);
          staged.set(e.account, e.after);
          if (fail === "midway") throw Error("首行后中断");
        }
      },
    };
    try {
      const result = await Economy.apply(tx, c, key, proof);
      if (pending) {
        if (this.beforeCommit) await this.beforeCommit();
        // 模拟提交时的身份、审批与存储标识唯一约束。
        for (const row of this.rows.values()) {
          if (
            row.id === pending.id ||
            (pending.discordId && row.discordId === pending.discordId) ||
            (pending.approval && row.approval === pending.approval)
          )
            throw Error("存储唯一约束冲突");
        }
        this.rows.set(key, pending);
        for (const [id, b] of staged) this.wallets.set(id, b);
      }
      if (fail === "unknown") throw Error("提交响应丢失");
      return result;
    } finally {
      for (const release of releases) release();
    }
  }
  find = async (key: string) => structuredClone(this.rows.get(key));
  check() {
    return Economy.reconcile([...this.rows.values()], this.wallets);
  }
}
const seats = ["c", "a", "b"];
const start = {
  kind: "freeze",
  match: "D1",
  seats,
  visibility: "private",
  game: "D1",
  rules: "D1-R0.3",
  mode: "coins",
  risk: 1600n,
} as const;
const end = {
  kind: "settle",
  match: start.match,
  seats,
  rules: start.rules,
  theory: projectResult(d1),
  evidence: "end",
} as const;
const cancel = {
  kind: "refund",
  match: start.match,
  operator: "op",
  approval: "approved",
  reason: "合成作废样本",
} as const;
async function setup(ids = seats) {
  const db = new Fixture();
  for (const [i, account] of ids.entries())
    await db.run({ kind: "register", account, discordId: String(100 + i) });
  return db;
}
it("同键并发只发一次，跨日先查旧回执，异参、错键及证据变动拒绝", async () => {
  const db = await setup();
  const sign = { kind: "signIn", account: "a", day: "2026-12-19" } as const;
  const results = await Promise.all(Array.from({ length: 6 }, () => db.run(sign)));
  expect(results.every((v) => v.id === results[0]?.id)).toBe(true);
  expect(db.wallets.get("a")?.available).toBe(10200n);
  db.at += 60000;
  await expect(db.run(sign)).resolves.toEqual(results[0]);
  await expect(db.run({ ...sign, account: "b" })).rejects.toThrow(/业务日/);
  await expect(db.run(sign, "other")).rejects.toThrow(/冲突/);
  await expect(db.run(sign, "proof", undefined, "signIn/b/2026-12-19")).rejects.toThrow(/业务键/);
  await expect(db.run({ kind: "register", account: "a", discordId: "888" })).rejects.toThrow(
    /冲突/,
  );
  expect(db.check().issued).toBe(30200n);
});
it.each([true, false])("同桌结算退款互斥，结算先行 %s", async (settleFirst) => {
  const db = await setup();
  const [a, b] = await Promise.all([db.run(start), db.run(start)]);
  expect(a).toEqual(b);
  const [winner, loser] = settleFirst ? ([end, cancel] as const) : ([cancel, end] as const);
  const race = await Promise.allSettled([db.run(winner), db.run(loser), db.run(winner)]);
  expect(race.map((r) => r.status)).toEqual(["fulfilled", "rejected", "fulfilled"]);
  expect(race[2]).toEqual(race[0]);
  expect(db.rows.size).toBe(5);
  expect(db.check()).toEqual({ issued: 30000n, available: 30000n, frozen: 0n });
});
it("中途失败整批回滚，序号可跳，丢响应按原键核查，恢复对账与整批冲正", async () => {
  const db = await setup();
  const frozen = await db.run(start);
  const original = structuredClone(db.wallets);
  const key = Economy.key(end);
  await expect(db.run(end, "proof", "midway")).rejects.toThrow(/首行/);
  expect(db.wallets).toEqual(original);
  expect(db.check().frozen).toBe(4800n);
  expect(await Economy.lookup(db, end, key, "proof")).toBeUndefined();
  await expect(db.run(end, "proof", "unknown")).rejects.toThrow(/丢失/);
  const saved = await Economy.lookup(db, end, key, "proof");
  expect(saved?.id).toBe(frozen.id + 2);
  expect(saved?.original).toBe(frozen.id);
  expect(saved?.settlement?.net).toEqual([1200n, -800n, -400n]);
  await expect(Economy.lookup(db, cancel, key, "proof")).rejects.toThrow(/冲突/);
  expect(await db.run(end)).toEqual(saved);
  expect(await db.run(start)).toEqual(frozen);
  const reverse = { ...cancel, kind: "reverse" } as const;
  const result = await db.run(reverse);
  expect(result.original).toBe(saved?.id);
  expect(await db.run(reverse)).toEqual(result);
  expect(db.check().available).toBe(30000n);
  for (const account of seats)
    expect(db.wallets.get(account)).toEqual({ available: 10000n, frozen: 0n });
  db.wallets.set("a", { available: 9999n, frozen: 0n });
  expect(() => db.check()).toThrow();
});
it("M2 只收已计价最小投影，拒绝免费、冲突单位及二次折算", async () => {
  const ids = [...seats, "d"];
  const db = await setup(ids);
  const freeze = {
    ...start,
    game: "M2",
    seats: ids,
    rules: m2.ruleVersion,
    match: m2.gameId,
  } as const;
  await expect(db.run({ ...freeze, mode: "free" } as unknown as Command)).rejects.toThrow();
  await db.run(freeze);
  const raw = { ...m2, unit: "amount" };
  const close = {
    ...end,
    seats: ids,
    rules: freeze.rules,
    match: freeze.match,
    theory: projectResult(raw),
  };
  await expect(
    db.run({ ...close, theory: { ...m2, unit: "weight" } } as Command),
  ).rejects.toThrow();
  await expect(
    db.run({ ...close, theory: { ...m2, N: m2.N.map((v) => v * 50) } }),
  ).rejects.toThrow();
  expect(db.check().frozen).toBe(6400n);
  const batch = await db.run(close);
  expect(batch.settlement?.net).toEqual(m2.N.map(BigInt));
  expect(await db.run(close)).toEqual(batch);
  expect(db.check().available).toBe(40000n);
  const memory = new MemoryLedger(() => db.at);
  for (const [i, account] of ids.entries())
    memory.post({ kind: "register", account, discordId: String(100 + i) });
  memory.post(freeze);
  const expected = memory.post(close);
  expect(batch.entries).toEqual(expected.entries);
  expect(batch.settlement).toEqual(expected.settlement);
  expect(memory.reconcile()).toEqual(db.check());
});
it("存储标识与回放顺序独立，原引用不改写，内存历史仍须连续", async () => {
  const db = await setup();
  const initial = await Promise.all(
    seats.map((account, i) => db.run({ kind: "register", account, discordId: String(100 + i) })),
  );
  db.sequence = 100;
  const freeze = await db.run(start);
  db.sequence = 10;
  const settle = await db.run(end);
  const reverse = await db.run({ ...cancel, kind: "reverse" });
  expect([freeze.id, settle.original, settle.id, reverse.original]).toEqual([101, 101, 11, 11]);
  expect(() => MemoryLedger.restore([...initial, freeze, settle, reverse])).toThrow(/不连续/);
  expect(db.check().available).toBe(30000n);
  const sorted = [...db.rows.values()].sort((a, b) => a.id - b.id);
  expect(() => Economy.reconcile(sorted, db.wallets)).toThrow();
  expect(() => Economy.reconcile([...db.rows.values(), ...db.rows.values()], db.wallets)).toThrow(
    /重复/,
  );
});
it("不同局使用同一批账户并发冻结，只能占用一次，失败方可在解冻后重新核验", async () => {
  const db = await setup();
  const other = { ...start, match: "another", seats: seats.toReversed() };
  const results = await Promise.allSettled([db.run(start), db.run(other)]);
  expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected"]);
  expect(db.check().frozen).toBe(4800n);
  await expect(db.run({ kind: "relief", account: "a", day: "2026-12-19" })).rejects.toThrow(/救济/);
  await db.run(cancel);
  await db.run(other);
  expect(db.check().frozen).toBe(4800n);
});
it("原回执的结算顺序损坏时拒绝后续入账和重试，拒绝外部夹带额外字段", async () => {
  const db = await setup();
  await expect(db.run({ ...start, hidden: "unused" } as Command)).rejects.toThrow(/字段/);
  const freeze = await db.run(start);
  const row = db.rows.get(freeze.key);
  if (!row || !freeze.priority) throw Error("缺少样本");
  const payload = JSON.parse(row.payload);
  payload.batch.priority.start = (freeze.priority.start + 1) % 3;
  row.payload = JSON.stringify(payload);
  await expect(db.run(end)).rejects.toThrow(/存证/);
  await expect(db.run(start)).rejects.toThrow(/存证/);
  expect(db.rows.size).toBe(4);
  expect(() => db.check()).toThrow();
});
it("提交时身份及审批冲突均不得留下部分余额或流水", async () => {
  const db = await setup();
  await expect(db.run({ kind: "register", account: "d", discordId: "100" })).rejects.toThrow(
    /唯一/,
  );
  expect(db.wallets.has("d")).toBe(false);
  await db.run(start);
  await db.run(cancel);
  const match = "second";
  await db.run({ ...start, match });
  await expect(db.run({ ...cancel, match })).rejects.toThrow(/唯一/);
  expect(db.check().frozen).toBe(4800n);
  expect(db.rows.has("terminal/second")).toBe(false);
  await db.run({ ...cancel, match, approval: "different" });
  expect(db.check().available).toBe(30000n);
});
// 沿用 D1 双边 16 倍样本，先结清六局，停在第七局的 400 档冻结后。
async function lastLoss(db: Fixture) {
  function loss(match: string) {
    const theory = projectResult({
      ...d1,
      gameId: match,
      netNumerators: ["-32", "16", "16"],
      edges: [
        { from: 0, to: 1, capped: 16, numerator: "16" },
        { from: 0, to: 2, capped: 16, numerator: "16" },
      ],
    });
    return { ...end, match, theory };
  }
  for (let round = 0; round < 6; round++) {
    const match = `low${round}`;
    await db.run({ ...start, match });
    await db.run(loss(match));
  }
  const match = "low6";
  await expect(db.run({ ...start, match })).rejects.toThrow(/档位/);
  await db.run({ ...start, match, risk: 400n });
  return loss(match);
}

it("锁内重验低额档，冻结时不能领救济，解冻后同日并发最多补一次", async () => {
  const db = await setup();
  const relief = { kind: "relief", account: "c", day: "2026-12-19" } as const;
  const close = await lastLoss(db);
  await expect(db.run(relief)).rejects.toThrow(/救济/);
  await db.run(close);
  expect(db.wallets.get("c")).toEqual({ available: 0n, frozen: 0n });
  const [first, second] = await Promise.all([db.run(relief), db.run(relief)]);
  expect(first).toEqual(second);
  expect(db.wallets.get("c")?.available).toBe(300n);
  expect(db.check()).toEqual({ issued: 30300n, available: 30300n, frozen: 0n });
});
it("账户锁等待期间跨日按锁后库时拒绝，未确认的提交不会产生可查回执", async () => {
  const db = await setup();
  let release: () => void = () => {};
  db.locks.set(
    "user/a",
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  const sign = { kind: "signIn", account: "a", day: "2026-12-19" } as const;
  const waiting = new Promise<void>((resolve) => {
    db.waiting = resolve;
  });
  const pending = db.run(sign);
  await waiting;
  expect(await Economy.lookup(db, sign, Economy.key(sign), "proof")).toBeUndefined();
  db.at += 60000;
  release();
  await expect(pending).rejects.toThrow(/业务日/);
  expect(db.check().issued).toBe(30000n);
});

it.each(["freeze", "settle"] as const)(
  "%s 首次和重试的回执均与存储保留的入参及钱包隔离",
  async (kind) => {
    const db = await setup();
    if (kind === "settle") await db.run(start);
    const command = kind === "freeze" ? start : end;
    const first = await db.run(command);
    const retained = db.retained;
    if (!retained) throw Error("未保留写入参数");
    const saved = structuredClone({
      retained,
      wallets: db.wallets,
      rows: db.rows,
      receipt: first,
      totals: db.check(),
    });
    for (const receipt of [first, await db.run(command)]) {
      const entry = receipt.entries[0];
      if (!entry) throw Error("缺少流水");
      entry.after.available += 1n;
      entry.before.frozen += 1n;
      entry.delta.available += 1n;
      receipt.entries.length = 0;
      if (receipt.priority) receipt.priority.start = (receipt.priority.start + 1) % 3;
      if (receipt.settlement) receipt.settlement.net[0] = 0n;
      expect(db.wallets).toEqual(saved.wallets);
      expect(retained).toEqual(saved.retained);
      expect(db.rows).toEqual(saved.rows);
      expect(await db.run(command)).toEqual(saved.receipt);
      expect(db.check()).toEqual(saved.totals);
    }
  },
);

it("合成 UUID 签到提交后丢响应，跨日仅凭原键和证据查询，不再发放", async () => {
  const account = "00000000-0000-4000-8000-0000000000ab";
  const db = await setup([account]);
  const sign = { kind: "signIn", account, day: "2026-12-19" } as const;
  const key = Economy.key(sign);
  expect(key).toBe(`signIn/${account}/2026-12-19`);
  const reads: string[] = [];
  // 只提供 find。写入尚未提交时，对外查询仍不可见。
  const reader = {
    async find(requested: string) {
      reads.push(requested);
      return db.find(requested);
    },
  };
  db.beforeCommit = async () => {
    expect(await Economy.lookup(reader, sign, key, "daily")).toBeUndefined();
    expect(db.wallets.get(account)?.available).toBe(10000n);
  };
  await expect(db.run(sign, "daily", "unknown")).rejects.toThrow(/提交响应丢失/);
  expect(reads).toEqual([key]);
  db.at += 60000;
  const committed = structuredClone({ rows: db.rows, wallets: db.wallets });
  const receipt = await Economy.lookup(reader, sign, key, "daily");
  expect(receipt?.id).toBe(db.rows.get(key)?.id);
  expect(receipt?.entries[0]?.after.available).toBe(10200n);
  await expect(Economy.lookup(reader, sign, key, "other")).rejects.toThrow(/业务键内容冲突/);
  expect(reads).toEqual([key, key, key]);
  expect({ rows: db.rows, wallets: db.wallets }).toEqual(committed);
  expect(db.check()).toEqual({ issued: 10200n, available: 10200n, frozen: 0n });
});

it("仅将请求摘要替换为另一批次的摘要，原回执查询和全量回放均拒绝", async () => {
  const db = await setup();
  const freeze = await db.run(start);
  const settled = await db.run(end);
  const source = db.rows.get(freeze.key);
  const row = db.rows.get(settled.key);
  if (!source || !row) throw Error("缺少冻结或结算记录");
  const original = row.digest;
  row.digest = source.digest;
  await expect(Economy.lookup(db, end, settled.key, "proof")).rejects.toThrow(/存证与流水不一致/);
  expect(() => db.check()).toThrow(/存证与流水不一致/);
  row.digest = original;
  expect(db.check().available).toBe(30000n);
});

it("对账按户比对，互换两户余额即使全桌合计不变也必须拒绝", async () => {
  const db = await setup();
  await db.run(start);
  await db.run(end);
  const snapshot = structuredClone(db.wallets);
  const a = snapshot.get("a");
  const b = snapshot.get("b");
  if (!a || !b) throw Error("缺少合成钱包");
  expect(a.available).not.toBe(b.available);
  snapshot.set("a", b);
  snapshot.set("b", a);
  expect(() => Economy.reconcile([...db.rows.values()], snapshot)).toThrow(/账户与历史不一致/);
  expect(db.check()).toEqual({ issued: 30000n, available: 30000n, frozen: 0n });
});

it("两桌仅一人重合，旧局冲正及退款重试均不动新局冻结", async () => {
  const db = await setup([...seats, "d", "e"]);
  const next = { ...start, match: "next", seats: ["d", "c", "e"] };
  const first = await db.run({ ...start, visibility: "public" });
  const held = structuredClone({ rows: db.rows, wallets: db.wallets });
  await expect(db.run(next)).rejects.toThrow(/已有对局冻结/);
  expect({ rows: db.rows, wallets: db.wallets }).toEqual(held);

  const settled = await db.run(end);
  expect(settled.original).toBe(first.id);
  expect(settled.entries.map((e) => e.competitive)).toEqual([1200n, -800n, -400n]);
  const second = await db.run(next);
  const sign = { kind: "signIn", account: "c", day: "2026-12-19" } as const;
  const priorDay = await db.run(sign);
  db.at += 60000;
  await db.run({ ...sign, day: "2026-12-20" });
  expect(await db.run(sign)).toEqual(priorDay);
  expect(db.wallets.get("c")).toEqual({ available: 10000n, frozen: 1600n });

  const reverse = { ...cancel, kind: "reverse" } as const;
  const refund = { ...cancel, match: next.match, approval: "release" };
  const pending = structuredClone({ rows: db.rows, wallets: db.wallets });
  await expect(db.run(cancel)).rejects.toThrow(/冲突/);
  for (const command of [reverse, refund]) {
    await expect(db.run(command, "proof", "midway")).rejects.toThrow(/首行/);
    expect({ rows: db.rows, wallets: db.wallets }).toEqual(pending);
  }
  await expect(db.run(reverse, "proof", "unknown")).rejects.toThrow(/响应丢失/);
  const reversed = await Economy.lookup(db, reverse, Economy.key(reverse), "proof");
  expect(reversed?.original).toBe(settled.id);
  expect(reversed?.entries.map((e) => e.competitive)).toEqual([-1200n, 800n, 400n]);
  expect(await db.run(reverse)).toEqual(reversed);
  expect(db.check()).toEqual({ issued: 50400n, available: 45600n, frozen: 4800n });
  expect(db.wallets.get("c")).toEqual({ available: 8800n, frozen: 1600n });

  const released = await db.run(refund);
  expect(released.original).toBe(second.id);
  expect(released.entries.map((e) => e.delta.available)).toEqual([1600n, 1600n, 1600n]);
  for (const id of ["a", "b", "c", "d", "e"])
    expect(db.wallets.get(id)).toEqual({ available: id === "c" ? 10400n : 10000n, frozen: 0n });
  expect(db.check()).toEqual({ issued: 50400n, available: 50400n, frozen: 0n });

  await db.run({ ...start, match: "third" });
  const current = structuredClone({ rows: db.rows, wallets: db.wallets });
  expect(await db.run(refund)).toEqual(released);
  expect(await db.run(end)).toEqual(settled);
  expect({ rows: db.rows, wallets: db.wallets }).toEqual(current);
  expect(db.check().frozen).toBe(4800n);
});

it.each([true, false])(
  "救济等待整桌结算跨日，冲正保留当天福利，救济优先 %s",
  async (reliefFirst) => {
    const db = await setup();
    const yesterday = { kind: "relief", account: "c", day: "2026-12-19" } as const;
    const close = await lastLoss(db);
    // 末局全部资金已冻结。等救济确实排在结算持有的账户锁之后，再推进库时。
    let rejection: Promise<unknown> | undefined;
    db.beforeCommit = async () => {
      delete db.beforeCommit;
      const queued = new Promise<void>((resolve) => {
        db.waiting = resolve;
      });
      rejection = expect(db.run(yesterday)).rejects.toThrow(/业务日/);
      await queued;
      delete db.waiting;
      expect(db.wallets.get("c")).toEqual({ available: 0n, frozen: 400n });
      db.at += 60000;
    };
    const settled = await db.run(close);
    expect(rejection).toBeDefined();
    await rejection;
    expect(db.rows.has(Economy.key(yesterday))).toBe(false);
    expect(db.wallets.get("c")).toEqual({ available: 0n, frozen: 0n });
    const relief = { ...yesterday, day: "2026-12-20" };
    const sign = { ...relief, kind: "signIn" } as const;
    const first = await db.run(reliefFirst ? relief : sign);
    if (reliefFirst) await db.run(sign);
    else await expect(db.run(relief)).rejects.toThrow(/救济/);

    const reverse = await db.run({ ...cancel, kind: "reverse", match: close.match });
    expect(reverse.original).toBe(settled.id);
    expect(reverse.entries.map((e) => e.delta.available)).toEqual([400n, -200n, -200n]);
    expect(await db.run(reliefFirst ? relief : sign)).toEqual(first);
    const grants = reliefFirst ? 500n : 200n;
    expect(db.wallets.get("c")).toEqual({ available: 400n + grants, frozen: 0n });
    for (const id of ["a", "b"])
      expect(db.wallets.get(id)).toEqual({ available: 14800n, frozen: 0n });
    expect(db.check()).toEqual({ issued: 30000n + grants, available: 30000n + grants, frozen: 0n });
  },
);

it("回放等额退款，错局、错原批、错席序及先退后冻分别拒绝", async () => {
  // 只拼接各自可独立对账的完整记录，不修改任何摘要或流水内容。
  async function sample(match: string, seats: string[], freezeId: number) {
    const db = await setup();
    db.sequence = freezeId - 1;
    await db.run({ ...start, match, seats });
    db.sequence = 20;
    const refund = await db.run({ ...cancel, match });
    expect(db.check()).toEqual({ issued: 30000n, available: 30000n, frozen: 0n });
    const row = db.rows.get(refund.key);
    if (!row) throw Error("缺少退款记录");
    return { row, db };
  }
  const { row, db } = await sample("same", seats, 10);
  const prefix = [...db.rows.values()].slice(0, -1);
  const wrongMatch = await sample("other", seats, 10);
  const wrongSource = await sample("same", seats, 11);
  const wrongOrder = await sample("same", seats.toReversed(), 10);
  for (const bad of [wrongMatch, wrongSource, wrongOrder])
    expect(bad.db.wallets).toEqual(db.wallets);
  const replay = (last: WalletRecord) => Economy.reconcile([...prefix, last], db.wallets);
  expect(() => replay(wrongMatch.row)).toThrow(/缺少原批次/);
  expect(() => replay(wrongSource.row)).toThrow(/账本回放不一致/);
  expect(() => replay(wrongOrder.row)).toThrow(/账本回放不一致/);
  const freeze = prefix.pop();
  if (!freeze) throw Error("缺少冻结记录");
  expect(() => Economy.reconcile([...prefix, row, freeze], db.wallets)).toThrow(/缺少原批次/);
});

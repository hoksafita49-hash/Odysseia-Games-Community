import { isDeepStrictEqual } from "node:util";
import {
  check,
  checkPriority,
  commonRisk,
  drawPriority,
  type Game,
  integerSettlement,
  maxAmount,
  type Priority,
  policy,
  type Theory,
} from "./settlement.js";
import { checkVersion, coinTheory, type EngineAmounts, projectResult } from "./units.js";

export {
  commonRisk,
  type Game,
  integerSettlement,
  type Priority,
  policy,
  type Theory,
} from "./settlement.js";
export { type EngineAmounts, projectResult };

type Freeze = {
  kind: "freeze";
  match: string;
  mode: "coins";
  visibility: "public" | "private";
  game: Game;
  seats: readonly string[];
  risk: bigint;
  rules: string;
};
type Close = {
  kind: "settle";
  match: string;
  rules: string;
  seats: readonly string[];
  theory: Theory | EngineAmounts;
  evidence: string;
};
type Correction = {
  kind: "refund" | "reverse";
  match: string;
  operator: string;
  approval: string;
  reason: string;
};
/** 仅供服务端。身份、房间写入者、终局证据和审批由调用层核准，禁止绑定客户端请求体。 */
export type Command =
  | { kind: "register"; account: string; discordId: string }
  | { kind: "signIn" | "relief"; account: string; day: string }
  | Freeze
  | Close
  | Correction;
export type Balance = { available: bigint; frozen: bigint };
export type Entry = {
  account: string;
  before: Balance;
  after: Balance;
  delta: Balance;
  competitive: bigint;
};
export type Batch = {
  id: number;
  key: string;
  at: number;
  policy: string;
  command: Command;
  entries: Entry[];
  original?: number;
  priority?: Priority;
  settlement?: ReturnType<typeof integerSettlement>;
};

export function beijingDay(ms: number) {
  check(Number.isSafeInteger(ms) && ms >= 0 && ms < 253402272000000, "时间无效");
  return new Date(ms + 8 * 3600000).toISOString().slice(0, 10);
}
export function identifier(value: string) {
  check(typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value), "业务标识无效");
}
export function keyOf(c: Command) {
  if (c.kind === "register" || c.kind === "signIn" || c.kind === "relief") {
    check(!("match" in c), "账户业务不得附带对局");
    identifier(c.account);
    if (c.kind !== "register")
      check(typeof c.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(c.day), "业务日无效");
    return c.kind === "register" ? `register/${c.account}` : `${c.kind}/${c.account}/${c.day}`;
  }
  check(!("account" in c), "整桌业务不得指定个人");
  identifier(c.match);
  const action = c.kind === "settle" || c.kind === "refund" ? "terminal" : c.kind;
  return `${action}/${c.match}`;
}
const zero = (): Balance => ({ available: 0n, frozen: 0n });

function entry(
  account: string,
  before: Balance,
  available: bigint,
  frozen = 0n,
  competitive = 0n,
): Entry {
  const after = { available: before.available + available, frozen: before.frozen + frozen };
  check(after.available >= 0n && after.frozen >= 0n, "余额不足，需人工核查");
  check(after.available + after.frozen <= maxAmount, "余额超出存储范围");
  return { account, before, after, delta: { available, frozen }, competitive };
}
function checkApproval(c: Correction) {
  identifier(c.operator);
  identifier(c.approval);
  check(
    typeof c.reason === "string" && c.reason.trim() !== "" && c.reason.length <= 500,
    "缺少有效原因",
  );
}

export function parentKey(c: Command) {
  switch (c.kind) {
    case "settle":
    case "refund":
      return `freeze/${c.match}`;
    case "reverse":
      return `terminal/${c.match}`;
    default:
      return undefined;
  }
}

function readBalance(wallets: ReadonlyMap<string, Balance>, account: string) {
  const b = wallets.get(account);
  check(b, "钱包不存在");
  check(
    typeof b.available === "bigint" &&
      typeof b.frozen === "bigint" &&
      b.available >= 0n &&
      b.frozen >= 0n &&
      b.available + b.frozen <= maxAmount,
    "钱包余额无效",
  );
  return { ...b };
}

// 内存、持久事务和对账共同使用。只看已锁定的账户和原批次，不执行写入。
export function prepare(
  c: Command,
  wallets: ReadonlyMap<string, Balance>,
  parent: Batch | undefined,
  { id, at }: Pick<Batch, "id" | "at">,
  simulation = false,
  priority?: Priority,
): Batch {
  const key = keyOf(c);
  check(Number.isSafeInteger(id) && id > 0, "批次标识无效");
  check(parent?.key === parentKey(c), "缺少原批次");
  const balance = (account: string) => readBalance(wallets, account);
  const day = beijingDay(at);
  const batch: Batch = {
    key,
    id,
    at,
    policy: policy.version,
    command: c,
    entries: [],
  };
  switch (c.kind) {
    case "register": {
      check(
        typeof c.discordId === "string" &&
          /^[1-9]\d{0,19}$/.test(c.discordId) &&
          BigInt(c.discordId) <= 18446744073709551615n,
        "Discord 身份无效",
      );
      check(!wallets.has(c.account), "账户绑定冲突");
      batch.entries = [entry(c.account, zero(), policy.registration)];
      break;
    }
    case "signIn":
    case "relief": {
      check(day === c.day, "业务日已变更");
      const b = balance(c.account);
      if (c.kind === "relief")
        check(b.frozen === 0n && b.available < policy.entry, "不符合救济要求");
      batch.entries = [
        entry(c.account, b, c.kind === "signIn" ? policy.daily : policy.relief - b.available),
      ];
      break;
    }
    case "freeze": {
      checkVersion(c.game, c.rules, simulation);
      check(c.mode === "coins" && ["private", "public"].includes(c.visibility), "非金币局");
      check(Array.isArray(c.seats) && new Set(c.seats).size === c.seats.length, "重复席位");
      const balances = c.seats.map((id) => balance(id));
      check(
        balances.every((b) => b.frozen === 0n),
        "已有对局冻结",
      );
      const risk = commonRisk(
        c.game,
        balances.map((b) => b.available),
      );
      check(risk === c.risk, "档位已变更，请重新确认");
      batch.priority = priority ?? drawPriority(c.seats.length);
      checkPriority(batch.priority, c.seats.length);
      batch.entries = c.seats.map((id) => entry(id, balance(id), -risk, risk));
      break;
    }
    case "refund":
    case "reverse":
      checkApproval(c);

      if (c.kind === "reverse") {
        const original = parent;
        check(original?.command.kind === "settle", "没有已结算对局");
        batch.original = original.id;
        batch.entries = original.entries.map((e) =>
          entry(
            e.account,
            balance(e.account),
            -(e.delta.available + e.delta.frozen),
            0n,
            -e.competitive,
          ),
        );
      } else close(batch, c);
      break;
    case "settle":
      close(batch, c);
      break;
    default:
      throw new Error("未知账务操作");
  }
  if ("match" in c) {
    check(
      batch.entries.reduce((n, e) => n + e.delta.available + e.delta.frozen, 0n) === 0n,
      "整桌不守恒",
    );
  }

  return batch;
  function close(batch: Batch, c: Close | Correction) {
    const start = parent;
    check(start?.command.kind === "freeze" && start.priority, "缺少冻结");
    const { seats, risk, game, rules, visibility } = start.command;
    batch.original = start.id;
    if (c.kind === "settle") {
      identifier(c.evidence);
      check(c.rules === rules && isDeepStrictEqual(c.seats, seats), "规则或席位不匹配");
      if ("amountKind" in c.theory)
        check(isDeepStrictEqual(c.theory, projectResult(c.theory)), "必须使用最小计价投影");
      const theory = coinTheory(c.match, rules, c.theory);
      check(
        Array.isArray(theory.numerators) && theory.numerators.length === seats.length,
        "结果席数不符",
      );
      batch.settlement = integerSettlement(game, risk, theory, start.priority);
    }
    batch.entries = seats.map((id, i) => {
      const b = balance(id);
      check(b.frozen === risk, "冻结记录不一致");
      const x = batch.settlement ? batch.settlement.net[i] : 0n;
      check(x !== undefined && x >= -risk, "净额超出冻结");
      return entry(id, b, risk + x, -risk, visibility === "public" ? x : 0n);
    });
  }
}

class Journal {
  readonly wallets = new Map<string, Balance>();
  readonly users = new Set<string>();
  readonly approvals = new Set<string>();
  readonly batches = new Map<string, Batch>();
  constructor(readonly simulation: boolean) {}
  commit(c: Command, at: number, id = this.batches.size + 1, priority?: Priority) {
    const key = keyOf(c);
    const old = this.batches.get(key);
    if (old) {
      check(isDeepStrictEqual(old.command, c), "业务键内容冲突");
      return structuredClone(old);
    }
    if (c.kind === "register") check(!this.users.has(c.discordId), "账户绑定冲突");
    if (c.kind === "refund" || c.kind === "reverse")
      check(!this.approvals.has(c.approval), "审批已使用");
    const source = parentKey(c);
    const batch = prepare(
      c,
      this.wallets,
      source ? this.batches.get(source) : undefined,
      { id, at },
      this.simulation,
      priority,
    );
    // 提前生成脱离账本的回执。以下发布段不调用外部函数，也没有异步让出点。
    const receipt = structuredClone(batch);
    if (c.kind === "register") this.users.add(c.discordId);
    if (c.kind === "reverse" || c.kind === "refund") this.approvals.add(c.approval);
    for (const e of batch.entries) this.wallets.set(e.account, e.after);
    this.batches.set(key, batch);
    return receipt;
  }
}

// 输入为完整且有因果顺序的可信快照。存储 ID 仅作引用，不能推断提交次序。
// 事务回滚可能留下空号，内存历史仍要求逐笔连续。
function replay(history: readonly Batch[], simulation: boolean, stored: boolean) {
  const journal = new Journal(simulation);
  const ids = new Set<number>();
  for (const batch of structuredClone(history)) {
    if (!stored) check(batch.id === journal.batches.size + 1, "流水序号不连续");
    check(!ids.has(batch.id) && !journal.batches.has(batch.key), "流水重复");
    ids.add(batch.id);
    if (batch.command.kind === "freeze") check(batch.priority, "冻结缺少结算序");
    const actual = journal.commit(batch.command, batch.at, batch.id, batch.priority);
    check(isDeepStrictEqual(actual, batch), "账本回放不一致");
  }
  return journal;
}

function totals(journal: Journal, wallets: ReadonlyMap<string, Balance>) {
  check(isDeepStrictEqual(journal.wallets, wallets), "账户与历史不一致");
  let issued = 0n,
    available = 0n,
    frozen = 0n;
  for (const batch of journal.batches.values()) {
    if ("account" in batch.command) for (const e of batch.entries) issued += e.delta.available;
  }
  for (const b of wallets.values()) {
    available += b.available;
    frozen += b.frozen;
  }
  check(issued === available + frozen, "总量不守恒");
  return { issued, available, frozen };
}

export function reconcileStored(history: readonly Batch[], wallets: ReadonlyMap<string, Balance>) {
  return totals(replay(history, false, true), wallets);
}

/** 单进程隔离账本。同步准备整个批次，校验通过前不触碰余额、索引或流水。 */
export class MemoryLedger {
  #state: Journal;
  readonly #now: () => number;
  #writing = false;
  constructor(now: () => number = Date.now, source: "engine" | "simulation" = "engine") {
    this.#now = now;
    this.#state = new Journal(source === "simulation");
  }
  balance(account: string) {
    return readBalance(this.#state.wallets, account);
  }
  audit() {
    return structuredClone([...this.#state.batches.values()]);
  }
  post(command: Command): Batch {
    check(!this.#writing, "禁止嵌套写入");
    this.#writing = true;
    try {
      return this.#state.commit(structuredClone(command), this.#now());
    } finally {
      this.#writing = false;
    }
  }

  /** 仅从受信的完整历史重放，逐笔核对存证，不重新抽取结算顺序。 */
  static restore(
    history: readonly Batch[],
    now: () => number = Date.now,
    source: "engine" | "simulation" = "engine",
  ) {
    const ledger = new MemoryLedger(now, source);

    ledger.#state = replay(history, source === "simulation", false);
    return ledger;
  }
  reconcile() {
    const restored = replay(this.audit(), this.#state.simulation, false);
    check(
      isDeepStrictEqual(this.#state.users, restored.users) &&
        isDeepStrictEqual(this.#state.approvals, restored.approvals),
      "账户与历史不一致",
    );
    return totals(restored, this.#state.wallets);
  }
}

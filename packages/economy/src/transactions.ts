import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  type Balance,
  type Batch,
  type Command,
  identifier,
  keyOf,
  parentKey,
  policy,
  prepare,
  reconcileStored,
} from "./ledger.js";
import { check } from "./settlement.js";

// 仅包内合成契约。外层负责事务生命周期、局与业务键互斥、身份及审批唯一、余额前值校验。
// append 与业务方的终局、审计及待投递项共用同一事务。异常必须向外传播，禁止局部提交。
export type WalletRecord = Pick<Batch, "id" | "key" | "at" | "original" | "entries"> & {
  kind: Command["kind"];
  match?: string;
  approval?: string;
  discordId?: string;
  digest: string;
  checksum: string;
  payload: string;
};
type Reader = { find(key: string): Promise<WalletRecord | undefined> };
export interface WalletTx extends Reader {
  lock(key: string, match?: string): Promise<void>;
  lockWallets(accounts: readonly string[]): Promise<readonly (Balance & { account: string })[]>;
  allocate(): Promise<Pick<Batch, "id" | "at">>;
  append(row: WalletRecord): Promise<void>;
}

// 只接收上游核准的最小命令和稳定证据引用，不能把请求 ID、原始手牌或客户端数据当作凭据。
const fields = {
  register: ["account", "discordId"],
  signIn: ["account", "day"],
  relief: ["account", "day"],
  freeze: ["match", "mode", "visibility", "game", "seats", "risk", "rules"],
  settle: ["match", "seats", "rules", "theory", "evidence"],
  refund: ["match", "operator", "approval", "reason"],
  reverse: ["match", "operator", "approval", "reason"],
} satisfies Record<Command["kind"], string[]>;

function intent(command: Command, key: string, evidence: string) {
  const c = structuredClone(command);
  check(Object.hasOwn(fields, c.kind) && key === keyOf(c), "业务键不匹配");
  const allowed = fields[c.kind];
  check(
    Object.keys(c).length === allowed.length + 1 && allowed.every((k) => Object.hasOwn(c, k)),
    "账务命令字段无效",
  );
  identifier(evidence);
  if (c.kind === "freeze" || c.kind === "settle") {
    check(Array.isArray(c.seats) && c.seats.length <= 5, "席位无效");
    for (const seat of c.seats) identifier(seat);
  }
  return c;
}

// 金额使用带类型的十进制字符串。对象键排序，席序与付款边次序保持不变。
function encode(value: unknown) {
  return JSON.stringify(value, (_key, v: unknown) => {
    if (typeof v === "bigint") return { $integer: String(v) };
    if (typeof v === "number") check(Number.isSafeInteger(v) && !Object.is(v, -0), "账务数值无效");
    if (v && typeof v === "object" && !Array.isArray(v)) {
      check(
        Object.getPrototypeOf(v) === Object.prototype && !Object.hasOwn(v, "$integer"),
        "账务对象无效",
      );
      return Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    }
    check(v !== undefined, "账务字段缺失");
    return v;
  });
}
function checksum(text: string) {
  return createHash("sha256").update(text).digest("hex");
}
function record(batch: Batch, evidence: string): WalletRecord {
  const { id, key, at, entries, original, command: c } = batch;
  // 请求摘要与完整回执校验分开，后者还覆盖开局随机序及实际到账。只用于一致性检查。
  const digest = checksum(encode({ key, command: c, evidence, policy: batch.policy }));
  const payload = encode({ batch, evidence });
  return {
    id,
    key,
    at,
    kind: c.kind,
    entries,
    digest,
    payload,
    checksum: checksum(payload),
    ...(original !== undefined ? { original } : {}),
    ...("match" in c ? { match: c.match } : {}),
    ...("approval" in c ? { approval: c.approval } : {}),
    ...(c.kind === "register" ? { discordId: c.discordId } : {}),
  };
}
function unpack(row: WalletRecord, key: string) {
  check(row.checksum === checksum(row.payload), "存证校验失败");
  const { batch, evidence } = JSON.parse(row.payload, (_key, v) =>
    v && typeof v === "object" && Object.hasOwn(v, "$integer") ? BigInt(v.$integer) : v,
  ) as { batch: Batch; evidence: string };
  check(
    key === row.key &&
      batch.policy === policy.version &&
      isDeepStrictEqual(record(batch, evidence), row),
    "存证与流水不一致",
  );
  intent(batch.command, key, evidence);
  return { batch, evidence };
}
async function existing(store: Reader, c: Command, key: string, evidence: string) {
  const row = await store.find(key);
  if (!row) return undefined;
  const saved = unpack(row, key);
  check(saved.evidence === evidence && isDeepStrictEqual(saved.batch.command, c), "业务键内容冲突");
  return saved.batch;
}
async function apply(tx: WalletTx, command: Command, key: string, evidence: string) {
  const c = intent(command, key, evidence);
  await tx.lock(key, "match" in c ? c.match : undefined);
  const old = await existing(tx, c, key, evidence);
  if (old) return old;
  const source = parentKey(c);
  const origin = source ? await tx.find(source) : undefined;
  const parent = source && origin ? unpack(origin, source).batch : undefined;
  // 解冻及冲正的锁集合只能来自账本，不能由本次请求改变。
  const accounts =
    "account" in c
      ? [c.account]
      : c.kind === "freeze"
        ? [...c.seats]
        : parent?.entries.map((e) => e.account);
  check(
    accounts && accounts.length > 0 && new Set(accounts).size === accounts.length,
    "缺少原批次或重复席位",
  );
  const wallets = new Map<string, Balance>();
  for (const { account, available, frozen } of await tx.lockWallets(accounts.sort())) {
    check(accounts.includes(account) && !wallets.has(account), "锁定账户不匹配");
    wallets.set(account, { available, frozen });
  }
  const batch = prepare(c, wallets, parent, await tx.allocate());
  // 存储可持有完整入参，不能让任何嵌套余额或流水与调用方的回执共享引用。
  await tx.append(structuredClone(record(batch, evidence)));
  // 暂存回执，由事务所有者在确认提交后发布。
  return batch;
}

// 结果未知只读原键。未查到也不代表旧事务已回滚，不能换键补发。
async function lookup(store: Reader, command: Command, key: string, evidence: string) {
  return existing(store, intent(command, key, evidence), key, evidence);
}
function reconcile(history: readonly WalletRecord[], wallets: ReadonlyMap<string, Balance>) {
  return reconcileStored(
    history.map((row) => unpack(row, row.key).batch),
    wallets,
  );
}
export const Economy = { key: keyOf, apply, lookup, reconcile };

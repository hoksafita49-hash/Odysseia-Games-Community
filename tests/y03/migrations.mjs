import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";

const base = new URL("../../packages/database/", import.meta.url);
// 旧库固定到历史迁移前缀。与运行库一样只归一 CRLF，期望摘要独立保存。
const digests = new Map([
  ["001_account.sql", "8f7f2d54584debc367207f32a764d932cde4a8f3a2aa7702cc27486f8629e898"],
  ["002_web_auth.sql", "548600fb67eb1d3c6b167906c9a8a9b7c2e061b335246508f880aa7787c6b249"],
  ["003_ban_version.sql", "99798f0b52c4fa00fb434548b1cdbb785bbc0f876db5006db8e92eb4f0718df4"],
  [
    "004_upstream_revocation.sql",
    "441423b853bb70a8175893bbffad77ecaaa93b887feec53236a8096d2eafbe1a",
  ],
  ["005_private_rooms.sql", "9f5a96aad9dade8a67d2ec3449cb4adab78fbdf96c2799a5b01a808806f19f38"],
]);
const five = [...digests.keys()];
const previous = five.slice(0, 4);
const six = [...five, "006_wallet.sql"];
export const roomTables = ["private_room", "private_seat", "private_event", "private_receipt"];
const walletTables = ["wallet", "wallet_batch", "wallet_ledger", "wallet_hold", "wallet_replay"];

export function plan(target) {
  assert.ok(target === "005" || target === "006", "不支持的目标版本");
  const wallet = target === "006";
  return {
    version: target,
    files: wallet ? six : five,
    prior: wallet ? five : previous,
    change: wallet ? ["006_wallet.sql"] : ["005_private_rooms.sql"],
    newTables: wallet ? walletTables : roomTables,
    marker: wallet
      ? "Y03 带数据升级 005-006 重跑 0 账户 1 事务 1 会话 2 索引 2 房间四表各 1 通过"
      : "Y03 带数据升级 004-005 重跑 0 账户 1 事务 1 会话 2 索引 2 通过",
  };
}

export function verifyPriorSql(name, source) {
  const digest = digests.get(name);
  assert.ok(digest, "未知历史迁移");
  const sql = source.replaceAll("\r\n", "\n");
  assert.equal(createHash("sha256").update(sql).digest("hex"), digest, "历史迁移摘要不匹配");
  return { name, sql, digest };
}

export function priorScripts(target) {
  return plan(target).prior.map((name) =>
    verifyPriorSql(name, readFileSync(new URL(`migrations/${name}`, base), "utf8")),
  );
}

// 用独立的包导出契约选择固定目标，分别核对磁盘、执行结果与库内历史。
export function checkout(target = process.env.Y03_SCHEMA) {
  const pkg = JSON.parse(readFileSync(new URL("package.json", base), "utf8"));
  const wallet = Object.hasOwn(pkg.exports, "./wallet");
  if (wallet) assert.equal(pkg.exports["./wallet"], "./dist/wallet.js");
  const release = wallet ? "006" : "005";
  const expected = plan(target ?? release);
  assert.equal(expected.version, release, "目标与数据库包不匹配");
  assert.deepEqual(
    readdirSync(new URL("migrations/", base)).sort(),
    expected.files,
    "迁移目录不匹配",
  );
  return expected;
}
export async function fresh(db, migrate, expected = checkout()) {
  assert.deepEqual(await migrate(db), expected.files);
  assert.deepEqual(await migrate(db), []);
  await history(db, expected.files);
}
export async function history(db, files) {
  const result = await db.query("SELECT name FROM schema_migration ORDER BY name");
  assert.deepEqual(
    result.rows.map((r) => r.name),
    files,
  );
}

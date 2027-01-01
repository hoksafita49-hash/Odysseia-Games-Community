import assert from "node:assert/strict";
import { checkout } from "./migrations.mjs";

// 006 的独立预期，不能用被测库反推。仅适用于空库启动的免费房专项。
const columns = {
  wallet: "account_id available frozen version",
  wallet_batch:
    "id business_key at_ms kind match_id original discord_id approval digest checksum payload",
  wallet_hold: "match_id account_id amount opened closed",
  wallet_ledger:
    "batch_id line_no account_id before_available before_frozen delta_available delta_frozen after_available after_frozen competitive",
  wallet_replay: "position batch_id",
};
const expected = Object.entries(columns).flatMap(([table, names]) =>
  names.split(" ").map((column) => [table, column]),
);

export async function checkFreeRoom(db, target = checkout().version) {
  assert.ok(target === "005" || target === "006", "未知免费房数据库版本");
  const result = await db.query(`SELECT table_name, column_name FROM information_schema.columns
 WHERE table_schema='public' AND (table_name||'_'||column_name) ~* 'wallet|balance|coin|leaderboard|ledger|frozen|ranking'
 ORDER BY table_name COLLATE "C", ordinal_position`);
  if (target === "005") {
    assert.equal(result.rowCount, 0, "发现资金接口，需补充账务快照");
    return;
  }
  assert.deepEqual(
    result.rows.map((r) => [r.table_name, r.column_name]),
    expected,
    "资金或排行字段与 006 清单不符",
  );
  for (const table of Object.keys(columns)) {
    const rows = await db.query(`SELECT 1 FROM public.${table} LIMIT 1`);
    assert.equal(rows.rowCount, 0, `免费房检查发现 ${table} 非空`);
  }
}

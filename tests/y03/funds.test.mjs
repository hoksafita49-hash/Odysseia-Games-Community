import { expect, it } from "vitest";
import { checkFreeRoom } from "./funds.mjs";

const tables = ["wallet", "wallet_batch", "wallet_hold", "wallet_ledger", "wallet_replay"];
const columns = [
  "account_id available frozen version",
  "id business_key at_ms kind match_id original discord_id approval digest checksum payload",
  "match_id account_id amount opened closed",
  "batch_id line_no account_id before_available before_frozen delta_available delta_frozen after_available after_frozen competitive",
  "position batch_id",
].flatMap((names, i) =>
  names.split(" ").map((column_name) => ({ table_name: tables[i], column_name })),
);

function sample(rows, occupied) {
  const reads = [];
  return {
    reads,
    async query(sql) {
      if (sql.includes("information_schema.columns")) return { rows, rowCount: rows.length };
      const table = sql.match(/^SELECT 1 FROM public\.(\w+) LIMIT 1$/)?.[1];
      if (!tables.includes(table)) throw Error("非预期查询");
      reads.push(table);
      return { rowCount: Number(table === occupied) };
    },
  };
}
it("005 保留资金和排行列零命中，未知版本拒绝", async () => {
  const db = sample([]);
  await checkFreeRoom(db, "005");
  expect(db.reads).toEqual([]);
  for (const column_name of ["balance", "ranking"]) {
    await expect(
      checkFreeRoom(sample([{ table_name: "account", column_name }]), "005"),
    ).rejects.toThrow("发现资金接口");
  }
  await expect(checkFreeRoom(db, "007")).rejects.toThrow("未知免费房数据库版本");
});
it("006 只接受五表完整结构，逐表检查空库", async () => {
  const db = sample(columns);
  await checkFreeRoom(db, "006");
  expect(db.reads).toEqual(tables);
});
it("006 拒绝缺表、等列数错配、表内新增列和其他资金或排行字段", async () => {
  for (const bad of [
    [],
    columns.slice(4),
    columns.with(1, { table_name: "wallet", column_name: "value" }),
    columns.with(1, columns[2]),
    [...columns, { table_name: "wallet", column_name: "extra" }],
    [...columns, { table_name: "wallet_extra", column_name: "id" }],
    [...columns, { table_name: "account", column_name: "coins" }],
    [...columns, { table_name: "account", column_name: "ranking" }],
  ]) {
    await expect(checkFreeRoom(sample(bad), "006")).rejects.toThrow("资金或排行字段");
  }
});
it.each(tables)("006 即使其余四表为空，也拒绝 %s 中任何一行", async (table) => {
  await expect(checkFreeRoom(sample(columns, table), "006")).rejects.toThrow(`${table} 非空`);
});

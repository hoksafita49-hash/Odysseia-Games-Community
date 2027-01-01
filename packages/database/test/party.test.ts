import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Pool } from "pg";
import { expect, it } from "vitest";
import { checkSchema, migrate } from "../src/index.js";
import { checkPartySchema, migrateParty } from "../src/party.js";

const name = "007_private_seat.sql";
const sql = readFileSync(new URL(`../party/${name}`, import.meta.url), "utf8").replaceAll(
  "\r\n",
  "\n",
);
const digest = createHash("sha256").update(sql).digest("hex");

// 用原迁移器登记五条历史。只模拟查询结果和调用顺序，真实约束另在隔离库验。
async function base() {
  const history: { name: string; digest: string }[] = [];
  const calls: string[] = [];
  const seat = {
    name: "private_seat_seat_check",
    definition: "CHECK (((seat >= 0) AND (seat <= 3)))",
    valid: true,
  };
  const rules = [
    seat,
    { name: "private_seat_pkey", definition: "PRIMARY KEY (account_id)", valid: true },
    { name: "private_seat_room_id_seat_key", definition: "UNIQUE (room_id, seat)", valid: true },
  ];
  const fault = { skipAlter: false, failInsert: false };
  async function query(text: string, args: [string, string]) {
    calls.push(text);
    if (text.includes("current_database()"))
      return {
        rows: [
          {
            database: "odysseia_production",
            username: "odysseia",
            login: "odysseia",
            schema: "public",
            version: 180000,
          },
        ],
      };
    if (text.startsWith("SELECT name,digest FROM")) return { rows: history.slice() };
    if (text.includes("pg_constraint")) return { rows: rules };
    if (text === sql && !fault.skipAlter) {
      seat.name = "private_seat_party_check";
      seat.definition = "CHECK (((seat >= 0) AND (seat <= 4)))";
    }
    if (text.startsWith("INSERT INTO")) {
      if (fault.failInsert) throw Error("登记失败");
      history.push({ name: args[0], digest: args[1] });
    }
    return { rows: [] };
  }
  const db = {
    query,
    connect: async () => ({ query, release: () => calls.push("release") }),
  } as unknown as Pool;
  expect(await migrate(db)).toHaveLength(5);
  expect(history.at(-1)?.name).toBe("005_private_rooms.sql");
  expect(await migrate(db)).toEqual([]);
  await checkSchema(db);
  calls.length = 0;
  return { db, history, calls, seat, rules, fault };
}

it("四桌停在 005。六款只读检查不补迁，显式升级只追加 007，重跑不重写", async () => {
  const { db, history, calls } = await base();
  await expect(checkPartySchema(db)).rejects.toThrow();
  expect(calls.every((s) => s.startsWith("SELECT"))).toBe(true);
  calls.length = 0;
  expect(await migrateParty(db)).toEqual([name]);
  expect(history.at(-1)).toEqual({ name, digest });
  expect(calls.slice(0, 3)).toEqual([
    "BEGIN",
    expect.stringContaining("current_database()"),
    "SELECT pg_advisory_xact_lock(73101,1)",
  ]);
  expect(calls.slice(-2)).toEqual(["COMMIT", "release"]);
  expect(await migrateParty(db)).toEqual([]);
  expect(calls.filter((s) => s === sql)).toHaveLength(1);
  expect(calls.filter((s) => s.startsWith("INSERT INTO"))).toHaveLength(1);
  calls.length = 0;
  await checkPartySchema(db);
  expect(calls.every((s) => s.startsWith("SELECT"))).toBe(true);
  await expect(checkSchema(db)).rejects.toThrow();
  await expect(migrate(db)).rejects.toThrow();
});

it("007 只替换 005 的席位范围，不改账户主键、房内唯一或其他表", () => {
  expect(
    sql
      .replace(/^--.*$/gm, "")
      .trim()
      .replace(/\s+/g, " "),
  ).toBe(
    "ALTER TABLE public.private_seat DROP CONSTRAINT private_seat_seat_check, " +
      "ADD CONSTRAINT private_seat_party_check CHECK (seat BETWEEN 0 AND 4);",
  );
});

it.each(["缺 005", "旧摘要", "钱包", "新摘要", "未知后缀"])(
  "%s 时拒绝启动且迁移前回滚",
  async (why) => {
    const { db, history, calls } = await base();
    if (why === "缺 005") history.pop();
    if (why === "旧摘要") history.splice(3, 1, { name: "004_upstream_revocation.sql", digest });
    if (why === "钱包") history.push({ name: "006_wallet.sql", digest });
    if (why === "新摘要") history.push({ name, digest: "0".repeat(64) });
    if (why === "未知后缀") history.push({ name, digest }, { name: "008_x.sql", digest });
    await expect(checkPartySchema(db)).rejects.toThrow();
    await expect(migrateParty(db)).rejects.toThrow();
    expect(calls).not.toContain(sql);
    expect(calls.slice(-2)).toEqual(["ROLLBACK", "release"]);
  },
);

it("005 约束未验证或 007 改后仍为旧范围时回滚", async () => {
  const { db, seat, calls, fault } = await base();
  seat.valid = false;
  await expect(migrateParty(db)).rejects.toThrow();
  expect(calls).not.toContain(sql);
  seat.valid = true;
  fault.skipAlter = true;
  await expect(migrateParty(db)).rejects.toThrow();
  expect(calls.slice(-2)).toEqual(["ROLLBACK", "release"]);
});

it.each(["席位上界", "账户主键", "房内唯一"])("007 已登记但%s不符时拒绝启动和重跑", async (why) => {
  const { db, calls, seat, rules } = await base();
  await migrateParty(db);
  calls.length = 0;
  if (why === "席位上界") seat.definition = "CHECK (((seat >= 0) AND (seat <= 5)))";
  if (why === "账户主键") rules.splice(1, 1);
  if (why === "房内唯一") rules.pop();
  await expect(checkPartySchema(db)).rejects.toThrow();
  await expect(migrateParty(db)).rejects.toThrow();
  expect(calls).not.toContain(sql);
  expect(calls.slice(-2)).toEqual(["ROLLBACK", "release"]);
});

it("登记 007 失败时同一事务回滚并释放连接", async () => {
  const { db, fault, calls } = await base();
  fault.failInsert = true;
  await expect(migrateParty(db)).rejects.toThrow("登记失败");
  expect(calls).toContain(sql);
  expect(calls).not.toContain("COMMIT");
  expect(calls.slice(-2)).toEqual(["ROLLBACK", "release"]);
});

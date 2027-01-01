import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Pool } from "pg";
import { expect, it } from "vitest";
import { checkSchema, migrate } from "../src/index.js";
import {
  checkFenghuoBase,
  checkFenghuoSchema,
  checkPartySchema,
  checkProductionSevenSchema,
  fenghuoDbConfig,
  migrateFenghuo,
  migrateFenghuoBase,
  migrateParty,
} from "../src/party.js";

const name = "007_private_seat.sql";
const sql = readFileSync(new URL(`../party/${name}`, import.meta.url), "utf8").replaceAll(
  "\r\n",
  "\n",
);
const digest = createHash("sha256").update(sql).digest("hex");
const nextName = "008_private_seat.sql";
const nextSql = readFileSync(
  new URL(`../../../tests/fenghuo/migrations/${nextName}`, import.meta.url),
  "utf8",
).replaceAll("\r\n", "\n");
const nextDigest = createHash("sha256").update(nextSql).digest("hex");

// 用原迁移器登记五条历史。只模拟查询结果和调用顺序，真实约束另在隔离库验。
async function base(isolated = false) {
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
  const fault = { skipAlter: false, failInsert: false, isolated };
  async function query(text: string, args: [string, string]) {
    calls.push(text);
    if (text.includes("current_database()"))
      return {
        rows: [
          {
            database: fault.isolated ? "odysseia_fenghuo_test" : "odysseia_production",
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
    if (text === nextSql && !fault.skipAlter) {
      seat.name = "private_seat_fenghuo_check";
      seat.definition = "CHECK (((seat >= 0) AND (seat <= 7)))";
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

it("008 只可从完整 007 显式升级，重跑只读，原四款和六款入口不可降级", async () => {
  const { db, history, calls } = await base(true);
  await expect(migrateFenghuo(db)).rejects.toThrow("历史迁移");
  expect(calls).not.toContain(nextSql);
  await migrateFenghuoBase(db);
  const prior = history.slice();
  calls.length = 0;
  await expect(checkFenghuoSchema(db)).rejects.toThrow("尚未应用");
  expect(calls.every((s) => s.startsWith("SELECT"))).toBe(true);
  calls.length = 0;
  expect(await migrateFenghuo(db)).toEqual([nextName]);
  expect(calls.slice(0, 3)).toEqual([
    "BEGIN",
    expect.stringContaining("current_database()"),
    "SELECT pg_advisory_xact_lock(73101,1)",
  ]);
  expect(calls.slice(-2)).toEqual(["COMMIT", "release"]);
  expect(history).toEqual([...prior, { name: nextName, digest: nextDigest }]);
  expect(await migrateFenghuo(db)).toEqual([]);
  expect(calls.filter((s) => s === nextSql)).toHaveLength(1);
  expect(calls.filter((s) => s.startsWith("INSERT INTO"))).toHaveLength(1);
  calls.length = 0;
  await checkFenghuoSchema(db);
  expect(calls.every((s) => s.startsWith("SELECT"))).toBe(true);
  await expect(checkFenghuoBase(db)).rejects.toThrow("历史迁移");
  await expect(migrateFenghuoBase(db)).rejects.toThrow("历史迁移");
  await expect(checkSchema(db)).rejects.toThrow("历史迁移");
  await expect(migrate(db)).rejects.toThrow("历史迁移");
  expect(calls.some((s) => s.includes("ALTER TABLE"))).toBe(false);
});

it("008 仅替换 007 的物理边界，不改旧迁移及其他约束", () => {
  const productionSql = readFileSync(new URL(`../fenghuo/${nextName}`, import.meta.url), "utf8");
  expect(productionSql.replaceAll("\r\n", "\n")).toBe(nextSql);
  expect(digest).toBe("925d2f3be60114eba2876c57076af1a0d563d2c4482d48d79038ac85a9b49095");
  expect(
    nextSql
      .replace(/^--.*$/gm, "")
      .trim()
      .replace(/\s+/g, " "),
  ).toBe(
    "ALTER TABLE public.private_seat DROP CONSTRAINT private_seat_party_check, " +
      "ADD CONSTRAINT private_seat_fenghuo_check CHECK (seat BETWEEN 0 AND 7);",
  );
});

it.each(["非专库", "缺 007", "夹带 006", "旧摘要", "旧上限", "未验证", "无房内唯一"])(
  "008 遇到%s时拒绝启动及升级，不写入迁移",
  async (why) => {
    const { db, calls, history, fault, rules, seat } = await base(true);
    await migrateFenghuoBase(db);
    calls.length = 0;
    if (why === "非专库") fault.isolated = false;
    if (why === "缺 007") history.pop();
    if (why === "夹带 006") history.splice(5, 0, { name: "006_wallet.sql", digest });
    if (why === "旧摘要") history.splice(5, 1, { name, digest: nextDigest });
    if (why === "旧上限") seat.definition = "CHECK (((seat >= 0) AND (seat <= 3)))";
    if (why === "未验证") seat.valid = false;
    if (why === "无房内唯一") rules.pop();
    await expect(checkFenghuoSchema(db)).rejects.toThrow();
    await expect(migrateFenghuo(db)).rejects.toThrow();
    expect(calls).not.toContain(nextSql);
    expect(calls.slice(-2)).toEqual(["ROLLBACK", "release"]);
  },
);

it.each(["约束未变", "登记失败"])("008 迁移中%s时回滚，不提交半次升级", async (why) => {
  const { db, calls, fault } = await base(true);
  await migrateFenghuoBase(db);
  calls.length = 0;
  fault.skipAlter = why === "约束未变";
  fault.failInsert = why === "登记失败";
  await expect(migrateFenghuo(db)).rejects.toThrow();
  expect(calls).toContain(nextSql);
  expect(calls).not.toContain("COMMIT");
  expect(calls.slice(-2)).toEqual(["ROLLBACK", "release"]);
});

it.each(["非专库", "新摘要", "多余迁移", "错误上限", "旧约束名", "无账户主键"])(
  "已登记 008 遇到%s时拒绝启动及重跑",
  async (why) => {
    const { db, calls, history, fault, seat, rules } = await base(true);
    await migrateFenghuoBase(db);
    await migrateFenghuo(db);
    calls.length = 0;
    if (why === "非专库") fault.isolated = false;
    if (why === "新摘要") history.splice(6, 1, { name: nextName, digest });
    if (why === "多余迁移") history.push({ name: "009_unknown.sql", digest });
    if (why === "错误上限") seat.definition = "CHECK (((seat >= 0) AND (seat <= 8)))";
    if (why === "旧约束名") seat.name = "private_seat_party_check";
    if (why === "无账户主键") rules.splice(1, 1);
    await expect(checkFenghuoSchema(db)).rejects.toThrow();
    await expect(migrateFenghuo(db)).rejects.toThrow();
    expect(calls).not.toContain(nextSql);
    expect(calls.slice(-2)).toEqual(["ROLLBACK", "release"]);
  },
);

it("正式连接不能用临时迁移，临时连接也不能通过正式装配", async () => {
  const prod = await base();
  await expect(migrateFenghuoBase(prod.db)).rejects.toThrow("环境不匹配");
  await expect(migrateFenghuo(prod.db)).rejects.toThrow("环境不匹配");
  expect(prod.calls).not.toContain(sql);
  expect(prod.calls).not.toContain(nextSql);
  const temp = await base(true);
  await expect(checkProductionSevenSchema(temp.db)).rejects.toThrow("环境不匹配");
  await expect(migrateParty(temp.db)).rejects.toThrow("环境不匹配");
  await expect(checkPartySchema(temp.db)).rejects.toThrow("环境不匹配");
  expect(temp.calls).not.toContain(sql);
  const config = fenghuoDbConfig("a".repeat(48));
  expect(config).toMatchObject({
    host: "127.0.0.1",
    port: 55571,
    database: "odysseia_fenghuo_test",
  });
});

it("正式七款只读检查拒绝 007，不增改登记；核准 008 后原六款入口仍拒绝", async () => {
  const { db, calls, fault } = await base();
  await migrateParty(db);
  calls.length = 0;
  await expect(checkProductionSevenSchema(db)).rejects.toThrow("尚未应用");
  expect(calls.every((s) => s.startsWith("SELECT"))).toBe(true);
  await checkPartySchema(db);
  // 仅在模拟专库中执行迁移，再分别返回两种库身份。
  fault.isolated = true;
  await migrateFenghuo(db);
  await expect(checkProductionSevenSchema(db)).rejects.toThrow("环境不匹配");
  fault.isolated = false;
  calls.length = 0;
  await checkProductionSevenSchema(db);
  await expect(checkPartySchema(db)).rejects.toThrow("历史迁移");
  await expect(checkFenghuoSchema(db)).rejects.toThrow("环境不匹配");
  expect(calls.every((s) => s.startsWith("SELECT"))).toBe(true);
});

it.each(["摘要", "夹带 006", "上界", "未验证", "唯一性"])(
  "正式七款遇到 008 %s不符时只读拒绝",
  async (why) => {
    const { db, history, calls, fault, rules, seat } = await base(true);
    await migrateFenghuoBase(db);
    await migrateFenghuo(db);
    fault.isolated = false;
    if (why === "摘要") history.splice(6, 1, { name: nextName, digest });
    if (why === "夹带 006") history.splice(5, 0, { name: "006_wallet.sql", digest });
    if (why === "上界") seat.definition = "CHECK (((seat >= 0) AND (seat <= 8)))";
    if (why === "未验证") seat.valid = false;
    if (why === "唯一性") rules.pop();
    calls.length = 0;
    await expect(checkProductionSevenSchema(db)).rejects.toThrow();
    expect(calls.every((s) => s.startsWith("SELECT"))).toBe(true);
  },
);

import { randomBytes } from "node:crypto";
import { expect, it } from "vitest";
import { checkSchema, dbConfig, ensureAccount, migrate, openPool } from "../src/index.js";

it("并发迁移只登记一次，同一字符串身份跨服只建一户，重启后仍可读取", async () => {
  const config = dbConfig({ ...process.env, NODE_ENV: "test" });
  const db = openPool(config);
  const discordId = randomBytes(8).readBigUInt64BE().toString();
  try {
    await Promise.all([migrate(db), migrate(db)]);
    expect(await migrate(db)).toEqual([]);
    await checkSchema(db);
    const accounts = await Promise.all(
      ["100", "200", "100"].map((guildId) => ensureAccount(db, { discordId, guildId })),
    );
    expect(new Set(accounts).size).toBe(1);
    expect(accounts[0]).toMatch(/^[a-f0-9-]{36}$/);
    await expect(
      db.query("INSERT INTO account(discord_id) VALUES ($1)", [discordId]),
    ).rejects.toMatchObject({ code: "23505" });
    await expect(db.query("INSERT INTO account(discord_id) VALUES ('001')")).rejects.toMatchObject({
      code: "23514",
    });
    await expect(
      db.query("INSERT INTO account(discord_id) VALUES ('18446744073709551616')"),
    ).rejects.toMatchObject({ code: "23514" });
    await db.end();
    const reopened = openPool(config);
    try {
      expect(await migrate(reopened)).toEqual([]);
      const { rows } = await reopened.query(
        "SELECT id,discord_id FROM account WHERE discord_id=$1",
        [discordId],
      );
      expect(rows).toEqual([{ id: accounts[0], discord_id: discordId }]);
    } finally {
      await reopened.end();
    }
  } finally {
    if (!db.ended) await db.end();
  }
}, 20000);

it("迁移历史异常时中止，失败事务不写入账户表", async () => {
  const db = openPool({
    ...dbConfig({ ...process.env, NODE_ENV: "test" }),
    max: 1,
    options: "-c search_path=pg_temp",
  });
  try {
    await db.query("CREATE TEMP TABLE schema_migration(name text PRIMARY KEY,digest text)");
    await db.query("INSERT INTO schema_migration VALUES ('001_account.sql','invalid')");
    await expect(migrate(db)).rejects.toThrow("历史迁移版本或摘要不匹配");
    expect((await db.query("SELECT to_regclass('pg_temp.account') AS name")).rows).toEqual([
      { name: null },
    ]);
  } finally {
    await db.end();
  }
});

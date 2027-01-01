import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { DiscordIdentity } from "@odysseia/core/server";
import { Pool, type PoolConfig } from "pg";

export function dbConfig(env: NodeJS.ProcessEnv): PoolConfig {
  const mode = env.NODE_ENV;
  if (mode !== "development" && mode !== "test") throw Error("仅允许本地开发库或隔离测试库");
  if (env.DATABASE_URL || !/^[a-f0-9]{48}$/i.test(env.LOCAL_PG_PASSWORD ?? ""))
    throw Error("请核对本地数据库配置");
  const test = mode === "test";
  const testPort = env.LOCAL_TEST_PG_PORT ?? "55433";
  if (test && !["55433", "55501", "55511"].includes(testPort))
    throw Error("仅允许已约定的本地隔离测试端口");
  return {
    host: "127.0.0.1",
    port: test ? Number(testPort) : 55432,
    database: test ? "odysseia_test" : "odysseia_dev",
    user: "odysseia",
    password: env.LOCAL_PG_PASSWORD,
    max: 4,
    connectionTimeoutMillis: 2000,
    statement_timeout: 5000,
    query_timeout: 6000,
    idleTimeoutMillis: 10000,
    ssl: false,
    options: "-c search_path=public",
  };
}

export function openPool(config: PoolConfig, onError: () => void = () => {}) {
  const pool = new Pool(config);
  pool.on("error", onError);
  return pool;
}

// 按顺序只追加；发布时迁移文件与 dist 一起交付。
const migrations = [
  "001_account.sql",
  "002_web_auth.sql",
  "003_ban_version.sql",
  "004_upstream_revocation.sql",
  "005_private_rooms.sql",
].map((name) => {
  const sql = readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8").replaceAll(
    "\r\n",
    "\n",
  );
  return { name, sql, digest: createHash("sha256").update(sql).digest("hex") };
});

function verifiedCount(rows: { name: string; digest: string }[]) {
  for (const [i, row] of rows.entries()) {
    const expected = migrations[i];
    if (!expected || row.name !== expected.name || row.digest !== expected.digest)
      throw Error("历史迁移版本或摘要不匹配");
  }
  return rows.length;
}
const history = "SELECT name,digest FROM schema_migration ORDER BY name";

export async function migrate(pool: Pool): Promise<string[]> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(73101,1)");
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migration(
   name text PRIMARY KEY,digest text NOT NULL,applied_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
    const count = verifiedCount((await client.query(history)).rows);
    const pending = migrations.slice(count);
    for (const migration of pending) {
      await client.query(migration.sql);
      await client.query("INSERT INTO schema_migration(name,digest) VALUES ($1,$2)", [
        migration.name,
        migration.digest,
      ]);
    }
    await client.query("COMMIT");
    return pending.map((m) => m.name);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function checkSchema(pool: Pool) {
  if (verifiedCount((await pool.query(history)).rows) !== migrations.length)
    throw Error("存在未应用的迁移");
  await pool.query("SELECT state_hash,pre_hash,authorization_order FROM oauth_transaction LIMIT 0");
  await pool.query(
    "SELECT current_hash,session_id,upstream_revoked_order FROM web_session JOIN web_session_key ON id=session_id LIMIT 0",
  );
  await pool.query("SELECT id,discord_id,auth_ver,banned_until FROM account LIMIT 0");
}

/** 只接收已核验身份。准入来源不能成为账户的复合主键。 */
export async function ensureAccount(
  pool: Pool,
  identity: Pick<DiscordIdentity, "discordId" | "guildId">,
): Promise<string> {
  const values = [identity.discordId];
  const inserted = await pool.query<{ id: string }>(
    "INSERT INTO account(discord_id) VALUES ($1) ON CONFLICT(discord_id) DO NOTHING RETURNING id",
    values,
  );
  // 冲突事务提交后以新语句获取可见快照，不覆盖原授权和封禁。
  const row =
    inserted.rows[0] ??
    (await pool.query<{ id: string }>("SELECT id FROM account WHERE discord_id=$1", values))
      .rows[0];
  if (!row) throw Error("账户状态已变更");
  return row.id;
}

export { createAuthStore, purgeExpiredAuth } from "./web.js";

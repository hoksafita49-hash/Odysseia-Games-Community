import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Pool, PoolClient, PoolConfig } from "pg";

// 四桌的 index、CLI 和迁移目录保持 005。只有明确选择的装配加载扩展迁移。
function migration(directory: string, name: string) {
  const file = new URL(`../${directory}/${name}`, import.meta.url);
  const sql = readFileSync(file, "utf8").replaceAll("\r\n", "\n");
  return { name, sql, digest: createHash("sha256").update(sql).digest("hex") };
}

const base = [
  "001_account.sql",
  "002_web_auth.sql",
  "003_ban_version.sql",
  "004_upstream_revocation.sql",
  "005_private_rooms.sql",
].map((name) => migration("migrations", name));
const party = migration("party", "007_private_seat.sql");
if (party.digest !== "925d2f3be60114eba2876c57076af1a0d563d2c4482d48d79038ac85a9b49095")
  throw Error("六款席位迁移文件摘要不匹配");

type Reader = Pick<PoolClient, "query">;
const production = { database: "odysseia_production", port: 55581 } as const;
const fixture = { database: "odysseia_party_test", port: 55561 } as const;
const temporary = { database: "odysseia_fenghuo_test", port: 55571 } as const;
type Address = typeof production | typeof fixture | typeof temporary;

type DatabaseIdentity = {
  database: string;
  username: string;
  login: string;
  schema: string;
  version: number;
};

// 库名和用户由 PostgreSQL 自报。映射端口可能与实例内部端口不同，连接端口只由服务端固定配置提供。
async function checkDatabase(db: Reader, expected: Address) {
  const { rows } = await db.query<DatabaseIdentity>(
    `SELECT current_database() AS database, current_user AS username, session_user AS login,
      current_schema() AS schema, current_setting('server_version_num')::integer AS version`,
  );
  const row = rows[0];
  if (
    rows.length !== 1 ||
    !row ||
    row.database !== expected.database ||
    row.username !== "odysseia" ||
    row.login !== "odysseia" ||
    row.schema !== "public" ||
    !Number.isInteger(row.version) ||
    row.version < 180000 ||
    row.version >= 190000
  )
    throw Error("六款数据库环境不匹配");
}

// 每次建立物理连接均先核实实际库名与身份，再交给业务使用。
function poolConfig(address: Address, password: string): PoolConfig {
  if (typeof password !== "string" || !/^[a-f0-9]{48}$/i.test(password))
    throw Error("请核对六款数据库配置");
  return {
    host: "127.0.0.1",
    ...address,
    user: "odysseia",
    password,
    max: 4,
    connectionTimeoutMillis: 2000,
    statement_timeout: 5000,
    query_timeout: 6000,
    idleTimeoutMillis: 10000,
    ssl: false,
    options: "-c search_path=public",
    onConnect: (client) => checkDatabase(client, address),
  };
}
type Rule = { name: string; definition: string; valid: boolean };
type Migration = ReturnType<typeof migration>;

// 六款包仍可只携带 001–005 和 007，导入本模块不会读取 008。
let fenghuo: Migration | undefined;
function fenghuoMigration() {
  if (!fenghuo) {
    const file = migration("fenghuo", "008_private_seat.sql");
    if (file.digest !== "cca9b2960de38421e77e5892c0ccb4308667753f8a5399ab6b69d82bdc6a3d63")
      throw Error("烽火三国席位迁移文件摘要不匹配");
    fenghuo = file;
  }
  return fenghuo;
}

async function inspect(db: Reader, next?: Migration) {
  const { rows } = await db.query<{ name: string; digest: string }>(
    "SELECT name,digest FROM public.schema_migration ORDER BY name",
  );
  // 006_wallet 是另一分支。不得跳过、代填或接受未知记录。
  const prior = next ? [...base, party] : base;
  const applied = rows.length === prior.length + 1;
  const expected = applied ? [...prior, next ?? party] : prior;
  if (
    rows.length !== expected.length ||
    expected.some((m, i) => rows[i]?.name !== m.name || rows[i]?.digest !== m.digest)
  )
    throw Error(next ? "烽火三国历史迁移版本或摘要不匹配" : "六款历史迁移版本或摘要不匹配");

  // 保留 005 的身份列探针，不能为通过旧 checkSchema 隐藏 007 记录。
  await db.query("SELECT state_hash,pre_hash,authorization_order FROM oauth_transaction LIMIT 0");
  await db.query(
    "SELECT current_hash,session_id,upstream_revoked_order FROM web_session JOIN web_session_key ON id=session_id LIMIT 0",
  );
  await db.query("SELECT id,discord_id,auth_ver,banned_until FROM account LIMIT 0");
  const { rows: rules } = await db.query<Rule>(
    `SELECT c.conname AS name, pg_get_constraintdef(c.oid) AS definition,
        c.convalidated AND (c.contype='c' OR (i.indisunique AND i.indisready AND i.indisvalid)) AS valid
      FROM pg_catalog.pg_constraint c
      JOIN pg_catalog.pg_attribute a ON a.attrelid=c.conrelid AND a.attname='seat'
        AND a.attnotnull AND a.atttypid='smallint'::regtype
      LEFT JOIN pg_catalog.pg_index i ON i.indexrelid=c.conindid
      WHERE c.conrelid='public.private_seat'::regclass AND c.conrelid='private_seat'::regclass
        AND c.contype IN ('c','u','p')`,
  );
  const [check, maximum] =
    next && applied
      ? ["private_seat_fenghuo_check", 7]
      : next || applied
        ? ["private_seat_party_check", 4]
        : ["private_seat_seat_check", 3];
  if (
    rules.length !== 3 ||
    rules.some((r) => r.valid !== true) ||
    !rules.some((r) => r.definition === "PRIMARY KEY (account_id)") ||
    !rules.some((r) => r.definition === "UNIQUE (room_id, seat)") ||
    !rules.some(
      (r) =>
        r.name === check &&
        r.definition.replace(/[()]/g, "") === `CHECK seat >= 0 AND seat <= ${maximum}`,
    )
  )
    throw Error("私人房席位范围或唯一约束不匹配");
  return applied;
}

async function checkSchema(pool: Reader, address: Address, next?: Migration) {
  await checkDatabase(pool, address);
  if (!(await inspect(pool, next)))
    throw Error(next ? "尚未应用烽火三国席位迁移" : "尚未应用六款席位迁移");
}

// 空库先用原 migrate 建到 005，业务启动只读检查，绝不触发迁移。
async function migrate(pool: Pool, address: Address, next?: Migration): Promise<string[]> {
  const target = next ?? party;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await checkDatabase(client, address);
    await client.query("SELECT pg_advisory_xact_lock(73101,1)");
    const applied = await inspect(client, next);
    if (!applied) {
      await client.query(target.sql);
      await client.query("INSERT INTO public.schema_migration(name,digest) VALUES ($1,$2)", [
        target.name,
        target.digest,
      ]);
      await checkSchema(client, address, next);
    }
    await client.query("COMMIT");
    return applied ? [] : [target.name];
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

// 只导出已绑定目标的入口，旧环境参数或连接串不能改变目标。
function storage(address: Address) {
  return {
    config(...args: [password: string]) {
      if (args.length !== 1) throw Error("六款数据库只接收口令");
      return poolConfig(address, args[0]);
    },
    async check(...args: [pool: Reader]) {
      if (args.length !== 1) throw Error("六款数据库只接收连接");
      await checkSchema(args[0], address);
    },
    async upgrade(...args: [pool: Pool]) {
      if (args.length !== 1) throw Error("六款数据库只接收连接");
      return migrate(args[0], address);
    },
  };
}

export const {
  config: partyDbConfig,
  check: checkPartySchema,
  upgrade: migrateParty,
} = storage(production);

// 正式七款仍复用原连接。只读核验完整 008，禁止在业务进程里升级或降级。
export async function checkProductionSevenSchema(...args: [pool: Reader]) {
  if (args.length !== 1) throw Error("正式七款只接收连接");
  await checkSchema(args[0], production, fenghuoMigration());
}

// 仅供临时合成测试；即使误给正式连接，读写前也会拒绝。
export const {
  config: fixturePartyDbConfig,
  check: checkFixturePartySchema,
  upgrade: migrateFixtureParty,
} = storage(fixture);

// 只有该独立库可以生成 007 测试基线，再按需升级到 008；旧入口不接受其连接。
export const {
  config: fenghuoDbConfig,
  check: checkFenghuoBase,
  upgrade: migrateFenghuoBase,
} = storage(temporary);

export async function checkFenghuoSchema(...args: [pool: Reader]) {
  if (args.length !== 1) throw Error("烽火三国只接收临时专库连接");
  return checkSchema(args[0], temporary, fenghuoMigration());
}

export async function migrateFenghuo(...args: [pool: Pool]) {
  if (args.length !== 1) throw Error("烽火三国只接收临时专库连接");
  return migrate(args[0], temporary, fenghuoMigration());
}

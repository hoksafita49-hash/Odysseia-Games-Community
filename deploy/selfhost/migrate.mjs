// 仅在专库上显式执行。已升级数据库只做完整性检查，不把 007 交回 005 迁移器。
import { readFileSync } from "node:fs";
// biome-ignore lint/style/noRestrictedImports: 自托管启动器在未安装工作区依赖的宿主或独立镜像中直接加载对应版本。
import { migrate, openPool } from "../../packages/database/dist/index.js";
import {
  checkPartySchema,
  migrateParty,
  partyDbConfig,
  // biome-ignore lint/style/noRestrictedImports: 自托管启动器在未安装工作区依赖的宿主或独立镜像中直接加载对应版本。
} from "../../packages/database/dist/party.js";

async function run() {
  const password = readFileSync("/run/secrets/postgresPassword", "utf8").trim();
  const pool = openPool(partyDbConfig(password));
  try {
    const exists = (
      await pool.query("SELECT to_regclass('public.schema_migration') is not null AS present")
    ).rows[0].present;
    if (!exists) {
      const { rows } = await pool.query(
        "SELECT count(*)::int AS n FROM pg_tables WHERE schemaname='public'",
      );
      if (rows[0].n !== 0) throw Error();
    }
    const count = exists
      ? (await pool.query("SELECT count(*)::int AS n FROM schema_migration")).rows[0].n
      : 0;
    const base = count <= 5 ? await migrate(pool) : [];
    const last = await migrateParty(pool);
    await checkPartySchema(pool);
    console.log("schema 007 OK, applied", base.length + last.length);
  } finally {
    await pool.end();
  }
}
await run().catch(() => {
  console.error("专库版本、权限或迁移摘要错误。已停止，禁止删库重建。");
  process.exitCode = 1;
});

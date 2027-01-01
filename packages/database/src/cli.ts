import { dbConfig, migrate, openPool } from "./index.js";

async function main() {
  const pool = openPool(dbConfig(process.env));
  try {
    const applied = await migrate(pool);
    console.log(applied.length ? `已应用迁移 ${applied.join(", ")}` : "数据库已是最新版本");
  } finally {
    await pool.end();
  }
}
main().catch(() => {
  console.error("迁移失败，请检查环境、数据库连接和历史版本。");
  process.exitCode = 1;
});

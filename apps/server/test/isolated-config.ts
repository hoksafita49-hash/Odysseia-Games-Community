import { randomUUID } from "node:crypto";
import { openPool } from "@odysseia/database";
import type { TestContext } from "vitest";
import { readConfig } from "../src/index.js";

/** 每次调用独占一个测试模式。所有池仅搜索该模式，不能回退读取 public 的快照。 */
export async function isolatedConfig(onTestFinished: TestContext["onTestFinished"]) {
  const config = readConfig({ ...process.env, NODE_ENV: "test" });
  if (config.mode !== "test" || config.database.database !== "odysseia_test")
    throw Error("只允许隔离测试库");
  const schema = `test_room_${randomUUID().replaceAll("-", "")}`;
  const admin = openPool(config.database);
  let created = false;
  onTestFinished(async () => {
    try {
      // 只回收本用例创建的随机模式，隔离不依赖清理时机。
      if (created) await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    } finally {
      await admin.end();
    }
  });
  await admin.query(`CREATE SCHEMA ${schema}`);
  created = true;
  config.database.options = `-c search_path=${schema}`;
  return config;
}

export async function setupBoth<T>(setup: () => Promise<T>) {
  const tasks = [setup(), setup()] as const;
  try {
    return await Promise.all(tasks);
  } catch (firstError) {
    // 测试退出后 Vitest 会固定回收钩子列表，先等另一侧完成资源登记。
    await Promise.allSettled(tasks);
    throw firstError;
  }
}

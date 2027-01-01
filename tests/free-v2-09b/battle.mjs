// 在仓库根运行 node tests/free-v2-09b/battle.mjs。
// 只为本文件指定的用例编译 Vue 客户端模板，仓库默认的 SSR 测试环境保持不变。
export default {
  name: "sichuan-flow",
  viteEnvironment: "client",
  setup() {
    return { teardown() {} };
  },
};

if (import.meta.main) {
  const { startVitest } = await import("vitest/node");
  const spec = "apps/web/test/state-m2-battle.client.ts";
  const test = await startVitest([spec], {
    environment: "./tests/free-v2-09b/battle.mjs",
    include: [spec],
    watch: false,
    maxWorkers: 1,
    fileParallelism: false,
  });
  await test.close();
}

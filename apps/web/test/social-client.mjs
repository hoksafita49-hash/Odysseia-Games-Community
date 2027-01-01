// 仅为抽屉合成测试编译客户端模板。运行在内存中，不加载浏览器或打开端口。
export default {
  name: "social-client",
  viteEnvironment: "client",
  setup() {
    return { teardown() {} };
  },
};

if (import.meta.main) {
  const { startVitest } = await import("vitest/node");
  const spec = "apps/web/test/social-drawer.client.ts";
  const run = await startVitest([spec], {
    environment: "./apps/web/test/social-client.mjs",
    include: [spec],
    watch: false,
    fileParallelism: false,
    maxWorkers: 1,
  });
  await run.close();
}

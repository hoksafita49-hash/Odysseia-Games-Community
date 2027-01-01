// 将浏览器验证与 Vitest 的用例发现分开。
// 本套件用 Playwright 单独运行界面原型，不代表正式联机验收。
if (process.env.VITEST) {
  const { test } = await import("vitest");
  test.skip("D 原型需在配套工作区单独执行 pnpm test:e2e");
} else {
  await import("./prototype.js");
}

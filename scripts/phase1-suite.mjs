import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

// 在已构建的完整组合中串行执行，各进程独立退出。后续成功不得覆盖先前失败。
assert.ok(!existsSync(".env"), "请使用无 .env 的独立副本");
const flags = process.argv.slice(2);
assert.ok(
  flags.every((flag) => flag === "--chrome-ui"),
  "仅支持 --chrome-ui",
);
const channel = flags.includes("--chrome-ui") ? "chrome" : "chromium";
const env = { ...process.env, WEB_BROWSER: channel };
delete env.QA_CHANNEL;
const jobs = [
  ["01 双页 HTTP", "--test", "apps/server/test/cookie.browser.ts"],
  ["03 页面", "apps/web/test/browser.mjs"],
  ["正式 Web", "tests/phase1/release.mjs", "--chromium", "--web-only"],
  ["D 原型", "node_modules/@playwright/test/cli.js", "test", "--workers=1", "--reporter=list"],
  ["Bot QA", "--test", "tests/phase1/bot.qa.mjs"],
  ["故障恢复", "scripts/phase1-recovery.ts"],
  ["隔离 OAuth", "scripts/phase1-recovery.ts", "--oauth", "--chromium"],
  ["共享 Cookie", "scripts/phase1-recovery.ts", "--race", "--chromium"],
  ["正式产物", "tests/phase1/release.mjs", "--chromium"],
];
const failures = [];
console.log("主浏览器", channel, "独立验收使用 Chromium");
for (const [name, ...args] of jobs) {
  console.log("开始", name);
  const result = spawnSync(process.execPath, args, { env, stdio: "inherit", windowsHide: true });
  const code = result.status ?? result.signal ?? "启动失败";
  console.log("结束", name, "退出码", code);
  if (code !== 0) failures.push(name);
}
console.log("完整组合执行", jobs.length, "组，失败", failures.length, ...failures);
if (failures.length) process.exitCode = 1;

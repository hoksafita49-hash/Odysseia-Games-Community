import { mkdtempSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { exclusive, isCI, plan } from "./local-run.js";

it("不同工作树共用本机重任务名，冲突立即拒绝，失败后可重新取得", async () => {
  const root = mkdtempSync(join(tmpdir(), "ody-slot-test-"));
  const dir = join(root, "heavy");
  const failure = Error("模拟构建中止");
  try {
    const run = exclusive(dir, async () => {
      await expect(exclusive(dir, async () => 1)).rejects.toThrow("已占用");
      await expect(exclusive(join(root, "server"), async () => 2)).resolves.toBe(2);
      await expect(exclusive(dir, async () => 3)).rejects.toThrow("已占用");
      throw failure;
    });
    await expect(run).rejects.toBe(failure);
    await expect(exclusive(dir, async () => 4)).resolves.toBe(4);
  } finally {
    rmdirSync(root);
  }
});

it("开发和迁移只构建所需引用，完整构建和 CI 保留 Web", () => {
  const local = plan(false);
  const ci = plan(true);
  expect(local["build:four-web"].build).toEqual([
    [expect.stringMatching(/typescript.*tsc$/), "-b", "packages/core"],
    ["build-web.mjs", "--four"],
  ]);
  expect(local.dev.build).toEqual([
    [expect.stringMatching(/typescript.*tsc$/), "-b", "apps/server"],
  ]);
  expect(local.migrate.build).toEqual([
    [expect.stringMatching(/typescript.*tsc$/), "-b", "packages/database"],
  ]);
  for (const job of [ci.dev, ci.migrate, ci["test:integration"], ci.build, local.build]) {
    expect(job.build).toEqual([
      [expect.stringMatching(/typescript.*tsc$/), "-b"],
      ["build-web.mjs"],
    ]);
  }
  for (const task of ["test", "test:integration", "module-test"] as const) {
    expect(local[task].run).toEqual([...ci[task].run, "--maxWorkers=1"]);
    expect(ci[task].run).not.toContain("--maxWorkers=1");
    for (const args of [["--maxWorkers=2"], ["--maxWorkers", "2"], ["--max-workers=2"]]) {
      expect(plan(false, args)[task].run).toEqual(ci[task].run);
    }
  }
  expect(ci["test:e2e"].run).toEqual(local["test:e2e"].run);
  expect(ci["module-test"].run).not.toContain("--maxWorkers=1");
  expect(local["module-test"].run).toContain("--maxWorkers=1");
  expect(local.start.slot).toBe(local.dev.slot);
  expect(local["dev:web"].slot).toBe(local["module-web"].slot);
});

it("隔离恢复直接调用 Vitest 时即使没有 CI 变量也不覆盖原并发", async () => {
  vi.stubEnv("CI", undefined);
  try {
    const { default: config } = await import("./vitest.config.js");
    expect(config).toHaveProperty("test.include");
    expect(config).not.toHaveProperty("test.maxWorkers");
  } finally {
    vi.unstubAllEnvs();
  }
});

it("本地假值仍启用互斥，仅实际 CI 使用原计划", () => {
  for (const value of [undefined, "", "0", "false", " FALSE "]) expect(isCI(value)).toBe(false);
  for (const value of ["true", "1"]) expect(isCI(value)).toBe(true);
});

it("类型检查只向最后一步原样转交参数，保留空格和未知选项供编译器判断", () => {
  const args = ["--extendedDiagnostics", "--unknown-option", "a b"];
  for (const ci of [false, true]) {
    const original = plan(ci).typecheck.build;
    const actual = plan(ci, args).typecheck.build;
    expect(actual.slice(0, -1)).toEqual(original.slice(0, -1));
    expect(actual.at(-1)).toEqual([...(original.at(-1) ?? []), ...args]);
  }
});

it.each([
  [undefined, false],
  ["0", false],
  ["false", false],
  ["true", true],
  ["1", true],
] as const)("Playwright 与本机互斥采用相同的 CI 判定：%s", async (value, ci) => {
  vi.stubEnv("CI", value);
  try {
    vi.resetModules();
    const { default: config } = await import("./playwright.config.js");
    expect(isCI(value)).toBe(ci);
    expect(config.forbidOnly).toBe(ci);
    if (ci) expect(config).not.toHaveProperty("workers");
    else expect(config.workers).toBe(1);
    expect(config.testDir).toBe("./tests");
    expect(config.testMatch).toBe("**/*.spec.{ts,mts,js,mjs}");
  } finally {
    vi.unstubAllEnvs();
    vi.resetModules();
  }
});

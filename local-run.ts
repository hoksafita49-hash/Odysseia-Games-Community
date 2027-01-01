import { spawn } from "node:child_process";
import { mkdirSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { isCI } from "./ci-mode.mjs";

// 同一用户的工作树共享临时目录。只释放本次取得的空目录，不探测或终止冲突进程。
export async function exclusive<T>(dir: string, work: () => Promise<T>): Promise<T> {
  try {
    mkdirSync(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw Error("本机任务已占用，请先核对其他工作树和 docs/DEVELOPMENT.md 中的异常退出说明");
    }
    throw error;
  }
  try {
    return await work();
  } finally {
    rmdirSync(dir);
  }
}

const tool = (path: string) => resolve(import.meta.dirname, "node_modules", path);
const tsc = tool("typescript/bin/tsc");
const vitest = tool("vitest/vitest.mjs");
const vite = tool("vite/bin/vite.js");
const envFile = "--env-file-if-exists=.env";

interface Job {
  build?: string[][];
  run?: string[];
  slot?: "server" | "web";
}

export { isCI };

export function plan(ci: boolean, args: readonly string[] = []) {
  // 恢复专项清理环境后直接调用 Vitest，不能在共享配置里根据 CI 缺失推断本机模式。
  const workerSet = args.some((arg) => /^--max(?:Workers|-workers)(?:=|$)/.test(arg));
  const workers = ci || workerSet ? [] : ["--maxWorkers=1"];
  const workspace = [tsc, "-b"];
  const full = [workspace, ["build-web.mjs"]];
  const server = [envFile, "apps/server/dist/main.js"];
  const config = ["--config", "../../vite.config.ts"];
  const incremental = (name: string) =>
    ci ? [] : ["--incremental", "--tsBuildInfoFile", `.cache/${name}.tsbuildinfo`];
  return {
    build: { build: full },
    "build:four-web": {
      build: [
        [...workspace, "packages/core"],
        ["build-web.mjs", "--four"],
      ],
    },
    "build:six-web": {
      build: [
        [...workspace, "packages/core"],
        ["build-web.mjs", "--six"],
      ],
    },
    "build:seven-web": {
      build: [
        [...workspace, "packages/core", "games/fenghuo-sanguo"],
        ["build-web.mjs", "--seven"],
      ],
    },
    typecheck: {
      build: [
        workspace,
        [tsc, "-p", "tsconfig.tests.json", ...incremental("tests")],
        [
          tool("vue-tsc/bin/vue-tsc.js"),
          "-p",
          "tsconfig.web.json",
          "--noEmit",
          ...incremental("web"),
          ...args,
        ],
      ],
    },
    test: {
      build: [workspace],
      run: [vitest, "run", "--exclude", "**/*.integration.test.*", ...workers],
    },
    "test:integration": {
      build: full,
      run: [envFile, vitest, "run", "integration.test.ts", ...workers],
    },
    "test:e2e": { run: [tool("@playwright/test/cli.js"), "test", "tests"] },
    migrate: {
      build: ci ? full : [[...workspace, "packages/database"]],
      run: [envFile, "packages/database/dist/cli.js"],
    },
    dev: { slot: "server", build: ci ? full : [[...workspace, "apps/server"]], run: server },
    start: { slot: "server", run: server },
    "dev:web": { slot: "web", run: [vite] },
    "module-web": { slot: "web", run: [vite, ...config] },
    "module-vite": { run: [vite, "build", ...config] },
    "module-build": { run: workspace },
    "module-test": { run: [vitest, "run", ...workers] },
    "qa:y03": { run: ["scripts/y03-qa.mjs"] },
    "qa:phase1": { run: ["scripts/phase1-suite.mjs"] },
  } satisfies Record<string, Job>;
}

// 不经过 shell。Windows 前台子进程共享控制台的 Ctrl+C，POSIX 只向本次新进程组转发。
async function execute(args: string[]) {
  const windows = process.platform === "win32";
  let cancelled = false;
  const child = spawn(process.execPath, args, {
    stdio: "inherit",
    windowsHide: !process.stdin.isTTY,
    detached: !windows,
  });
  const forward = (signal: NodeJS.Signals) => {
    cancelled = true;
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
    if (windows) {
      if (signal !== "SIGINT" || !process.stdin.isTTY) child.kill(signal);
    } else {
      try {
        process.kill(-child.pid, signal);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
    }
  };
  const interrupt = () => forward("SIGINT");
  const terminate = () => forward("SIGTERM");
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", terminate);
  try {
    await new Promise<void>((ok, fail) => {
      child.once("error", fail);
      child.once("close", (code, signal) => {
        if (!cancelled && code === 0) ok();
        else {
          process.exitCode = cancelled ? 130 : (code ?? 1);
          fail(Error(`任务未完成（${signal ?? code}）`));
        }
      });
    });
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", terminate);
  }
}

async function main() {
  const [name, ...args] = process.argv.slice(2);
  const ci = isCI(process.env.CI);
  const commands: Record<string, Job> = plan(ci, args);
  const job = name && Object.hasOwn(commands, name) ? commands[name] : undefined;
  if (!job) throw Error("未知工程命令");
  const lock = (slot: string, work: () => Promise<void>) =>
    ci ? work() : exclusive(join(tmpdir(), `odysseia-${slot}.lock`), work);
  const prepare = async () => {
    for (const step of job.build ?? []) await execute(step);
  };
  const run = async () => {
    if (job.run) await execute([...job.run, ...args]);
  };
  if (job.slot) {
    // 常驻服务只在编译期间持有重任务锁，启动后仍保护同类服务。
    return lock(job.slot, async () => {
      if (job.build) await lock("heavy", prepare);
      await run();
    });
  }
  await lock("heavy", async () => {
    await prepare();
    await run();
  });
}
if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "工程命令失败");
    process.exitCode ??= 1;
  });
}

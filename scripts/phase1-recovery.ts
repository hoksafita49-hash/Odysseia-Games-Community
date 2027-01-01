import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

assert.ok(
  existsSync("apps/server/dist/main.js") && !existsSync(".env"),
  "请在已构建且没有 .env 的独立副本运行",
);
const options = new Set(process.argv.slice(2));
for (const name of options)
  assert.ok(["--oauth", "--race", "--chromium", "--b", "--b4"].includes(name), "未知验证选项");
assert.ok(
  !(options.has("--oauth") && options.has("--race")),
  "两组需要各自的空库，请分开调用或运行 phase1-suite.mjs",
);
const engine = options.has("--chromium") ? ["--chromium"] : [];
assert.ok(
  !engine.length || options.has("--oauth") || options.has("--race"),
  "请指定 --oauth 或 --race",
);
const project = `odysseia-qa11-${randomBytes(8).toString("hex")}`;
const env: NodeJS.ProcessEnv = {
  QA_PROJECT: project,
  NODE_ENV: "test",
  LOCAL_PG_PASSWORD: randomBytes(24).toString("hex"),
  LOCAL_REDIS_PASSWORD: randomBytes(24).toString("hex"),
  COMPOSE_DISABLE_ENV_FILE: "1",
  NO_COLOR: "1",
};
for (const key of [
  "PATH",
  "SystemRoot",
  "HOME",
  "USERPROFILE",
  "TEMP",
  "TMP",
  "LOCALAPPDATA",
  "APPDATA",
  "SystemDrive",
  "ProgramData",
  "ComSpec",
  "PLAYWRIGHT_BROWSERS_PATH",
]) {
  if (process.env[key]) env[key] = process.env[key];
}

// 只输出预定义诊断，不回显原始错误、命令参数、配置、环境或容器日志。
function diagnosis(stderr: string | undefined) {
  for (const message of [
    "unknown flag: --wait",
    "unknown flag: --pull",
    "unknown flag: --profile",
    "port is already allocated",
    "address already in use",
    "no such container",
    "no such image",
    "cannot connect to the docker daemon",
    "permission denied",
    "unhealthy",
  ]) {
    if (stderr?.toLowerCase().includes(message)) return message;
  }
  return "无白名单诊断";
}
function version(value: string) {
  return /^v?\d{1,3}\.\d{1,3}\.\d{1,4}(?:-desktop\.\d{1,3})?$/.test(value) ? value : "版本格式未知";
}
function run(name: string, bin: string, args: string[], input?: string) {
  const result = spawnSync(bin, args, {
    env,
    encoding: "utf8",
    timeout: name === "授权联测" ? 240000 : 100000,
    input,
    windowsHide: true,
  });
  if (result.status !== 0) {
    if (bin === "docker") {
      const status =
        result.status ??
        (result.error && "code" in result.error && result.error.code === "ETIMEDOUT"
          ? "超时"
          : "进程异常");
      console.error(name, "退出状态", status, diagnosis(result.stderr));
    }
    // 仅输出测试位置，浏览器异常可能包含临时查询串。
    const location = result.stderr?.match(
      /(?:oauth|redirect|storage|race|provider|issuer|loopback|b-fixture|b-regression|b4)\.(?:mjs|ts):\d+:\d+/g,
    );
    if (location) console.error(location.join(" "));
    if (name === "授权联测")
      console.error(
        result.stdout
          ?.split("\n")
          .filter(
            (s) =>
              s.includes("通过") ||
              s.startsWith("I1 ") ||
              s.startsWith("I8 ") ||
              /^B[1234] /.test(s),
          )
          .join("\n"),
      );
    throw Error(`${name} 失败，退出码 ${result.status ?? result.error?.name}`);
  }
  return result.stdout.trim();
}
const endpoint = run("本机检查", "docker", [
  "context",
  "inspect",
  "--format",
  "{{.Endpoints.docker.Host}}",
]);
assert.match(endpoint, /^(npipe:\/\/\/\/\.\/pipe\/docker|unix:\/\/\/)/);

console.log(
  "Docker CLI",
  version(run("Docker 版本", "docker", ["version", "--format", "{{.Client.Version}}"])),
  "Compose",
  version(run("Compose 版本", "docker", ["compose", "version", "--short"])),
);

async function freePort() {
  const reservation = createServer().listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const address = reservation.address();
  assert.ok(address && typeof address === "object");
  reservation.close();
  await once(reservation, "close");
  assert.ok(![55432, 55433, 56379, 56380].includes(address.port));
  return String(address.port);
}
// Docker 启停时可能重新分配匿名宿主端口，先选空闲端口再固定到独立项目。
const source = readFileSync("compose.yaml", "utf8");
const native = source.includes("LOCAL_TEST_PG_PORT") && source.includes("LOCAL_TEST_REDIS_PORT");
const pgPort = native ? "55511" : await freePort();
const redisPort = native ? "56511" : await freePort();
if (native) {
  env.LOCAL_TEST_PG_PORT = pgPort;
  env.LOCAL_TEST_REDIS_PORT = redisPort;
}
const yaml = source
  .replace("127.0.0.1:55433:5432", `127.0.0.1:${pgPort}:5432`)
  .replace("127.0.0.1:56380:6379", `127.0.0.1:${redisPort}:6379`);
assert.ok(!yaml.includes(":55433:") && !yaml.includes(":56380:"));
function compose(...args: string[]) {
  return run(
    `Compose ${args[0]}`,
    "docker",
    ["compose", "-p", project, "--profile", "test", "-f", "-", ...args],
    yaml,
  );
}
// 固定到本次已运行的容器。显式检查归属与健康，不依赖 Compose start --wait 的版本行为。
function ownedContainer(service: string) {
  const id = compose("ps", "-q", service);
  assert.match(id, /^[a-f0-9]{12,64}$/);
  const owner = run("容器归属", "docker", [
    "inspect",
    "--type",
    "container",
    "--format",
    '{{index .Config.Labels "com.docker.compose.project"}}/{{index .Config.Labels "com.docker.compose.service"}}',
    id,
  ]);
  assert.equal(owner, `${project}/${service}`);
  return id;
}
async function restartDependency(id: string, service: string) {
  run(`${service} 启动`, "docker", ["start", id]);
  console.log(service, "容器启动命令退出 0，等待健康检查");
  const deadline = Date.now() + 75000;
  do {
    const state = run(`${service} 健康检查`, "docker", [
      "inspect",
      "--type",
      "container",
      "--format",
      "{{.State.Health.Status}}",
      id,
    ]);
    if (state === "healthy") {
      assert.equal(ownedContainer(service), id);
      console.log(service, "原容器健康检查通过，开始核验服务恢复");
      return;
    }
    if (state !== "starting") throw Error(`${service} 健康检查未通过`);
    await delay(500);
  } while (Date.now() < deadline);
  throw Error(`${service} 等待健康超时`);
}
function mapped(service: string, port: string) {
  const address = compose("port", service, port);
  assert.match(address, /^127\.0\.0\.1:\d+$/);
  return address.split(":")[1];
}
function sql(query: string) {
  return compose(
    "exec",
    "-T",
    "postgres-test",
    "psql",
    "-U",
    "odysseia",
    "-d",
    "odysseia_test",
    "-At",
    "-v",
    "ON_ERROR_STOP=1",
    "-c",
    query,
  );
}
const account = "SELECT id FROM account ORDER BY id";
const migrate = () => run("迁移", process.execPath, ["packages/database/dist/cli.js"]);

async function exercise() {
  env.PORT = await freePort();
  if (!native) env.NODE_OPTIONS = `--import=${new URL("phase1-ports.ts", import.meta.url).href}`;
  const child = spawn(process.execPath, ["apps/server/dist/main.js"], {
    env,
    windowsHide: true,
    stdio: ["ignore", "pipe", "ignore"],
  });
  const closed = once(child, "close");
  let listening = false;
  child.stdout.on("data", (chunk) => {
    if (chunk.toString().includes("Server listening")) listening = true;
  });
  const base = `http://127.0.0.1:${env.PORT}`;
  async function verify(path: string, status: number, code?: string) {
    const res = await fetch(base + path, { signal: AbortSignal.timeout(12000), redirect: "error" });
    assert.equal(res.status, status, path);
    assert.equal(res.headers.get("cache-control"), "no-store");
    const body = await res.json();
    if (code) {
      assert.equal(body.ok, false);
      assert.equal(body.error.code, code);
      assert.equal(body.requestId, res.headers.get("x-request-id"));
    } else assert.deepEqual(body, { status: path === "/health" ? "ok" : "ready" });
  }
  async function check(label: string, ready: boolean) {
    await verify("/health", 200);
    await verify("/ready", ready ? 200 : 503, ready ? undefined : "NOT_READY");
    await verify("/api/v1/session", 401, "UNAUTHORIZED");
    console.log(`${label} · 存活 200，就绪 ${ready ? 200 : 503}，未登录 401`);
  }
  try {
    for (let i = 0; i < 100 && !listening && child.exitCode === null; i++) await delay(100);
    assert.ok(listening, "构建产物未在独占端口启动");
    assert.equal(sql("SELECT to_regclass('public.account') IS NULL"), "t");
    await check("空库", false);
    assert.match(migrate(), /已应用迁移 001_account.sql/);
    assert.match(migrate(), /数据库已是最新版本/);
    assert.equal(sql("SELECT count(*) FROM schema_migration WHERE name='001_account.sql'"), "1");
    await check("两次迁移后", true);
    assert.equal(sql(account), "");
    const verification = run("两池并发与会话存储", process.execPath, ["tests/phase1/storage.ts"]);
    assert.ok(verification.includes("SQL 仅一户"));
    if (native) assert.ok(verification.includes("封禁通过"));
    console.log(verification);
    const report = `node_modules/.cache/${project}.json`;
    run("基线集成", process.execPath, [
      "node_modules/vitest/vitest.mjs",
      "run",
      "integration.test.ts",
      "--reporter=json",
      `--outputFile=${report}`,
    ]);
    const tests = JSON.parse(readFileSync(report, "utf8"));
    unlinkSync(report);
    assert.ok(
      tests.success && tests.numPassedTests >= (native ? 8 : 3) && tests.numPendingTests === 0,
    );
    console.log(`基线集成 ${tests.numPassedTests} 项通过`);
    // 各组独立运行，场景失败也应完成依赖停启和清理。子进程错误仅保留脱敏标记。
    const failures: string[] = [];
    function browserCase(name: string, args: string[], marker: string) {
      try {
        assert.ok(native, "需要独立测试端口");
        const summary = run("授权联测", process.execPath, [...args, ...engine]);
        assert.ok(summary.includes(marker));
        console.log(summary);
      } catch {
        failures.push(name);
        console.error(name, "失败，继续独立检查");
      }
    }
    if (options.has("--race"))
      browserCase("会话竞态", ["tests/phase1/oauth.mjs", "--race"], "I1 会话竞态通过");
    if (options.has("--oauth")) {
      browserCase("隔离授权", ["tests/phase1/oauth.mjs"], "服务端日志脱敏通过");
      browserCase("正式装配", ["tests/phase1/provider.mjs"], "正式适配器动态装配");
    }
    if (options.has("--b") || options.has("--oauth"))
      browserCase("限流、定位与提示", ["tests/phase1/b-regression.mjs"], "B 专项通过");
    if (options.has("--b4") || options.has("--oauth"))
      browserCase("撤权后首次重登", ["tests/phase1/b4.mjs"], "B4 专项通过");
    const before = sql(account);
    assert.ok(before.split("\n").length >= 2);
    for (const service of ["redis-test", "postgres-test"]) {
      const id = ownedContainer(service);
      try {
        run(`${service} 停止`, "docker", ["stop", id]);
        await check(`${service} 停止`, false);
      } catch {
        failures.push(`${service} 停止`);
        console.error(service, "停机检查失败");
      } finally {
        await restartDependency(id, service);
      }
      assert.equal(mapped("postgres-test", "5432"), pgPort);
      assert.equal(mapped("redis-test", "6379"), redisPort);
      try {
        await check(`${service} 恢复`, true);
        assert.ok(sql(account) === before, "依赖重启后账户集合发生变化");
      } catch {
        failures.push(`${service} 恢复`);
        console.error(service, "恢复或账户核对失败");
      }
    }
    assert.match(migrate(), /数据库已是最新版本/);
    if (!failures.some((name) => name.includes("-test")))
      console.log("同一服务进程恢复，账户 UUID 保持一致，迁移无新增");
    if (failures.length) throw Error(`未通过的独立检查 ${failures.join("、")}`);
  } finally {
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), 10000);
    const [code] = await closed;
    clearTimeout(timer);
    if (process.platform !== "win32") assert.equal(code, 0);
  }
}

console.log("独立项目", project);
const config = JSON.parse(compose("config", "--format", "json"));
assert.equal(config.name, project);
for (const [service, port] of [
  ["postgres-test", pgPort],
  ["redis-test", redisPort],
] as const) {
  const [binding] = config.services[service].ports;
  assert.equal(binding.host_ip, "127.0.0.1");
  assert.equal(String(binding.published), port);
}
for (const [name, v] of Object.entries(config.volumes) as [
  string,
  { name: string; external?: boolean },
][]) {
  assert.ok(!v.external && v.name === `${project}_${name}`);
}
try {
  compose("up", "-d", "--wait", "--pull", "never", "postgres-test", "redis-test");
  console.log("Compose up 退出 0，初始容器健康检查通过");
  env.QA_PG_PORT = mapped("postgres-test", "5432");
  env.QA_REDIS_PORT = mapped("redis-test", "6379");
  assert.equal(env.QA_PG_PORT, pgPort);
  assert.equal(env.QA_REDIS_PORT, redisPort);
  console.log("测试回环端口", env.QA_PG_PORT, env.QA_REDIS_PORT);
  await exercise();
} finally {
  delete env.NODE_OPTIONS;
  compose("down", "--volumes");
  for (const kind of ["container", "network", "volume"]) {
    const args = kind === "container" ? ["-a"] : [];
    assert.equal(
      run("残留检查", "docker", [
        kind,
        "ls",
        ...args,
        "-q",
        "--filter",
        `label=com.docker.compose.project=${project}`,
      ]),
      "",
    );
  }
  console.log("本次容器、网络及卷无残留");
}

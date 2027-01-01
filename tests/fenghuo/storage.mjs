// 本机一次性验证。先构建 apps/server，再运行 NODE_ENV=test node tests/fenghuo/storage.mjs。
// 不拉取镜像，只复用自托管已锁定的版本。容器无主机挂载、数据只落内存，口令只经标准输入。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const local =
  process.platform === "win32"
    ? "npipe:////./pipe/dockerDesktopLinuxEngine"
    : "unix:///var/run/docker.sock";
const label = "org.odysseia.fenghuo-test";
const run = randomUUID();
const mine = [];
let stage = "检查本地条件";
function docker(args, input, mayFail = false) {
  const r = spawnSync("docker", ["--host", local, ...args], {
    input,
    encoding: "utf8",
    timeout: 30000,
    windowsHide: true,
  });
  if (r.status !== 0) {
    if (mayFail && [1, 2].includes(r.status)) return null;
    console.error(JSON.stringify({ stage, operation: args[0], exit: r.status }));
    throw Error("Docker");
  }
  return r.stdout.trim();
}
function container(who, port, limit, image, init) {
  const id = docker([
    "create",
    "--pull=never",
    "--label",
    `${label}=${run}`,
    "--name",
    `og-fh-${who}-${run}`,
    "--restart=no",
    "--log-driver=none",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--read-only",
    "--user",
    who,
    "--workdir=/tmp",
    "--tmpfs",
    `/tmp:rw,mode=1777,size=${limit}`,
    "--tmpfs",
    who === "postgres" ? "/var/lib/postgresql" : "/data",
    `--memory=${limit}`,
    "--cpus=1",
    "--pids-limit=96",
    "--publish",
    `127.0.0.1:${port}:${port}`,
    "--entrypoint",
    "/bin/sh",
    image,
    "-ec",
    init,
  ]);
  assert.match(id, /^[a-f0-9]{64}$/);
  mine.push(id);
  docker(["start", id]);
  return id;
}
async function checkPort(port) {
  const server = createServer();
  await new Promise((ok, err) => server.once("error", err).listen(port, "127.0.0.1", ok));
  await new Promise((ok, err) => server.close((e) => (e ? err(e) : ok())));
}
async function waitFor(id, command, ready) {
  for (let turn = 0; turn < 40; turn++) {
    const output = docker(["exec", id, ...command], undefined, true);
    if (output !== null && ready(output)) return;
    await delay(250);
  }
  throw Error("就绪超时");
}
function child(args, input) {
  const env = { NODE_ENV: "test", ODYSSEIA_FENGHUO_QA: "temporary", NO_COLOR: "1" };
  if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
  const r = spawnSync(process.execPath, args, {
    cwd: root,
    encoding: "utf8",
    input,
    env,
    timeout: 90000,
    windowsHide: true,
  });
  // 只公布测试阶段和栈位置，不转发子进程错误文本、数据库消息或运行配置。
  if (r.status !== 0) {
    const locations = `${r.stdout}\n${r.stderr}`;
    const safe = locations.match(
      /(?:[a-z-]+\.m?js:\d+:\d+|ERR_[A-Z_]+|"code":"[A-Z0-9_]+"|ECONNREFUSED|EADDRINUSE|AssertionError|TimeoutError|TypeError)/g,
    );
    console.error(JSON.stringify({ stage, exit: r.status, at: safe?.slice(0, 10) }));
    throw Error("验证失败");
  }
  return r.stdout.trim();
}
async function main() {
  assert.equal(process.env.NODE_ENV, "test");
  const mode = process.argv[2];
  assert(
    process.argv.length === 2 ||
      (process.argv.length === 3 && ["--db-only", "--rollback", "--transition"].includes(mode)),
  );
  const dbOnly = Boolean(mode);
  const compose = readFileSync(
    new URL("../../deploy/selfhost/compose.yaml", import.meta.url),
    "utf8",
  );
  const pgImage = compose.match(/^ +image: (postgres:18\.\d+-alpine@sha256:[a-f0-9]{64})$/m)?.[1];
  const rdImage = compose.match(/^ +image: (redis:8\.\d+\.\d+-alpine@sha256:[a-f0-9]{64})$/m)?.[1];
  assert(pgImage && rdImage);
  // Docker Desktop 回收旧的环回端口可能略晚。只尝试本地绑定，绝不复用已在监听的服务。
  stage = "确认临时端口可独占";
  for (const port of dbOnly ? [55571] : [55571, 56571]) {
    for (let i = 0; ; i++) {
      try {
        await checkPort(port);
        break;
      } catch (error) {
        if (error.code !== "EADDRINUSE" || i === 15) throw error;
        await delay(4000);
      }
    }
  }
  const pg = randomBytes(24).toString("hex"),
    rd = randomBytes(24).toString("hex");
  stage = "启动临时 PostgreSQL";
  const db = container(
    "postgres",
    55571,
    "512m",
    pgImage,
    `umask 077
initdb -D /tmp/pgdata -U postgres --auth-local=peer --auth-host=scram-sha-256 --no-locale -E UTF8
printf '%s\\n' 'host odysseia_fenghuo_test odysseia samenet scram-sha-256' >> /tmp/pgdata/pg_hba.conf
exec timeout 240 postgres -D /tmp/pgdata -k /tmp -h '*' -p 55571 -c log_statement=none -c log_min_error_statement=panic -c shared_buffers=32MB`,
  );
  await waitFor(
    db,
    ["pg_isready", "-q", "-h", "/tmp", "-p", "55571", "-U", "postgres", "-d", "postgres"],
    () => true,
  );
  stage = "初始化临时专库";
  const pgVersion = docker(
    [
      "exec",
      "-i",
      db,
      "psql",
      "-XwqAt",
      "-v",
      "ON_ERROR_STOP=1",
      "-h",
      "/tmp",
      "-p",
      "55571",
      "-d",
      "postgres",
    ],
    `CREATE ROLE odysseia LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '${pg}';
CREATE DATABASE odysseia_fenghuo_test OWNER odysseia;
SHOW server_version_num;\n`,
  );
  assert.match(pgVersion, /^18\d{4}$/);
  if (mode === "--rollback" || mode === "--transition") {
    const script = mode === "--rollback" ? "rollback" : "seat-transition";
    // 两份归档都只写本次容器的内存盘。分别还原到空库，逐字节对照有序结构及数据导出。
    for (const version of ["007", "008"]) {
      stage = version === "007" ? "准备六款带数据基线" : "拒绝不兼容回退、降级并再升级";
      const report = JSON.parse(child([`tests/fenghuo/${script}.mjs`, version], `${pg}\n`));
      assert.equal(report.version, version);
      stage = `临时库 ${version} 备份与还原核对`;
      docker([
        "exec",
        db,
        "/bin/sh",
        "-ec",
        `umask 077
export PGHOST=/tmp PGPORT=55571 PGUSER=postgres
source=odysseia_fenghuo_test
target=restore_${version}
pg_dump -Fc -f /tmp/$target.dump "$source"
createdb -O odysseia "$target"
pg_restore --single-transaction --exit-on-error -d "$target" /tmp/$target.dump
for name in "$source" "$target"; do
  pg_dump --restrict-key=${randomBytes(24).toString("hex")} -f /tmp/$name.sql "$name"
done
cmp /tmp/$source.sql /tmp/$target.sql`,
      ]);
      console.log(JSON.stringify({ ...report, pgVersion, restored: true }));
    }
    return;
  }
  stage = "核对 005、007、008 与五人八人房间恢复";
  const report = JSON.parse(child(["packages/database/test/fenghuo-storage.mjs"], `${pg}\n`));
  assert.deepEqual(report, {
    qa: "fenghuo-storage",
    ok: true,
    seats: [5, 8],
    revisions: 11,
    receipts: 9,
  });
  console.log(JSON.stringify({ ...report, pgVersion }));
  if (dbOnly) return;
  stage = "启动临时 Redis";
  const cache = container(
    "redis",
    56571,
    "192m",
    rdImage,
    `for i in $(seq 1 80);do
  if test -f /tmp/ready; then exec timeout 180 redis-server /tmp/cache.conf; fi
  sleep 0.25
done
exit 1`,
  );
  docker(
    ["exec", "-i", cache, "/bin/sh", "-ec", "umask 077; cat > /tmp/cache.conf; touch /tmp/ready"],
    "port 56571\nrequirepass " +
      rd +
      '\nsave ""\nappendonly no\nmaxmemory 96mb\nmaxmemory-policy noeviction\n',
  );
  await waitFor(cache, ["redis-cli", "-p", "56571", "ping"], (s) => s.startsWith("NOAUTH"));
  stage = "本机 WebSocket 与临时存储联调";
  const result = child(
    ["apps/server/test/fenghuo-seven.mjs", "--dist", "--storage", "--loopback"],
    `${pg}\n${rd}\n`,
  );
  const count = Number(result.match(/pass (\d+)/)?.[1]);
  assert(count >= 7 && /fail 0\b/.test(result));
  console.log(
    JSON.stringify({ qa: "fenghuo-seven", loopback: true, storage: true, passed: count }),
  );
}
try {
  await main();
} catch {
  console.error(JSON.stringify({ ok: false, stage }));
  process.exitCode = 1;
} finally {
  let removed = 0;
  for (const id of mine.reverse()) {
    try {
      const owner = docker([
        "inspect",
        "--type=container",
        "--format",
        `{{index .Config.Labels "${label}"}}`,
        id,
      ]);
      assert.equal(owner, run);
      assert.equal(docker(["rm", "-f", "-v", id]), id);
      removed++;
    } catch {
      process.exitCode = 1;
    }
  }
  console.log(JSON.stringify({ created: mine.length, removed }));
}

// 先构建工作区并预取 compose.yaml 的两个固定镜像。仅用本机引擎，禁止复用容器或数据卷。
import { execFile, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const direct = args.length === 1 && args[0] === "--direct";
if (args.length && !direct) throw Error("仅接受 --direct，默认检查六款及合成好友邀请");
const games = direct ? ["fuse", "fog"] : ["fuse", "fog", "d1", "x1", "m1", "m2"];
const project = `odysseia-party-${randomBytes(12).toString("hex")}`;
const owner = `io.odysseia.party-qa=${project}`;
const host =
  process.platform === "win32"
    ? "npipe:////./pipe/dockerDesktopLinuxEngine"
    : "unix:///var/run/docker.sock";
const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot };
const config = join(tmpdir(), project);
const compose = readFileSync(new URL("../../compose.yaml", import.meta.url), "utf8");
const credentials = [randomBytes(24).toString("hex"), randomBytes(24).toString("hex")];
const cancel = new AbortController();
let stage = "检查本机端口";

function docker(argv, extra = {}) {
  const result = spawnSync("docker", ["--config", config, "--host", host, ...argv], {
    env: { ...env, ...extra },
    windowsHide: true,
    encoding: "utf8",
    timeout: 30000,
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (result.status !== 0) throw Error(stage);
  return result.stdout.trim();
}

// 回收与核验只使用本次随机标签下的完整资源 ID，不读取容器环境。
function owned(kind) {
  const list = docker([
    kind,
    "ls",
    ...(kind === "container" ? ["--all"] : []),
    "--quiet",
    "--no-trunc",
    "--filter",
    `label=${owner}`,
  ]);
  if (!list) return [];
  const ids = list.split(/\r?\n/);
  if (!ids.every((id) => /^[a-f0-9]{64}$/.test(id))) throw Error(stage);
  return ids;
}

async function available(port) {
  stage = `回环端口 ${port} 不可用，停止检查`;
  await new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen({ host: "127.0.0.1", port, exclusive: true }, () => server.close(resolve));
  });
}

function image(name) {
  const pin = compose.match(
    new RegExp(`^  image: (${name}:[\\w.-]+@sha256:[0-9a-f]{64})\\r?$`, "m"),
  )?.[1];
  if (!pin || docker(["image", "inspect", "--format", "{{.Os}}", pin]) !== "linux")
    throw Error(stage);
  return pin;
}

function start(network, pin, hostPort, port, directory, health, extra, command = []) {
  stage = `启动本次临时库，端口 ${hostPort}`;
  const id = docker(
    [
      "run",
      "--detach",
      "--pull=never",
      "--label",
      owner,
      "--network",
      network,
      "--name",
      `${project}-${port}`,
      "--log-driver=none",
      "--publish",
      `127.0.0.1:${hostPort}:${port}`,
      "--tmpfs",
      `${directory}:rw,size=256m`,
      "--health-cmd",
      health,
      "--health-interval",
      "1s",
      "--health-timeout",
      "3s",
      "--health-retries",
      "45",
      ...Object.keys(extra).flatMap((name) => ["--env", name]),
      ...(port === 6379 ? ["--tmpfs", "/usr/local/lib/redis/modules:ro"] : []),
      pin,
      ...command,
    ],
    extra,
  );
  if (!owned("container").includes(id)) throw Error(stage);
  stage = `核验内存盘与回环端口 ${hostPort} 归属`;
  const inspect = (field) =>
    JSON.parse(docker(["container", "inspect", "--format", `{{json .${field}}}`, id]));
  if (!inspect("HostConfig.Tmpfs")[directory] || inspect("Mounts").some((m) => m.Type !== "tmpfs"))
    throw Error(stage);
  stage = `核验 Docker 对回环端口 ${hostPort} 的映射`;
  const bound = inspect("NetworkSettings.Ports")[`${port}/tcp`];
  if (
    bound?.length !== 1 ||
    bound[0].HostIp !== "127.0.0.1" ||
    Number(bound[0].HostPort) !== hostPort
  )
    throw Error(stage);
  return id;
}

async function play() {
  stage = "启动合成联机";
  const script = fileURLToPath(new URL("./storage.mjs", import.meta.url));
  const result = await new Promise((resolve, reject) => {
    const child = execFile(
      process.execPath,
      [script, ...games],
      {
        env: {
          ...env,
          NODE_ENV: "development",
          ODYSSEIA_PARTY_QA: "temporary",
          ODYSSEIA_PARTY_INVITE: direct ? "0" : "1",
        },
        timeout: 480000,
        signal: cancel.signal,
        windowsHide: true,
      },
      (error, output, stderr) => {
        try {
          // 仅接收测试入口的汇总行，不透传服务日志和异常详情。
          const lines = output.split(/\r?\n/).filter((s) => s.startsWith('{"qa":"party-storage",'));
          const at = stderr.match(
            /(?:storage-invite|storage|round|play-four|socket-finish)\.m?js:\d+:\d+/,
          )?.[0];
          stage = error?.killed ? "合成联机超时" : `缺少唯一联机汇总${at ? `（${at}）` : ""}`;
          if (lines.length !== 1) throw Error(stage);
          const report = JSON.parse(lines[0]);
          if (report.qa !== "party-storage") throw Error(stage);
          if (error || !report.ok) {
            if (/^[a-z0-9一-龥、 ]{1,40}$/.test(report.stage)) stage = report.stage;
            const where = report.at?.filter((s) => /^[a-z0-9-]+\.m?js:\d+:\d+$/.test(s));
            if (where?.length) stage += `（${where.slice(0, 6).join(" → ")}）`;
            if (report.limited) stage += "，联调命令超出限额";
            throw Error(stage);
          }
          stage = "核对并发换桌和游戏数量";
          resolve(report);
        } catch {
          reject(Error(stage));
        }
      },
    );
    child.stdin.on("error", () => reject(Error(stage)));
    child.stdin.end(`${credentials[0]}\n${credentials[1]}\n`);
  });
  if (!result.seatMove || result.results.length !== games.length) throw Error(stage);
  for (const game of games) {
    stage = `核对 ${game} 再开、身份查询和回执`;
    const row = result.results.find((r) => r.game === game);
    if (!row?.rematch || row.extraIdentityRequests !== 0) throw Error(stage);
    if (game === "fuse" || game === "fog") {
      if (!row.recovered || row.confirmed !== row.steps || (!direct && !row.viaDiscord))
        throw Error(stage);
    }
  }
  return result;
}

function cleanup() {
  const previous = stage;
  stage = `回收临时资源失败，请只核对项目 ${project}`;
  for (const id of owned("container")) docker(["container", "rm", "--force", "--volumes", id]);
  for (const id of owned("network")) docker(["network", "rm", id]);
  if (owned("container").length || owned("network").length) throw Error(stage);
  stage = previous;
}

async function run() {
  for (const port of direct ? [55561, 56561] : [55561, 56561, 3061]) await available(port);
  stage = "本机 Docker 或固定镜像未就绪";
  const pg = image("postgres");
  const cache = image("redis");
  if (owned("container").length || owned("network").length) throw Error(stage);
  const interrupt = () => cancel.abort();
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  try {
    stage = "创建临时专网与内存库";
    // Docker Desktop 的 internal 网络不发布端口。用独立网桥关闭出站伪装和容器互通，仅映射回环。
    const network = docker([
      "network",
      "create",
      "--driver",
      "bridge",
      "--label",
      owner,
      "--opt",
      "com.docker.network.bridge.enable_ip_masquerade=false",
      "--opt",
      "com.docker.network.bridge.enable_icc=false",
      project,
    ]);
    if (!owned("network").includes(network)) throw Error(stage);
    const db = start(
      network,
      pg,
      55561,
      5432,
      "/var/lib/postgresql",
      "pg_isready -h 127.0.0.1 -U odysseia -d odysseia_party_test",
      {
        POSTGRES_USER: "odysseia",
        POSTGRES_DB: "odysseia_party_test",
        POSTGRES_PASSWORD: credentials[0],
      },
    );
    const redis = start(
      network,
      cache,
      56561,
      6379,
      "/data",
      "redis-cli ping | grep -q PONG",
      { REDISCLI_AUTH: credentials[1] },
      [
        "sh",
        "-ec",
        'exec docker-entrypoint.sh redis-server --requirepass "$REDISCLI_AUTH" --maxmemory 128mb --maxmemory-policy noeviction',
      ],
    );
    stage = "等待本次临时库就绪";
    for (let i = 0; i < 60; i++) {
      await delay(1000, undefined, { signal: cancel.signal });
      const statuses = docker([
        "container",
        "inspect",
        "--format",
        "{{.State.Health.Status}}",
        db,
        redis,
      ]);
      if (/^healthy\r?\nhealthy$/.test(statuses)) return await play();
    }
    throw Error(stage);
  } finally {
    cleanup();
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
  }
}
try {
  const report = await run();
  console.log(JSON.stringify({ ...report, project, cleaned: true }));
} catch {
  console.error(`${project} 联机验收未通过，阶段为${stage}。`);
  process.exitCode = 1;
}

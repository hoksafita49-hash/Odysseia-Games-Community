import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes, randomInt } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { checkout, priorScripts } from "../tests/y03/migrations.mjs";

const [mode, ...extra] = process.argv.slice(2);
assert.ok(
  !existsSync(".env") &&
    existsSync(
      mode === "--upgrade" ? "packages/database/dist/index.js" : "apps/web/dist/index.html",
    ),
  "请在无 .env 的干净克隆先完成构建",
);
assert.ok(
  ["--login", "--room", "--web", "--review", "--network", "--preclose", "--upgrade"].includes(
    mode,
  ) && !extra.length,
  "请指定 --login、--room、--web、--review、--network、--preclose 或 --upgrade",
);
const expected = checkout();
if (mode === "--upgrade") priorScripts(expected.version);
const project = `ody-y03-qa11-${randomBytes(8).toString("hex")}`;
async function choosePort(min, max) {
  // 仅筛选端口，尚未创建 Docker 项目。选定后仍须通过三轮正式预检。
  for (let attempt = 0; attempt < 12; attempt++) {
    const port = randomInt(min, max);
    const socket = createServer().listen(port, "127.0.0.1");
    try {
      await once(socket, "listening");
    } catch (e) {
      if (e.code === "EADDRINUSE" || e.code === "EACCES") continue;
      throw e;
    }
    socket.close();
    await once(socket, "close");
    return port;
  }
  throw Error("找不到空闲回环端口");
}
const pg = await choosePort(31000, 39000),
  cache = await choosePort(39000, 47000);
const env = {
  Y03_PROJECT: project,
  Y03_SCHEMA: expected.version,
  NODE_ENV: "test",
  COMPOSE_DISABLE_ENV_FILE: "1",
  LOCAL_TEST_PG_PORT: String(pg),
  LOCAL_TEST_REDIS_PORT: String(cache),
  LOCAL_PG_PASSWORD: randomBytes(24).toString("hex"),
  LOCAL_REDIS_PASSWORD: randomBytes(24).toString("hex"),
};
for (const key of [
  "PATH",
  "HOME",
  "SystemRoot",
  "USERPROFILE",
  "LOCALAPPDATA",
  "APPDATA",
  "TEMP",
  "TMP",
  "SystemDrive",
  "ProgramData",
  "ComSpec",
  "PLAYWRIGHT_BROWSERS_PATH",
]) {
  if (process.env[key]) env[key] = process.env[key];
}
function docker(...args) {
  const run = spawnSync("docker", args, {
    env,
    windowsHide: true,
    encoding: "utf8",
    timeout: 100000,
  });
  assert.equal(run.status, 0, `Docker ${args[0]} 失败`);
  return run.stdout.trim();
}
const compose = (...args) =>
  docker("compose", "-p", project, "-f", "compose.yaml", "--profile", "test", ...args);
assert.match(
  docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}"),
  /^(npipe:\/\/\/\/\.\/pipe\/docker|unix:\/\/\/)/,
);
const services = [
  ["postgres-test", "5432", env.LOCAL_TEST_PG_PORT],
  ["redis-test", "6379", env.LOCAL_TEST_REDIS_PORT],
];
function empty() {
  for (const kind of ["container", "network", "volume"]) {
    const args = kind === "container" ? ["-a"] : [];
    assert.equal(
      docker(kind, "ls", ...args, "-q", "--filter", `label=com.docker.compose.project=${project}`),
      "",
    );
  }
}
const config = JSON.parse(compose("config", "--format", "json"));
assert.ok(config.name === project);
for (const [name, value] of Object.entries(config.volumes))
  assert.ok(!value.external && value.name === `${project}_${name}`);
for (const [name, internal, port] of services) {
  const bindings = config.services[name].ports;
  assert.ok(
    bindings.length === 1 &&
      bindings[0].host_ip === "127.0.0.1" &&
      String(bindings[0].target) === internal &&
      String(bindings[0].published) === port,
  );
}
empty();
for (let i = 0; i < 3; i++) {
  for (const [, , port] of services) {
    assert.equal(docker("ps", "-q", "--filter", `publish=${port}`), "", "测试端口已有 Docker 发布");
    const socket = createServer().listen(Number(port), "127.0.0.1");
    await once(socket, "listening");
    socket.close();
    await once(socket, "close");
  }
  await delay(250);
}
console.log("Y03 三次端口预检通过", project);
try {
  compose("up", "--pull", "never", "--wait", "-d", ...services.map(([name]) => name));
  for (const [name, internal, port] of services) {
    assert.equal(compose("port", name, internal), `127.0.0.1:${port}`);
    const id = compose("ps", "-q", name);
    assert.match(id, /^[a-f0-9]{12,64}$/);
    assert.equal(
      docker(
        "inspect",
        "--type",
        "container",
        "--format",
        '{{index .Config.Labels "com.docker.compose.project"}}/{{.State.Health.Status}}',
        id,
      ),
      `${project}/healthy`,
    );
  }
  // 只向子进程交付本次已验证、归属于独立项目的映射。
  const { LOCAL_TEST_PG_PORT, LOCAL_TEST_REDIS_PORT, ...childEnv } = env;
  const child = spawnSync(
    process.execPath,
    mode === "--upgrade" ? ["tests/y03/upgrade.mjs"] : ["tests/y03/players.mjs", mode],
    {
      env: { ...childEnv, Y03_PG: LOCAL_TEST_PG_PORT, Y03_CACHE: LOCAL_TEST_REDIS_PORT },
      encoding: "utf8",
      windowsHide: true,
      timeout: 150000,
    },
  );
  const lines =
    child.stdout?.split(/\r?\n/).filter((s) => /^Y03 [\p{Script=Han} 0-9×/.-]+$/u.test(s)) ?? [];
  for (const line of lines) console.log(line);
  if (
    child.status !== 0 ||
    !lines.includes(
      mode === "--upgrade"
        ? expected.marker
        : mode === "--preclose"
          ? "Y03 实库停机专项通过"
          : mode === "--network"
            ? "Y03 网络专项完成"
            : mode === "--review"
              ? "Y03 专项完成"
              : mode !== "--login"
                ? "Y03 房间验证通过"
                : "Y03 四人登录通过",
    )
  ) {
    console.error(
      "Y03 失败",
      child.status,
      child.stderr
        ?.match(
          /(?:players|loopback|room|projection|web|socket-proxy|review|network|preclose|upgrade)\.mjs:\d+:\d+/g,
        )
        ?.join(" ") ?? "无位置",
    );
    process.exitCode = 1;
  }
} finally {
  compose("down", "--volumes");
  empty();
  console.log("Y03 独立资源无残留");
}

// 仅限本机隔离 Docker。取指定工作树自己的 HEAD，替换外部上游并把 Discord 主机名限定在回环内。
// 不读取现有 OG_HOME，不操作未知项目；测试仓库没有远程。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

assert.equal(process.argv.length, 2);
assert.equal(process.env.NODE_ENV, "test", "请显式设置 NODE_ENV=test");
process.umask(0o077);
const root = resolve(import.meta.dirname, "../..");
const temp = realpathSync(mkdtempSync(join(tmpdir(), "og-selfhost-")));
const tree = join(temp, "src");
mkdirSync(tree);
const manage = "deploy/selfhost/manage.mjs";
const instances = [];
const id = (n) => String(10n ** 17n + BigInt(n));
const read = (path) => readFileSync(path, "utf8").trim();
const put = (path, data) => writeFileSync(path, data, { mode: 0o600 });
const json = (path) => JSON.parse(read(path));
function call(exec, args, { cwd = tree, input, home, fail = false } = {}) {
  const env = {
    ...process.env,
    OG_HOME: home ?? join(temp, "disabled"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
    LC_ALL: "C",
  };
  for (const key of Object.keys(env))
    if (
      key.startsWith("COMPOSE_") ||
      [
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_INDEX_FILE",
        "GIT_OBJECT_DIRECTORY",
        "GIT_ALTERNATE_OBJECT_DIRECTORIES",
      ].includes(key)
    )
      delete env[key];
  const p = spawnSync(exec, args, {
    cwd,
    input,
    env,
    windowsHide: true,
    timeout: 1800000,
    maxBuffer: 192 * 1024 * 1024,
  });
  if (p.error || p.status === null || fail === (p.status === 0)) {
    const error = p.stderr?.toString().split(/\r?\n/).filter(Boolean).slice(-4).join(" ");
    throw Error(
      `独立测试失败 ${exec.split(/[\\/]/).at(-1)} ${args[0]} ${exec === process.execPath ? args[1] : ""} ${p.error?.code ?? p.status} ${error ?? ""}`,
    );
  }
  return fail ? p.stderr.toString() : p.stdout;
}
const git = (...args) => call("git", args).toString().trim();
const commit = (note) => {
  git("add", "-A");
  git(
    "-c",
    "user.name=Test Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-q",
    "-m",
    note,
  );
  return git("rev-parse", "HEAD");
};
async function freePort() {
  const socket = createServer();
  await new Promise((ok, err) => socket.once("error", err).listen(0, "127.0.0.1", ok));
  const { port } = socket.address();
  await new Promise((ok) => socket.close(ok));
  return port;
}
async function fixture() {
  const home = join(temp, randomUUID());
  const run = (op, arg, fail = false) =>
    call(process.execPath, [manage, op, ...(arg ? [arg] : [])], { home, fail }).toString();
  const reject = (op, pattern, arg) => assert.match(run(op, arg, true), pattern);
  run("init");
  reject("init", /已存在/);
  reject("check", /配置|站点|未能完成/);
  const cfgPath = join(home, "settings.json");
  const cfg = {
    ...json(cfgPath),
    origin: "https://play.example.org",
    sourceUrl: "https://code.example.org/demo/board/tree/{revision}",
    applicationId: id(1),
    guildId: id(2),
    developerId: id(3),
    playerRoleIds: [id(4)],
    managerRoleIds: [id(5)],
    port: await freePort(),
  };
  put(cfgPath, JSON.stringify(cfg));
  for (const key of ["clientSecret", "botToken"])
    put(join(home, key), randomBytes(32).toString("hex"));
  const project = "og" + read(join(home, "instance"));
  assert.match(project, /^og[a-f0-9]{16}$/);
  const docker = (...args) => call("docker", args).toString().trim();
  const resources = () =>
    ["container", "network", "volume"].map((k) =>
      docker(
        k,
        "ls",
        "-q",
        ...(k === "container" ? ["-a"] : []),
        "--filter",
        "label=com.docker.compose.project=" + project,
      ),
    );
  assert.deepEqual(resources(), ["", "", ""]);
  const revisions = new Set();
  const service = (name) =>
    docker(
      "ps",
      "-q",
      "--filter",
      "label=com.docker.compose.project=" + project,
      "--filter",
      "label=com.docker.compose.service=" + name,
    );
  const db = (sql) =>
    docker(
      "exec",
      "-u",
      "postgres",
      service("db"),
      "psql",
      "-XAtq",
      "-v",
      "ON_ERROR_STOP=1",
      "-U",
      "postgres",
      "-d",
      "odysseia_production",
      "-c",
      sql,
    );
  const probe = (code) => docker("exec", service("api"), "node", "--input-type=module", "-e", code);
  const mark = (rev) => revisions.add(rev);
  const cleanup = () => {
    for (const revision of revisions) {
      const spec = join(home, "releases", revision, "compose.yaml");
      if (!existsSync(spec)) continue;
      assert.equal(realpathSync(spec), spec);
      assert.equal(json(join(home, "releases", revision + ".images")).instance, project);
      const vars = join(home, "cleanup.env");
      put(
        vars,
        [
          "OG_CONFIG=" + home.replaceAll("\\", "/"),
          "OG_HOST=play.example.org",
          "OG_PROJECT=" + project,
          "OG_PORT=" + cfg.port,
          "OG_REVISION=" + revision,
        ].join("\n"),
      );
      docker("compose", "--env-file", vars, "-p", project, "-f", spec, "down", "-v");
      break;
    }
    assert.deepEqual(resources(), ["", "", ""]);
    for (const rev of revisions)
      for (const unit of ["web", "runtime"]) {
        const ref = project + "-" + unit + ":" + rev;
        if (docker("image", "ls", "-q", ref)) docker("image", "rm", ref);
      }
  };
  instances.push(cleanup);
  assert.match(run("check"), /discord\/callback/);
  return { run, reject, home, cfg, cfgPath, service, db, probe, mark, project, docker };
}
function syntheticClone() {
  const input = call("git", ["archive", "--format=tar", "HEAD"], { cwd: root });
  call("tar", ["-xf", "-"], { input });
  git("init", "-q", "-b", "test/selfhost");
  git("config", "core.autocrlf", "false");
  const entry = join(tree, "apps/bot/friend-linux.mjs");
  const compose = join(tree, "deploy/selfhost/compose.yaml");
  put(entry, read(join(tree, "tests/selfhost/gateway.mjs")) + "\n" + read(entry) + "\n");
  const text = read(compose);
  assert.ok(text.includes("  db:\n    image:"));
  put(
    compose,
    text.replace(
      "  db:\n    image:",
      '  db:\n    extra_hosts: ["discord.com=127.0.0.1","gateway.discord.gg=127.0.0.1"]\n    image:',
    ) + "\n",
  );
  return commit("隔离验收，模拟 Discord 并限制上游地址");
}
function alive(a, rev) {
  assert.match(a.run("status"), /健康状态已核对/);
  assert.equal(json(join(a.home, "active.json")).current, rev);
  assert.equal(a.db("SELECT count(*) FROM schema_migration"), "6");
  for (const name of ["api", "bot", "web", "db", "cache"])
    assert.match(a.service(name), /^[a-f0-9]{12,64}$/);
}
function seed(a) {
  const body = { applicationId: id(1), guildId: id(2), allowedIds: [id(8)], excludedIds: [id(9)] };
  const areas = `${id(1)}-${id(2)}.areas.json`;
  const extra = { ownerIds: [id(14)], forumIds: [id(15)], textIds: [id(16)] };
  const access = {
    areas: { [id(8)]: { owner: { mystery: true }, minutes: { duel: 0, pressure: 1440 } } },
    cooldowns: { [id(13) + ":pressure"]: 123456 },
  };
  const mystery = {
    app: id(1),
    guild: id(2),
    version: 1,
    rooms: {},
    locks: {},
    garbage: {},
    book: { players: {}, receipts: {} },
    names: ["临时测试昵称"],
    audit: [],
    recent: [],
    nextCheck: 0,
  };
  // 在同版运行镜像中只运行 check，兼容旧档及各自独立出现的授权列表。
  a.probe(`
    import assert from "node:assert/strict";
    import { spawnSync } from "node:child_process";
    const body = ${JSON.stringify(body)};
    const extra = ${JSON.stringify(extra)};
    function check(text, expected, name = ${JSON.stringify(areas)}) {
      const input = JSON.stringify({ [name]: text });
      const result = spawnSync(process.execPath, ["deploy/selfhost/areas.mjs", "check"], { input });
      assert.equal(result.status, expected);
    }
    check(JSON.stringify(body), 0);
    for (const [key, ids] of Object.entries(extra)) {
      check(JSON.stringify({ ...body, [key]: ids }), 0);
      check(JSON.stringify({ ...body, [key]: body.excludedIds }), 1);
      check(JSON.stringify({ ...body, [key]: null }), 1);
      check(JSON.stringify({ ...body, [key]: ["01"] }), 1);
    }
    check(JSON.stringify({ ...body, ...extra, ownerIds: extra.forumIds }), 1);
    check(JSON.stringify({ ...body, unknownIds: [] }), 1);
    check(JSON.stringify(body).slice(0, -1) + ',"allowedIds":[]}', 1);
    const access = ${JSON.stringify(access)};
    const mystery = ${JSON.stringify(mystery)};
    check(JSON.stringify(access), 0, "game-access.json");
    check(JSON.stringify({...access,cooldowns:{"111:duel":-1}}), 1, "game-access.json");
    check(JSON.stringify(access), 1, "game-access.json.pending");
    check(JSON.stringify(mystery), 0, "mystery.json");
    const {defaultParameters}=await import("./apps/bot/dist/mystery/parameters.js");
    check(JSON.stringify({...mystery,parameters:{...defaultParameters,duelTurn:60},mutes:{}}), 0, "mystery.json");
    check(JSON.stringify({...mystery,parameters:{...defaultParameters,pressureFast:60}}), 1, "mystery.json");
    for(const bad of [{guild:"111"},{app:"222"},{book:{}},{parameters:{duelTurn:0}},{mutes:[]}])
      check(JSON.stringify({...mystery,...bad}), 1, "mystery.json");
  `);
  const files = {
    "game-access.json": JSON.stringify(access),
    "mystery.json": JSON.stringify(mystery),
    [areas]: JSON.stringify({ ...body, ...extra }) + "\n",
    [id(1) + "-" + id(2) + "-" + id(8) + ".panel"]: id(20) + "\n",
    [id(1) + "-" + id(2) + "-" + id(8) + ".panel.replacing"]: "",
  };
  a.probe(
    `import { writeFileSync } from "node:fs";process.setgid(1000);process.setuid(1000);for(const [k,v] of Object.entries(${JSON.stringify(files)}))writeFileSync("/home/game-runner/odysseia/production/state/discord/"+k,v,{flag:"wx",mode:0o600});`,
  );
  return files;
}
function verifyRuntime(a) {
  // 检查正在运行的镜像，避免离线预览、开发服务器和手工迁移工具随服务分发。
  const entries = JSON.parse(
    a.probe(`
      import { readdirSync, existsSync } from "node:fs";
      const modules = [];
      for (const group of ["apps", "games", "packages"]) {
        for (const name of readdirSync(group)) {
          const path = group + "/" + name + "/dist";
          if (!existsSync(path)) continue;
          for (const item of readdirSync(path, { recursive: true, withFileTypes: true })) {
            if (item.isFile()) modules.push(item.parentPath + "/" + item.name);
          }
        }
      }
      console.log(JSON.stringify(modules));
    `),
  );
  for (const name of [
    "apps/server/dist/six.js",
    "apps/bot/dist/config/authorization.js",
    "packages/database/dist/party.js",
  ])
    assert.ok(entries.includes(name), name);
  for (const name of [
    "apps/bot/dist/preview.js",
    "apps/server/dist/main.js",
    "packages/database/dist/cli.js",
  ])
    assert.ok(!entries.includes(name), name);
  for (const name of entries) assert.match(name, /\.m?js$/);
}
function verifyEdge(a) {
  const probe = String.raw`
 import assert from "node:assert/strict";
 import {request} from "node:http";
 const read=(path,method="GET",extra={})=>new Promise((resolve,reject)=>{
   const req=request({host:"127.0.0.1",port:8080,path,method,headers:{host:"play.example.org",origin:"https://play.example.org",...extra}},r=>{
     let body="";r.on("data",d=>{body+=d;});r.on("end",()=>resolve([r.statusCode,body,r.headers]));
   });req.on("error",reject);req.end();
 });
 for (const [path,status] of [["/",200],["/invite",200],["/THIRD_PARTY_NOTICES.txt",200],["/api/v1/session",401],["/ready",404],["/health",404]])assert.equal((await read(path))[0],status);
 assert.equal((await read("/","GET",{host:"foreign.example.org"}))[0],403);
 assert.equal((await read("/api/v1/session","GET",{origin:"https://else.example.org"}))[0],403);
 const [status,body,cookies]=await read("/api/v1/auth/bootstrap","POST");
 console.log("bootstrap",status,!!cookies["set-cookie"]);
 `;
  const result = a.probe(probe);
  assert.match(result, /bootstrap 200 true/);
}
async function test() {
  const v1 = syntheticClone();
  const a = await fixture();
  a.mark(v1);
  assert.match(a.run("prepare"), /applied 6/);
  assert.match(a.run("prepare"), /applied 0/);
  a.run("register");
  a.run("register");
  a.run("up");
  alive(a, v1);
  verifyRuntime(a);
  verifyEdge(a);
  const api = a.service("api");
  a.run("up");
  assert.equal(a.service("api"), api);
  a.reject("register", /停止|stop/);
  const room = randomUUID();
  a.db(`INSERT INTO private_room(id,revision,snapshot) VALUES ('${room}',1,'{}')`);
  a.reject("stop", /席位|房间/);
  assert.equal(a.service("api"), api);
  a.db(`DELETE FROM private_room WHERE id='${room}'`);
  const expected = seed(a);
  const account = randomUUID();
  a.db(`INSERT INTO account(id,discord_id,auth_ver) VALUES ('${account}','${id(13)}',7)`);
  console.log("首次安装、二次初始化、模拟注册、健康检查、站点和有房拒停通过");
  const revise = { ...a.cfg, managerRoleIds: [id(11)] };
  put(a.cfgPath, JSON.stringify(revise));
  const result = a.run("backup");
  const snapshot = result.match(/已保存加密备份 ([a-f0-9]{32})/)?.[1];
  assert.ok(snapshot);
  assert.match(a.run("drill", snapshot), /隔离还原/);
  a.reject("up", /configure/);
  a.run("configure");
  alive(a, v1);
  console.log("修改角色后仍可备份、试恢复，通过显式维护更新角色");
  const trial = join(tree, "apps/bot/src/guild-commands.ts");
  const command = read(trial);
  assert.ok(command.includes("打开游戏大厅或使用免费私人房间"));
  put(trial, command.replace("打开游戏大厅或使用免费私人房间", "进入大厅，选择免费房间") + "\n");
  const v2 = commit("版本切换演练");
  a.mark(v2);
  a.run("build");
  a.run("stop");
  a.run("register");
  a.run("upgrade");
  alive(a, v2);
  git("switch", "--detach", v1);
  a.run("stop");
  a.run("register");
  a.run("rollback");
  git("switch", "--detach", v2);
  alive(a, v1);
  assert.deepEqual(json(join(a.home, "releases", v1 + ".json")).managerRoleIds, [id(11)]);
  a.run("stop");
  assert.match(a.run("status"), /服务已停止/);
  console.log("空桌升级、指令说明双向更新、应用回滚、配置保留、正常停止通过");
  const b = await fixture();
  b.mark(v2);
  for (const name of ["backupKey", "backups/" + snapshot + ".og"])
    copyFileSync(join(a.home, name), join(b.home, name));
  b.reject("restore", /未能完成/, snapshot);
  assert.equal(b.service("db"), "");
  assert.equal(existsSync(join(b.home, "binding.json")), false);
  copyFileSync(join(a.home, "sessionSecret"), join(b.home, "sessionSecret"));
  b.run("restore", snapshot);
  assert.equal(
    b.db(`SELECT id,auth_ver FROM account WHERE discord_id='${id(13)}'`),
    account + "|7",
  );
  assert.equal(b.service("bot"), "");
  b.reject("restore", /非空|未能完成|容器命令/, snapshot);
  assert.equal(b.db("SELECT count(*) FROM schema_migration"), "6");
  const env = join(b.home, "restore-check.env");
  put(
    env,
    [
      "OG_CONFIG=" + b.home.replaceAll("\\", "/"),
      "OG_HOST=play.example.org",
      "OG_PROJECT=" + b.project,
      "OG_PORT=" + b.cfg.port,
      "OG_REVISION=" + v2,
    ].join("\n"),
  );
  const data = b.docker(
    "compose",
    "--env-file",
    env,
    "-p",
    b.project,
    "-f",
    join(b.home, "releases", v2, "compose.yaml"),
    "run",
    "--rm",
    "-T",
    "--no-deps",
    "archive",
  );
  assert.deepEqual(JSON.parse(data), expected);
  put(join(b.home, "restore-pending.json"), "{}");
  b.reject("up", /还原没有完成/);
  console.log(
    "异会话密钥拒绝、干净实例账号及版本号恢复、面板和区域逐项一致、拒绝覆盖与半恢复启动通过",
  );
}
try {
  await test();
} finally {
  for (const cleanup of instances.reverse()) cleanup();
  assert.ok(
    realpathSync(temp) === temp && temp.startsWith(join(realpathSync(tmpdir()), "og-selfhost-")),
  );
  rmSync(temp, { recursive: true });
  console.log("已核对并回收本次临时实例");
}

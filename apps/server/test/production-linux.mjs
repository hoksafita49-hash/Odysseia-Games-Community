// 全部外部边界使用内存替身。禁读用户目录、凭据、真实策略和数据库，禁监听或请求网络。
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { Readable } from "node:stream";
import { after, beforeEach, test } from "node:test";

const entry = new URL("../production-linux.mjs", import.meta.url);
const unit = new URL(
  "../../../deploy/community/vps/production/odysseia-production.service",
  import.meta.url,
);
const key = Symbol.for("odysseia.linux.game.fixture");
const service = "odysseia-production";
let username, home, serviceUser;
const names = ["clientSecret", "sessionSecret", "postgresPassword", "redisPassword"];
let calls, abort, changed;
let entryName;
const port = 3061;
const runtime = { getuid: () => 1001 };
const listeners = new Map();
async function launch(...args) {
  runtime.argv = ["node", `apps/server/${entryName}`, ...args];
  runtime.env = { CREDENTIALS_DIRECTORY: "synthetic", PORT: "3051", NODE_ENV: "development" };
  await (entryName === "production-linux.mjs" ? production() : seven());
  assert.deepEqual(runtime.env, { CREDENTIALS_DIRECTORY: "synthetic" });
  return runtime.exitCode;
}

globalThis[key] = {
  process: runtime,
  channel: (name) => ({
    subscribe(fn) {
      listeners.set(name, fn);
    },
    unsubscribe(fn) {
      assert.equal(listeners.get(name), fn);
      listeners.delete(name);
    },
  }),
  writeFileSync(path, text, opts) {
    assert.equal(path, "/run/user/1001/odysseia-production/isolated-count");
    assert.deepEqual(opts, { mode: 0o600, flag: "wx" });
    calls.push(["隔离", text]);
  },
  script: () =>
    changed === "其他目录"
      ? `${home}/odysseia/other/apps/server/${entryName}`
      : `${home}/odysseia/production/releases/candidate/apps/server/${entryName}`,
  userInfo: () => ({ username: changed === "用户" ? "other" : username, homedir: home }),
  realpathSync(path) {
    if (path === runtime.argv[1] && entryName === "production-seven-linux.mjs")
      return changed === "入口" ? "other" : globalThis[key].script();
    assert.equal(path, `${home}/odysseia/production/current/apps/server/${entryName}`);
    return changed === "版本" ? "other" : globalThis[key].script();
  },
  writeSync(fd, text) {
    assert.equal(fd, 1);
    calls.push(text);
    if (text === "READY\n") queueMicrotask(() => abort.abort());
  },
  async run(name, task) {
    calls.push(name);
    await task(
      (field) => {
        if (field === "serviceUser") {
          if (serviceUser instanceof Error) throw serviceUser;
          if (serviceUser === undefined) throw Object.assign(Error(), { code: "ENOENT" });
          return serviceUser;
        }
        calls.push(field);
        assert.ok(names.includes(field));
        return field;
      },
      abort.signal,
      new Promise((resolve) => abort.signal.addEventListener("abort", resolve, { once: true })),
    );
    runtime.exitCode = 0;
  },
  async startSeven(...args) {
    calls.push("七款");
    return this.start(...args);
  },
  async start(params, stopIngress, ...extra) {
    calls.push(extra);
    if (changed === "隔离") {
      const report = listeners.get("odysseia.rooms.isolated");
      report?.(0);
      report?.("不可记录");
      report?.({ count: 10 });
      report?.(3);
    }
    assert.deepEqual(params, Object.fromEntries(names.map((key) => [key, key])));
    await assert.rejects(stopIngress);
    return {
      host: changed === "主机" ? "0.0.0.0" : "127.0.0.1",
      port: changed === "端口" ? 3051 : port,
      async stop() {
        calls.push("停止");
        if (calls.includes("READY\n")) {
          assert.ok(abort.signal.aborted);
          await stopIngress();
        } else await assert.rejects(stopIngress);
      },
    };
  },
  get(options, reply) {
    const { path } = options;
    calls.push(path);
    assert.deepEqual(
      { ...options, signal: null },
      {
        host: "127.0.0.1",
        port,
        path,
        family: 4,
        agent: false,
        headers: { Connection: "close" },
        signal: null,
      },
    );
    const status = { "/health": "ok", "/ready": "ready" }[path];
    const res = Readable.from([
      Buffer.from(
        JSON.stringify(status ? { status } : { ok: false, error: { code: "UNAUTHORIZED" } }),
      ),
    ]);
    res.statusCode = status || changed === "匿名放行" ? 200 : 401;
    res.complete = true;
    res.headers = { "cache-control": "no-store" };
    if (changed === "写入会话") res.headers["set-cookie"] = [];
    if (changed === "中止") abort.abort();
    reply(res);
    return Object.assign(new EventEmitter(), { destroy() {} });
  },
};
const replacements = {
  "node:os": "export const userInfo=f.userInfo",
  "node:process": "export default f.process",
  "node:url": "export const fileURLToPath=f.script",
  "node:fs":
    "export const writeFileSync=f.writeFileSync,writeSync=f.writeSync,realpathSync=f.realpathSync",
  "node:http": "export const get=f.get",
  "node:diagnostics_channel": "export const channel=f.channel",
  "@odysseia/bot/linux-runtime": "export const run=f.run",
  "./dist/community.js":
    "export const startSixFriends=f.start, startSevenFriends=(...args)=>f.startSeven(...args)",
};
const hook = registerHooks({
  resolve(name, ctx, next) {
    if (ctx.parentURL === entry.href) {
      assert.ok(Object.hasOwn(replacements, name), "禁止意外加载服务");
      const source = `const f=globalThis[Symbol.for("odysseia.linux.game.fixture")];${replacements[name]}`;
      return { shortCircuit: true, url: `data:text/javascript,${encodeURIComponent(source)}` };
    }
    return next(name, ctx);
  },
});
after(() => {
  hook.deregister();
  delete globalThis[key];
});
const { production } = await import(entry.href);
const { production: seven } = await import("../production-seven-linux.mjs");
beforeEach(() => {
  entryName = "production-linux.mjs";
  abort = new AbortController();
  calls = [];
  changed = undefined;
  username = "game-runner";
  home = "/home/game-runner";
  serviceUser = undefined;
});

test("正式入口拒绝所有命令行参数，未读取凭据", async () => {
  for (const arg of ["production", "--production", "3051", "trial"]) {
    calls.length = 0;
    assert.equal(await launch(arg), 1);
    assert.deepEqual(calls, ["FAILED\n"]);
  }
});

test("正式用户和 current 必须与当前入口一致，不接受其他目录", async () => {
  for (changed of ["用户", "版本", "其他目录"]) {
    calls.length = 0;
    assert.equal(await launch(), 1);
    assert.deepEqual(calls, [service, "FAILED\n"]);
  }
});

test("受保护的服务账号必须与系统账号、主目录及当前版本一致", async () => {
  username = "table-runner";
  home = "/home/table-runner";
  for (serviceUser of [undefined, "other", "table-runner "]) {
    calls.length = 0;
    assert.equal(await launch(), 1);
    assert.deepEqual(calls, [service, "FAILED\n"]);
  }
  serviceUser = username;
  for ([home, changed] of [
    ["/srv/table-runner", undefined],
    ["/home/table-runner", "版本"],
    ["/home/table-runner", "其他目录"],
  ]) {
    calls.length = 0;
    assert.equal(await launch(), 1);
    assert.deepEqual(calls, [service, "FAILED\n"]);
  }
  calls.length = 0;
  changed = undefined;
  assert.equal(await launch(), 0);
  assert.ok(calls.includes("READY\n"));
});

test("账号配置不匹配或读取失败不得回退，拒绝无效账号", async () => {
  for (serviceUser of ["other", Object.assign(Error(), { code: "EACCES" })]) {
    calls.length = 0;
    assert.equal(await launch(), 1);
    assert.deepEqual(calls, [service, "FAILED\n"]);
  }
  for (username of ["root", "../other", "bad name", "a".repeat(33)]) {
    calls.length = 0;
    home = `/home/${username}`;
    serviceUser = username;
    assert.equal(await launch(), 1);
    assert.deepEqual(calls, [service, "FAILED\n"]);
  }
});

test("正式只传四项和停流回调，3061 本机匿名三检通过后排空", async () => {
  assert.equal(await launch(), 0);
  assert.deepEqual(calls, [
    service,
    ...names,
    [],
    "/health",
    "/ready",
    "/api/v1/session",
    "READY\n",
    "停止",
  ]);
});

test("错误监听、匿名会话被放行、探测写 Cookie 或中止时不报就绪且回收一次", async () => {
  for (changed of ["端口", "主机", "匿名放行", "写入会话", "中止"]) {
    calls.length = 0;
    assert.equal(await launch(), 1);
    assert.equal(calls.at(-1), "FAILED\n");
    assert.equal(calls.filter((v) => v === "停止").length, 1);
    assert.ok(!calls.includes("READY\n"));
    if (["端口", "主机"].includes(changed)) assert.ok(!calls.includes("/health"));
  }
});

test("独立用户单元只取正式配置和同一应用密钥，不代启其他服务", () => {
  const lines = readFileSync(unit, "utf8").split(/\r?\n/);
  const list = (name) =>
    lines.filter((l) => l.startsWith(`${name}=`)).map((l) => l.slice(name.length + 1));
  assert.deepEqual(list("WorkingDirectory"), ["%h/odysseia/production/current"]);
  assert.deepEqual(list("RuntimeDirectory"), [service]);
  assert.deepEqual(list("RuntimeDirectoryMode"), ["0700"]);
  assert.deepEqual(
    list("LoadCredential").sort(),
    [
      "clientSecret:%h/.config/odysseia/officialClientSecret",
      "deployment:%h/odysseia/production/config/deployment.json",
      ...names.slice(1).map((name) => `${name}:%h/odysseia/production/config/${name}`),
    ].sort(),
  );
  assert.deepEqual(list("ExecStart"), [
    "%h/odysseia/tools/node-v24.24.0-linux-x64/bin/node --no-global-search-paths apps/server/production-linux.mjs",
  ]);
  assert.deepEqual(list("RestartPreventExitStatus"), ["78"]);
  assert.deepEqual(
    list("ConditionPathExists"),
    ["storage-production.v1", "postgres.system-id", "storage-production.ready.json"].map(
      (name) => `%h/odysseia/production/state/${name}`,
    ),
  );
  assert.deepEqual(
    list("ExecStartPre"),
    ["db", "cache"].map(
      (name) => `/usr/bin/systemctl --user --quiet is-active ${service}-${name}.service`,
    ),
  );
  assert.ok(
    !lines.some((line) =>
      /^(Environment|EnvironmentFile|Wants|Requires|SetCredential)=|odysseia-four|odysseia-db-six|odysseia-cache-six/.test(
        line,
      ),
    ),
  );
});

test("恢复存在未确认席位时仅报告隔离桌数，其余桌正常服务", async () => {
  changed = "隔离";
  assert.equal(await launch(), 0);
  assert.deepEqual(
    calls.filter((v) => Array.isArray(v) && v[0] === "隔离"),
    [["隔离", "3\n"]],
  );
  assert.equal(calls.filter((v) => v === "ROOMS_ISOLATED 3\n").length, 1);
  assert.ok(calls.includes("READY\n"));
  assert.ok(!listeners.has("odysseia.rooms.isolated"));
});

test("七款入口核对 current 及实际入口，读取四项凭据后执行同一健康检查及排空", async () => {
  entryName = "production-seven-linux.mjs";
  changed = "入口";
  assert.equal(await launch(), 1);
  assert.deepEqual(calls, [service, "FAILED\n"]);
  calls.length = 0;
  changed = undefined;
  assert.equal(await launch(), 0);
  assert.deepEqual(calls, [
    service,
    ...names,
    "七款",
    [],
    "/health",
    "/ready",
    "/api/v1/session",
    "READY\n",
    "停止",
  ]);
});

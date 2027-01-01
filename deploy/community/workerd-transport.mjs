// 仅本机独立测试。单个随机监听由 Node 持有，workerd test 只连接这个端口。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, mkdtemp, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const host = "127.0.0.1";
const wsProbe = "workerd-probe.mjs";
const loginProbe = "workerd-login-probe.mjs";
const chessProbe = "workerd-chess-probe.mjs";
const linkProbe = "workerd-link-probe.mjs";

function entryFor(scenario) {
  if (scenario === "link") return linkProbe;
  if (scenario === "chess") return chessProbe;
  return scenario ? loginProbe : wsProbe;
}

function probeFiles(probe) {
  return probe === chessProbe ? [chessProbe, loginProbe, "workerd-chess-game.mjs"] : [probe];
}

function config(port, req, scenario) {
  assert.ok(Number.isInteger(port) && port > 0 && port <= 65535 && port !== 3061);
  // 请求已经过原回环用例的精确白名单，端口来自本进程实际监听。
  const fields = scenario
    ? { CASE: scenario }
    : {
        SITE: req.headers.origin,
        PATH: req.url,
        UPGRADE: req.headers.upgrade,
        DISCARD: req.headers["x-local-discard"],
      };
  const text = Object.entries(fields)
    .map(([name, value]) => `(name="${name}", text=${JSON.stringify(value)})`)
    .join(", ");
  const date = 'compatibilityDate="2026-12-17"';
  const pages = '(name="pages/_worker.js", esModule=embed "_worker.js")';
  const entry = entryFor(scenario);
  const files = probeFiles(entry)
    .map((file, i) => `(name="${i === 0 ? "probe.js" : file}", esModule=embed "${file}")`)
    .join(", ");
  return `using Workerd = import "/workerd/workerd.capnp";
const local :Workerd.Config = (
  services = [
    (name="internet", network=(allow=[], deny=["0.0.0.0/0", "::/0"])),
    (name="loop", external=(address="127.0.0.1:${port}", http=())),
    (name="origin", worker=(${date},
      modules=[(name="origin.js", esModule=embed "origin.js"), ${pages}],
      bindings=[(name="GAME", service="loop")])),
    (name="pages", worker=(${date},
      modules=[(name="entry.js", esModule="export {default} from './pages/_worker.js';"), ${pages}],
      bindings=[(name="INTERNAL", service="origin"), (name="COMMUNITY_OPEN", text="approved")])),
    (name="probe", worker=(${date},
      modules=[${files}],
      bindings=[(name="PAGES", service="pages"), ${scenario ? "" : '(name="LINK", service="loop"), '}${text}]))
  ], sockets = []
);\n`;
}

async function execute(exe, source, probe = wsProbe) {
  const dir = await mkdtemp(join(tmpdir(), "four-ws-"));
  const files = [];
  try {
    for (const name of ["pages/_worker.js", "origin.js", ...probeFiles(probe)]) {
      const file = join(dir, name.split("/").at(-1));
      await copyFile(new URL(name, import.meta.url), file);
      files.push(file);
    }
    const file = join(dir, "local.capnp");
    await writeFile(file, source, { flag: "wx" });
    files.push(file);
    const exit = await new Promise((resolve, reject) => {
      const child = spawn(exe, ["test", "local.capnp", "probe"], {
        cwd: dir,
        windowsHide: true,
        // 登录用例的响应、重定向地址和运行时错误全部留在进程内。
        stdio: ["ignore", "ignore", probe === wsProbe ? "inherit" : "ignore"],
        timeout: 50000,
        env: { SystemRoot: "C:\\Windows", TEMP: dir, TMP: dir },
      });
      child.once("error", reject);
      child.once("close", resolve);
    });
    assert.equal(exit, 0, "workerd 未正常完成");
  } finally {
    for (const file of files) await unlink(file);
    await rmdir(dir);
  }
}

// 仅配对这一次用例的两条回环连接。消息限于本例的 Engine.IO 包和固定二进制。
function pair(ui, link, fail) {
  function wire(from, to, up) {
    let count = 0;
    const fixed = Buffer.from(up ? [0, 255, 128, 13, 10, 1] : [1, 10, 13, 128, 255, 0]);
    const pattern = up
      ? /^(40|41|3|451-\["up",\{.*\}\])$/
      : /^(0\{.*\}|40\{.*\}|2|451-\["down",\{.*\}\])$/;
    from.on("error", fail);
    from.on("message", (bytes, binary) => {
      if (
        ++count > 8 ||
        bytes.length > 4096 ||
        (binary ? !fixed.equals(bytes) : !pattern.test(bytes.toString()))
      ) {
        fail(Error("出现预期外的本机帧"));
        return;
      }
      to.send(bytes, { binary });
    });
  }
  wire(ui, link, true);
  wire(link, ui, false);
  ui.once("close", () => link.close(1000));
  link.once("close", () => ui.close(1000));
}

async function verify(exe) {
  assert.ok(process.platform === "win32" && /^C:[\\/].+[\\/]workerd\.exe$/i.test(exe));
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(exe)) hash.update(chunk);
  assert.equal(
    hash.digest("hex"),
    "1d35944ff4eea1432f0d733b854235ad3549bd32ab62647e0d060c543abe8623",
  );
}

// 仅合成测试开放这一路。登录探针不配对连接，也不获得直接访问回环的绑定。
export async function runLogin(exe, port, scenario) {
  assert.equal(process.env.NODE_ENV, "test");
  assert.ok(["home", "invite", "nonmember", "role", "chess"].includes(scenario));
  await verify(exe);
  await execute(exe, config(port, undefined, scenario), entryFor(scenario));
}

export async function runLink(exe, port) {
  assert.equal(process.env.NODE_ENV, "test");
  await verify(exe);
  await execute(exe, config(port, undefined, "link"), linkProbe);
}

async function main(exe) {
  await verify(exe);
  const { runTransport } = await import("../../apps/server/test/community-transport.mjs");
  let task;
  let state = "ui";
  try {
    await runTransport(undefined, (http, ws, allowed, fail) => {
      const handlers = http.listeners("upgrade");
      assert.equal(handlers.length, 1);
      const [upgrade] = handlers;
      http.off("upgrade", upgrade);
      let waiting;
      http.on("upgrade", (req, socket, head) => {
        try {
          assert.equal(socket.remoteAddress, host);
          if (state === "ui") {
            assert.ok(allowed(req) && req.headers["x-local-discard"] === "1");
            waiting = [req, socket, head];
            state = "game";
            task = execute(exe, config(http.address().port, req));
            task.catch(fail);
          } else if (state === "game") {
            assert.ok(allowed(req) && !("x-local-discard" in req.headers));
            state = "link";
            upgrade.call(http, req, socket, head);
          } else {
            assert.ok(state === "link" && req.method === "GET" && req.url === "/__pair");
            state = "paired";
            ws.handleUpgrade(req, socket, head, (link) => {
              ws.handleUpgrade(...waiting, (ui) => pair(ui, link, fail));
            });
          }
        } catch (error) {
          socket.destroy();
          fail(error);
        }
      });
    });
    assert.equal(state, "paired");
  } finally {
    await task;
  }
}

if (import.meta.main) {
  assert.ok(process.env.NODE_ENV === "test" && process.argv.length === 3, "仅限独立本机测试");
  await main(process.argv[2]);
  assert.ok(!process.exitCode, "本机回收未按时完成");
  console.log("本机 workerd 双层绑定真实升级、双向二进制、心跳及关闭通过，未连接云端。");
}

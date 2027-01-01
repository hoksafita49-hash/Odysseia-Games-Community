// 隔离容量诊断。只在首个 Fastify 实例初始化时开始，在所有工作结束后汇总。
// 不启动调试监听，不持久化原始采样，也不改计时、业务入口和保护条件。
import { channel } from "node:diagnostics_channel";
import { fstatSync, readdirSync, writeSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMainThread } from "node:worker_threads";
import { capacityArgs } from "./mixed.mjs";
import { isolation } from "./transport.mjs";

const root = new URL("../../", import.meta.url);
const source = fileURLToPath(root);
const marker = "/node_modules/";
const known = new Map();

// 路径完全由本表生成。未知脚本、动态代码、包管理器路径、宿主路径只计入组别。
function allow(group, dir, names, ext = "js") {
  for (const file of names.split(" ")) {
    const path = `${dir}/${file}.${ext}`;
    known.set(path, { group, path });
  }
}
allow("load", "tests/capacity", "six mixed play transport spectators watch-fixture club", "mjs");
allow("load", "tests/free-v2-01", "fixture-four play-four free-private", "mjs");
allow("load", "tests/free-v2-15", "mount-four", "mjs");
allow("load", "tests/phase1", "issuer", "mjs");
allow("measure", "tests/capacity", "monitor profile", "mjs");
allow(
  "server",
  "apps/server/dist",
  "index community config four six provider realtime services session-checks rooms web friend-entry",
);
allow(
  "rooms",
  "apps/server/four",
  "assembly launch-port launch-rooms mahjong-port fog-port fuse-port party runtime summary",
  "mjs",
);
allow("auth", "packages/auth/dist", "index security ports discord rate-limits");
allow("storage", "packages/database/dist", "index web rooms party");
allow("shared", "packages/core/dist", "index room server web");
allow("engine", "packages/game-sdk/dist", "index bluff");
allow("engine", "games/doudizhu/dist", "index model free-room plays round cards result");
allow("engine", "games/xiangqi/dist", "index board turn rulings");
allow(
  "engine",
  "games/bomb-party/dist",
  "index model deck resolve round round-play round-board view snapshot",
);
allow("engine", "games/bluff-deck/dist", "index redeal fog-harbor");
allow(
  "engine",
  "games/mahjong/dist",
  "index core/index core/tiles core/shapes core/response standard/engine standard/table standard/options standard/free standard/index standard/score sichuan/free-room sichuan/index sichuan/model sichuan/play sichuan/rules sichuan/settlement sichuan/view",
);
allow(
  "load",
  "apps/web/src",
  "watch-table party/frame fog-harbor/projection fog-harbor/table fuse-view",
  "ts",
);
for (const variant of ["cjs", "esm"]) {
  allow(
    "wsClient",
    `node_modules/socket.io-client/build/${variant}`,
    "index manager socket url on",
  );
  allow(
    "wsClient",
    `node_modules/engine.io-client/build/${variant}`,
    "index socket transport util transports/websocket transports/websocket.node",
  );
  allow("wsShared", `node_modules/socket.io-parser/build/${variant}`, "index binary is-binary");
  allow(
    "wsShared",
    `node_modules/engine.io-parser/build/${variant}`,
    "index decodePacket encodePacket commons",
  );
}
allow(
  "wsServer",
  "node_modules/socket.io/dist",
  "client index namespace socket typed-events broadcast-operator",
);
allow("wsServer", "node_modules/engine.io/build", "server socket transport transports/websocket");
allow("wsServer", "node_modules/socket.io-adapter/dist", "in-memory-adapter index");
allow(
  "wsShared",
  "node_modules/ws/lib",
  "websocket websocket-server receiver sender buffer-util validation event-target permessage-deflate",
);
allow("wsShared", "node_modules/@socket.io/component-emitter/lib/cjs", "index");
allow(
  "http",
  "node_modules/fastify",
  "fastify lib/content-type-parser lib/context lib/handle-request lib/hooks lib/reply lib/request lib/route lib/server lib/validation lib/wrap-thenable",
);
allow("http", "node_modules/@fastify/cookie", "plugin signer");
allow("http", "node_modules/find-my-way", "index lib/node lib/url-sanitizer");
allow("pg", "node_modules/pg/lib", "client connection query result utils defaults");
allow("pg", "node_modules/pg-pool", "index");
allow(
  "pg",
  "node_modules/pg-protocol/dist",
  "index parser buffer-reader buffer-writer serializer messages",
);
allow("pg", "node_modules/pg-types/lib", "textParsers");
allow(
  "redis",
  "node_modules/@redis/client/dist/lib",
  "client/index client/socket client/commands-queue client/parser client/linked-list RESP/decoder RESP/encoder",
);

function location(frame) {
  if (frame.functionName === "(idle)") return { group: "idle" };
  if (frame.functionName === "(garbage collector)") return { group: "gc" };
  const url = frame.url;
  if (!url) return { group: "vm" };
  if (url.startsWith("node:")) return { group: "node" };
  const path = url.startsWith(root.href)
    ? url.slice(root.href.length)
    : url.startsWith(source)
      ? url.slice(source.length)
      : "";
  if (!path) return { group: "other" };
  const dep = path.lastIndexOf(marker);
  const key = dep < 0 ? path : path.slice(dep + 1);
  return known.get(key) ?? { group: key.startsWith("node_modules/") ? "dependency" : "other" };
}

function tally(groups, key, us) {
  groups[key] ??= [0, 0, 0];
  const row = groups[key];
  row[0]++;
  if (us < 10000000) row[1]++;
  else if (us < 20000000) row[2]++;
}

// 各组三元数依次为全程、前 10 秒、第二个 10 秒。窗口以采样起点为准。
// groups 按栈顶，owners 按最近可识别的调用方。两个口径均独立求和，不能相加。
export function summarize({ nodes, samples, timeDeltas }) {
  if (!samples?.length || samples.length !== timeDeltas?.length) throw Error("缺少容量采样");
  const groups = {},
    owners = {},
    frames = new Map(),
    parent = new Map(),
    modules = new Map();
  for (const node of nodes) {
    const frame = location(node.callFrame);
    frames.set(node.id, frame);
    for (const child of node.children ?? []) parent.set(child, node.id);
    if (!frame.path) continue;
    if (!modules.has(frame.path))
      modules.set(frame.path, { path: frame.path, count: 0, lines: new Map() });
    const m = modules.get(frame.path);
    for (const { line, ticks } of node.positionTicks ?? []) {
      if (
        Number.isSafeInteger(line) &&
        line > 0 &&
        line < 1000000 &&
        Number.isSafeInteger(ticks) &&
        ticks > 0
      )
        m.lines.set(line, (m.lines.get(line) ?? 0) + ticks);
    }
  }
  const caller = new Map();
  let us = 0;
  for (const [i, id] of samples.entries()) {
    us += timeDeltas[i];
    const frame = frames.get(id);
    if (!frame || !Number.isSafeInteger(us)) throw Error("无效容量采样");
    if (frame.path) modules.get(frame.path).count++;
    tally(groups, frame.group, us);
    if (!caller.has(id)) {
      let owner = frame.group,
        at = id;
      // 异步边界不猜测归属。内建函数和共享传输只在当前栈中寻找直接调用方。
      if (owner !== "idle" && owner !== "gc") {
        for (let depth = 0; depth < 256 && at !== undefined; depth++) {
          const entry = frames.get(at);
          if (entry?.path && entry.group !== "wsShared" && entry.group !== "shared") {
            owner = entry.group;
            break;
          }
          at = parent.get(at);
        }
      }
      caller.set(id, owner);
    }
    tally(owners, caller.get(id), us);
  }
  const top = [...modules.values()]
    .filter((m) => m.count > 0)
    .sort((a, b) => b.count - a.count || a.path.localeCompare(b.path))
    .slice(0, 25)
    .map(({ path, count, lines }) => {
      // V8 的 positionTicks 按真实运行文件从 1 编行。无定位则用 0，不用函数首行冒充热点。
      const [line, ticks] = [...lines].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0] ?? [0, 0];
      return { path, count, line, ticks };
    });
  return { samples: samples.length, groups, owners, top };
}

function allowed() {
  const flags = [...process.execArgv];
  if (flags[0] === "--max-old-space-size=768") flags.shift();
  const [target, ...args] = process.argv.slice(1);
  const options = capacityArgs(args);
  return (
    isMainThread &&
    !import.meta.main &&
    flags.length === 2 &&
    flags[0] === "--import" &&
    resolve(flags[1]) === fileURLToPath(import.meta.url) &&
    target &&
    resolve(target) === fileURLToPath(new URL("./six.mjs", import.meta.url)) &&
    options &&
    process.env.NODE_ENV === (options.isolated ? "test" : "development") &&
    process.env.ODYSSEIA_PARTY_QA === "temporary" &&
    process.env.ODYSSEIA_CAPACITY_QA === "isolated"
  );
}

function report(data = { samples: 0, groups: {}, owners: {}, top: [] }) {
  try {
    const line = Buffer.from(`CAP_PROFILE ${JSON.stringify(data)}\n`);
    for (let offset = 0; offset < line.length; ) {
      const n = writeSync(2, line, offset, line.length - offset);
      if (!n) throw Error("脱敏摘要未写完");
      offset += n;
    }
  } catch {
    process.exitCode = 1;
  }
}
async function preload() {
  if (!allowed()) throw Error("仅限容量入口");
  const stdin = fstatSync(0);
  isolation({
    platform: process.platform,
    env: process.env,
    devices: readdirSync("/sys/class/net"),
    interfaces: networkInterfaces(),
    pipe: stdin.isFIFO() || stdin.isSocket(),
  });
  const { Session, url } = await import("node:inspector/promises");
  if (url()) throw Error("调试端口已打开");
  const session = new Session();
  session.connect();
  try {
    await session.post("Profiler.enable");
    await session.post("Profiler.setSamplingInterval", { interval: 2000 });
  } catch (error) {
    session.disconnect();
    throw error;
  }
  const init = channel("fastify.initialization");
  let started;
  const begin = () => {
    init.unsubscribe(begin);
    started = session.post("Profiler.start").then(
      () => true,
      () => false,
    );
  };
  init.subscribe(begin);
  process.once("beforeExit", async () => {
    init.unsubscribe(begin);
    let summary;
    try {
      if (await started) {
        const { profile } = await session.post("Profiler.stop");
        summary = summarize(profile);
      }
    } catch {
      // 不能回显调用栈或原始数据。采样缺失时外层必须拒收。
    } finally {
      session.disconnect();
    }
    if (!summary) process.exitCode = 1;
    report(summary);
  });
}

if (
  import.meta.main ||
  process.execArgv.some((v) => v === "--import" || v.startsWith("--import="))
) {
  try {
    await preload();
  } catch {
    report();
    process.exit(1);
  }
}

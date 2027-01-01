// 仅供独立无身份联调。导入不会监听，握手及帧检查不依赖外部配置。
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { Server } from "socket.io";

const host = "127.0.0.1";
const site = "https://games.example.invalid";
const up = Buffer.from([0, 255, 128, 13, 10, 1]);
const down = Buffer.from([1, 10, 13, 128, 255, 0]);
const headers = new Set([
  "host",
  "connection",
  "origin",
  "accept",
  "accept-encoding",
  "accept-language",
  "user-agent",
  "cache-control",
  "pragma",
  "content-length",
]);
const handshake = new Set([
  ...headers,
  "upgrade",
  "sec-websocket-key",
  "sec-websocket-version",
  "sec-websocket-extensions",
]);

function allowed(req, ws) {
  const names = ws ? handshake : headers;
  return (
    req.method === "GET" &&
    req.headers.origin === site &&
    (req.headers["content-length"] ?? "0") === "0" &&
    Object.keys(req.headers).every((key) => names.has(key)) &&
    (ws
      ? req.url === "/socket.io/?EIO=4&transport=websocket" &&
        req.headers.upgrade?.toLowerCase() === "websocket"
      : req.url === "/api/v1/session")
  );
}

function attach(http) {
  const done = Promise.withResolvers();
  let phase = "session";
  function fail() {
    phase = "failed";
    done.reject(Error("匿名联调协议不符"));
  }
  function step(from, to, valid = true) {
    if (phase !== from || !valid) {
      fail();
      return false;
    }
    phase = to;
    return true;
  }
  const io = new Server(http, {
    serveClient: false,
    transports: ["websocket"],
    maxHttpBufferSize: 4096,
    allowRequest: (req, next) => next(null, phase === "open" && allowed(req, true)),
  });
  // 独立空服务器。普通 HTTP 不交给 Engine.IO，升级先检查原始路径及业务头。
  const upgrades = http.listeners("upgrade");
  assert.equal(upgrades.length, 1);
  const [upgrade] = upgrades;
  http.off("upgrade", upgrade);
  http.removeAllListeners("request");
  http.on("request", (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (!step("session", "upgrade", allowed(req, false))) return res.writeHead(403).end();
    res.writeHead(401, { "Content-Type": "application/json" });
    res.end('{"ok":false,"error":{"code":"UNAUTHORIZED"}}');
  });
  http.on("upgrade", (req, socket, head) => {
    if (!step("upgrade", "open", allowed(req, true))) return socket.destroy();
    upgrade.call(http, req, socket, head);
  });

  // Engine.IO 已去掉消息前缀 4。只收默认命名空间、单附件、一次真实应答及主动断开。
  io.engine.on("connection", (engine) => {
    step("open", "connect", engine.transport.name === "websocket");
    engine.on("packetCreate", ({ type }) => {
      if (type === "ping") step("ping", "pong");
    });
    engine.on("packet", ({ type, data }) => {
      if (type === "pong") return step("pong", "quit", !data);
      if (type !== "message") return fail();
      if (phase === "connect") return step("connect", "auth", data === "0" || data === "0{}");
      if (phase === "up") {
        return step("up", "binary", data === '51-["up",{"_placeholder":true,"num":0}]');
      }
      if (phase === "binary")
        return step("binary", "event", Buffer.isBuffer(data) && data.equals(up));
      step("quit", "disconnect", data === "1");
    });
    engine.once("close", () => {
      if (step("close", "done")) done.resolve();
    });
  });
  io.use((socket, next) => {
    if (step("auth", "up", Object.keys(socket.handshake.auth).length === 0)) next();
    else next(Error("拒绝"));
  });
  io.on("connection", (socket) => {
    socket.on("up", (data) => {
      if (step("event", "ping", Buffer.isBuffer(data) && data.equals(up)))
        socket.emit("down", down);
    });
    socket.once("disconnect", (reason) => {
      step("disconnect", "close", reason === "client namespace disconnect");
    });
  });
  return { io, done: done.promise, complete: () => phase === "done", fail };
}

export async function withLink(run) {
  assert.ok(process.env.NODE_ENV === "test" && typeof run === "function", "仅限独立本机测试");
  const http = createServer({ headersTimeout: 5000, requestTimeout: 5000 });
  const peers = new Set();
  http.on("connection", (peer) => {
    peers.add(peer);
    peer.once("close", () => peers.delete(peer));
  });
  const link = attach(http);
  http.on("error", link.fail);
  let timeout;
  try {
    const drive = async () => {
      http.listen(0, host);
      await once(http, "listening");
      const addr = http.address();
      assert.ok(addr?.address === host && addr.port > 0 && addr.port !== 3061);
      return run(addr.port);
    };
    const [value] = await Promise.race([
      Promise.all([drive(), link.done]),
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(Error("本机联调超时")), 45000);
      }),
    ]);
    assert.ok(link.complete() && link.io.engine.clientsCount === 0);
    return value;
  } catch {
    throw Error("本机匿名传输未完成");
  } finally {
    clearTimeout(timeout);
    const closing = link.io.close();
    for (const peer of peers) peer.destroy();
    let bound;
    try {
      await Promise.race([
        closing,
        new Promise((_, reject) => {
          bound = setTimeout(() => reject(Error("回环关闭超时")), 5000);
        }),
      ]);
      assert.ok(!http.listening && http.address() === null);
    } finally {
      clearTimeout(bound);
    }
  }
}

// 独立进程手动执行。默认只验回环，组合用例仅在升级前处理内存请求。
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { Server } from "socket.io";
import { io } from "socket.io-client";

const host = "127.0.0.1";
const site = "https://games.example.invalid";
const up = Buffer.from([0, 255, 128, 13, 10, 1]);
const down = Buffer.from([1, 10, 13, 128, 255, 0]);

function allowed(req) {
  const { origin, upgrade } = req.headers;
  return (
    req.socket.remoteAddress === host &&
    req.method === "GET" &&
    req.url === "/socket.io/?EIO=4&transport=websocket" &&
    origin === site &&
    upgrade?.toLowerCase() === "websocket" &&
    !req.headers.cookie &&
    !req.headers.authorization
  );
}

export async function runTransport(route, localTest) {
  assert.equal(process.env.NODE_ENV, "test");
  assert.ok(!(route && localTest));
  const http = createServer((_, res) => res.writeHead(404).end());
  const peers = new Set();
  http.on("connection", (peer) => {
    peers.add(peer);
    peer.once("close", () => peers.delete(peer));
  });
  const server = new Server(http, {
    serveClient: false,
    transports: ["websocket"],
    maxHttpBufferSize: 4096,
    allowRequest: (req, next) => next(null, allowed(req)),
  });
  let client;
  const result = Promise.withResolvers();
  const deadline = setTimeout(() => result.reject(Error("回环传输超时")), 40000);
  let phase = "连接";
  function step(from, to, ok = true) {
    if (phase !== from || !ok) {
      result.reject(Error("回环帧或顺序不符"));
      return false;
    }
    phase = to;
    return true;
  }
  try {
    if (localTest) {
      // 独立无监听的握手器，避免把客户端配对连接交给 Engine.IO 的会话头处理器。
      const Handshake = server.engine.ws.constructor;
      const pair = new Handshake({ noServer: true, clientTracking: false, maxPayload: 4096 });
      http.once("close", () => pair.close());
      localTest(http, pair, allowed, result.reject);
    }
    if (route) {
      // 复用原来的唯一升级处理器。两层校验完成前不得交给 Engine.IO。
      const handlers = http.listeners("upgrade");
      assert.equal(handlers.length, 1);
      const [upgrade] = handlers;
      http.off("upgrade", upgrade);
      let seen = false;
      http.on("upgrade", async (req, socket, head) => {
        try {
          assert.ok(!seen && allowed(req));
          seen = true;
          const input = new Request(site + req.url, { method: req.method, headers: req.headers });
          const request = await route(input);
          const url = new URL(request.url);
          assert.equal(url.origin, "http://127.0.0.1:3061");
          assert.equal(request.method, req.method);
          assert.equal(url.pathname + url.search, req.url);
          assert.deepEqual([...request.headers.keys()], ["origin", "upgrade"]);
          // 只保留这条本机连接的握手字段。业务头、路径和查询全部取自 GAME 收件。
          const headers = Object.fromEntries(request.headers);
          for (const name of ["host", "connection", "sec-websocket-key", "sec-websocket-version"]) {
            assert.equal(typeof req.headers[name], "string");
            headers[name] = req.headers[name];
          }
          req.url = url.pathname + url.search;
          req.rawHeaders = Object.entries(headers).flat();
          req.headers = headers;
          assert.ok(allowed(req) && !socket.destroyed);
          upgrade.call(http, req, socket, head);
        } catch (error) {
          socket.destroy();
          result.reject(error);
        }
      });
    }
    server.on("connection", (socket) => {
      const engine = socket.conn;
      if (!step("连接", "上行", engine.transport.name === "websocket")) return;
      socket.on("up", (data) => {
        if (step("上行", "下行", Buffer.isBuffer(data) && data.equals(up))) {
          socket.emit("down", down);
        }
      });
      engine.on("packetCreate", ({ type }) => {
        if (type === "ping") step("发心跳", "收心跳");
      });
      engine.on("packet", ({ type }) => {
        if (type === "pong" && step("收应答", "关闭")) client.disconnect();
      });
      socket.once("disconnect", (reason) => {
        step("关闭", "命名空间已关", reason === "client namespace disconnect");
      });
      engine.once("close", () => {
        if (step("命名空间已关", "已关")) result.resolve();
      });
    });
    http.once("error", result.reject);
    http.listen(0, host, () => {
      const { port } = http.address();
      client = io(`http://${host}:${port}`, {
        autoConnect: false,
        forceNew: true,
        reconnection: false,
        timestampRequests: false,
        transports: ["websocket"],
        extraHeaders:
          route || localTest ? { Origin: site, "X-Local-Discard": "1" } : { Origin: site },
        timeout: localTest ? 10000 : 5000,
      });
      client.on("connect_error", result.reject);
      client.on("disconnect", (reason) => {
        if (phase !== "关闭" || reason !== "io client disconnect") {
          result.reject(Error("客户端异常断开"));
        }
      });
      client.on("connect", () => {
        client.io.engine.on("packet", ({ type }) => {
          if (type === "ping") step("收心跳", "收应答");
        });
        client.emit("up", up);
      });
      client.on("down", (data) => {
        step("下行", "发心跳", Buffer.isBuffer(data) && data.equals(down));
      });
      client.connect();
    });
    await result.promise;
    assert.equal(client.connected, false);
    assert.equal(client.io.engine.readyState, "closed");
    assert.equal(server.engine.clientsCount, 0);
  } finally {
    clearTimeout(deadline);
    // 独立进程兜底，关停卡住也不能把失败报成通过。
    const bound = setTimeout(() => {
      if (!localTest) process.exit(1);
      // 组合测试仍要等 workerd test 自退并检查退出码。
      process.exitCode = 1;
      for (const peer of peers) peer.destroy();
    }, 5000);
    client?.disconnect();
    const closed = http.listening ? once(http, "close") : Promise.resolve();
    const closing = server.close();
    if (phase !== "已关") {
      for (const peer of peers) peer.destroy();
    }
    await Promise.all([closed, closing]);
    assert.equal(http.listening, false);
    if (localTest) clearTimeout(bound);
    else bound.unref();
  }
}

if (import.meta.main) {
  assert.ok(
    process.env.NODE_ENV === "test" && process.argv.length === 2,
    "仅限独立测试进程无参执行",
  );
  await runTransport();
  console.log("本机回环的二进制双向传输、默认心跳往返、连接及监听关闭均通过。");
}

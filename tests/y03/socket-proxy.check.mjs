import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, request } from "node:http";
import { test } from "node:test";
import { roomUpgrade } from "./socket-proxy.mjs";

test("浏览器代理只向本次随机回环后端升级房间连接，保留 Origin 和首帧", {
  timeout: 4000,
}, async (t) => {
  const site = "http://test.invalid",
    host = "test.invalid";
  const app = createServer(),
    proxy = createServer();
  for (const server of [app, proxy]) {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
  }
  const requests = [];
  app.on("upgrade", (req, socket) => {
    requests.push([req.url, req.headers.origin, req.headers.host]);
    socket.on("error", () => socket.destroy());
    socket.end(
      "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\nfirst",
    );
  });
  proxy.on("connect", roomUpgrade(proxy, app.address().port, site));
  async function run(path, origin = site) {
    const req = request({
      host: "127.0.0.1",
      port: proxy.address().port,
      method: "CONNECT",
      path: host,
    });
    req.end();
    const [, socket] = await once(req, "connect");
    const chunks = [];
    socket.on("data", (c) => chunks.push(c));
    socket.write(
      `GET ${path} HTTP/1.1\r\nHost: ${host}\r\nOrigin: ${origin}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`,
    );
    await once(socket, "close");
    return Buffer.concat(chunks).toString();
  }
  const path = "/socket.io/?transport=websocket";
  assert.match(await run(path), /^HTTP\/1.1 101[\s\S]*first$/);
  assert.equal(await run("/"), "");
  assert.equal(await run(path, "http://other.invalid"), "");
  assert.deepEqual(requests, [[path, site, host]]);
});

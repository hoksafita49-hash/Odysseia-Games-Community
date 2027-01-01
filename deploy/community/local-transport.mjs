// 仅内存绑定。没有部署、连接器或实际站点开关，也不向目标 URL 发起 fetch。
import assert from "node:assert/strict";
import origin from "./origin.js";
import pages, { site } from "./pages/_worker.js";

export async function localRoute(input) {
  assert.equal(process.env.NODE_ENV, "test");
  assert.equal(input.headers.get("origin"), site);
  assert.equal(input.headers.get("x-local-discard"), "1");
  // Node 的 Response 不支持 101。仅模拟平台返回对象，实际握手和帧仍走本机连接。
  const simulated = Object.freeze({ status: 101, webSocket: Object.freeze({}) });
  const calls = [];
  let received;
  const GAME = {
    fetch(request) {
      calls.push("GAME");
      received = request;
      return simulated;
    },
  };
  const response = await pages.fetch(input, {
    COMMUNITY_OPEN: "approved",
    INTERNAL: {
      fetch(request) {
        calls.push("INTERNAL");
        return origin.fetch(request, { GAME });
      },
    },
  });
  assert.equal(response, simulated);
  assert.deepEqual(calls, ["INTERNAL", "GAME"]);
  assert.equal(received.url, "http://127.0.0.1:3061/socket.io/?EIO=4&transport=websocket");
  assert.equal(received.redirect, "manual");
  assert.equal(received.body, null);
  assert.deepEqual([...received.headers.keys()], ["origin", "upgrade"]);
  assert.equal(received.headers.get("origin"), site);
  assert.equal(received.headers.get("upgrade")?.toLowerCase(), "websocket");
  return received;
}

if (import.meta.main) {
  assert.ok(
    process.env.NODE_ENV === "test" && process.argv.length === 2,
    "仅限独立测试进程无参执行",
  );
  const { runTransport } = await import("../../apps/server/test/community-transport.mjs");
  await runTransport(localRoute);
  console.log(
    "两层内存绑定、回环握手、二进制双向、默认心跳及关闭通过。平台 101 为模拟，未验证云端。",
  );
}

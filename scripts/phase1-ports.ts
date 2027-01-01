import assert from "node:assert/strict";
import { Socket } from "node:net";

// 仅由恢复脚本预加载。固定端口，实际连接只能发往本次测试容器。
assert.equal(process.env.NODE_ENV, "test");
const ports = new Map([
  [55433, Number(process.env.QA_PG_PORT)],
  [56380, Number(process.env.QA_REDIS_PORT)],
]);
for (const p of ports.values()) {
  assert.ok(
    Number.isInteger(p) && p > 1024 && p <= 65535 && ![55432, 55433, 56379, 56380].includes(p),
  );
}
Socket.prototype.connect = new Proxy(Socket.prototype.connect, {
  apply(connect, socket, args) {
    // net.createConnection 经规范化后传入 [options, callback]。
    const options = Array.isArray(args[0]) ? args[0][0] : args[0];
    const positional = typeof options === "number" || typeof options === "string";
    const host = positional ? args[1] : options.host;
    const old = Number(positional ? options : options.port);
    if (Number.isInteger(old)) {
      const port = ports.get(old);
      // 基线集成还会在回环随机端口启动 HTTP 服务。
      assert.ok(host === "127.0.0.1" && ![55432, 56379].includes(old), "测试子进程拒绝非隔离目标");
      if (port) {
        if (positional) args[0] = port;
        else options.port = port;
      }
    }
    return Reflect.apply(connect, socket, args);
  },
});

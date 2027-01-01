// 仅替换本次导入的网络、预览与浏览器依赖，不创建监听。
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { registerHooks } from "node:module";
import test from "node:test";
import { bindStub } from "./loopback-stubs.mjs";

const entry = new URL("../phase1/loopback.mjs?close", import.meta.url).href;
const stubs = new Set(["node:http", "node:net", "vite", "@playwright/test", "@odysseia/core"]);
const stubURL = new URL("./loopback-stubs.mjs", import.meta.url).href;

function instance(at) {
  const error = Error(at);
  const calls = [];
  const proxy = Object.assign(new EventEmitter(), {
    listen() {
      if (at === "同步监听") throw error;
      queueMicrotask(() =>
        at === "异步监听" ? proxy.emit("error", error) : proxy.emit("listening"),
      );
    },
    address() {
      if (at === "地址") throw error;
      return { port: 48101 };
    },
    close: () => calls.push("代理"),
    closeAllConnections: () => calls.push("连接"),
  });
  const front = {
    httpServer: {
      address: () => {
        if (at === "预览地址") throw error;
        return { port: 48102 };
      },
    },
    async close() {
      await Promise.resolve();
      calls.push("预览");
    },
  };
  return { at, error, calls, front, proxy };
}

test("回环代理交付前失败逐件回收，交付后由调用方关闭", async (t) => {
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (context.parentURL === entry && stubs.has(name))
        return { shortCircuit: true, url: stubURL };
      return next(name, context);
    },
  });
  const { loopback } = await import(entry).finally(() => hooks.deregister());
  const app = { listen: async () => "http://127.0.0.1:48103", close: assert.fail };
  const normal = instance("成功");
  bindStub(normal);
  const handle = await loopback(app);
  const all = ["代理", "连接", "预览"];
  try {
    for (const at of ["预览地址", "创建", "升级绑定", "同步监听", "异步监听", "地址", "收尾异常"]) {
      await t.test(at, async () => {
        const local = instance(at);
        bindStub(local);
        const cleanup = Error("清理失败");
        if (at === "收尾异常")
          local.proxy.closeAllConnections = () => {
            local.calls.push("连接");
            throw cleanup;
          };
        await assert.rejects(
          loopback(app, undefined, () => {
            if (at === "升级绑定" || at === "收尾异常") throw local.error;
          }),
          (e) =>
            at === "收尾异常"
              ? e.suppressed === local.error && e.error === cleanup
              : e === local.error,
        );
        assert.deepEqual(local.calls, at === "创建" || at === "预览地址" ? ["预览"] : all, at);
        assert.deepEqual(normal.calls, []);
      });
    }
  } finally {
    await handle.close();
    await handle.close();
  }
  assert.deepEqual(normal.calls, all);
});

// 手动本机验收。地址仅用于原站策略校验，所有请求经 workerd 绑定到本次临时监听。
import assert from "node:assert/strict";
import { runLogin } from "./workerd-transport.mjs";

assert.ok(
  import.meta.main && process.env.NODE_ENV === "test" && process.argv.length === 3,
  "仅限独立本机测试",
);
const { withLoginCase } = await import("../../apps/server/test/community-http.mjs");
for (const scenario of ["home", "invite", "nonmember", "role"]) {
  try {
    let attempts = 0;
    await withLoginCase(scenario, async (port) => {
      assert.equal(++attempts, 1);
      await runLogin(process.argv[2], port, scenario);
    });
    assert.equal(attempts, 1);
    console.log("本机双层服务绑定合成登录通过", scenario);
  } catch {
    console.error("本机双层服务绑定合成登录未通过", scenario);
    process.exitCode = 1;
    break;
  }
}

// 仅在独立本机临时环境中验证。不给进程传入任何账号或部署参数。
import assert from "node:assert/strict";
import { runLink } from "./workerd-transport.mjs";

assert.ok(
  import.meta.main && process.env.NODE_ENV === "test" && process.argv.length === 3,
  "仅限独立本机测试",
);
try {
  const { withLink } = await import("../../apps/server/test/community-link.mjs");
  let attempts = 0;
  await withLink(async (port) => {
    assert.equal(++attempts, 1);
    await runLink(process.argv[2], port);
  });
  assert.equal(attempts, 1);
  console.log("本机无账号通道通过，匿名拒绝、二进制双向传输、心跳与关闭均已核对。");
} catch {
  console.error("本机无账号通道未通过");
  process.exitCode = 1;
}

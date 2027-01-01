// 与正式站入口隔离。每席仅使用本次随机回环服务签发的合成身份。
import assert from "node:assert/strict";
import { runLogin } from "./workerd-transport.mjs";

assert.ok(
  import.meta.main && process.env.NODE_ENV === "test" && process.argv.length === 3,
  "仅限独立本机测试",
);
const { withChess } = await import("../../apps/server/test/community-chess.mjs");
try {
  let attempts = 0;
  await withChess(async (port) => {
    assert.equal(++attempts, 1);
    await runLogin(process.argv[2], port, "chess");
  });
  assert.equal(attempts, 1);
  console.log("本机双层服务合成双席通过，象棋邀请、断线续局、23 手将死及同房再开。");
} catch {
  console.error("本机双层服务象棋联调未通过");
  process.exitCode = 1;
}

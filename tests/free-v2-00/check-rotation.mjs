// 在持有本机测试任务独占时一次运行一款。只输出公开步骤，不记录页面或网络内容。
import { checkFreeV2 } from "../free-v2-03/rooms.mjs";
import { checkRotation } from "../free-v2-03/rotation.mjs";

const [game, ...extra] = process.argv.slice(2);
const shared = extra.length === 1 && extra[0] === "--four";
if (
  process.env.NODE_ENV !== "test" ||
  (extra.length && !shared) ||
  !["x1", "d1", "m1", "m2"].includes(game)
) {
  console.error("仅在 NODE_ENV=test 下指定一个首发玩法 x1、d1、m1 或 m2。");
  process.exitCode = 2;
} else {
  let phase = "准备临时站点及合成会话";
  try {
    const { withPlayers, withFourPlayers } = await import("./players.mjs");
    const exercise = async (ctx) => {
      phase = "大厅邀请与开局";
      const { seats } = await checkFreeV2({ ...ctx, shared });
      if (shared) ctx.checkpoint()();
      phase = "桌面操作与模拟手机旋转";
      const { rotations, actCountChecked } = await checkRotation(ctx);
      if (!actCountChecked || rotations < 2 || rotations % 2) throw Error("转屏证据不完整");
      phase = "页面异常检查与回收";
      return { seats, rotations };
    };
    const result = shared
      ? (await withFourPlayers([game], exercise))[0]
      : await withPlayers(game, exercise);
    if (shared) console.log("已验证四款共用大厅与单房席位");
    console.log(game, result.seats, "席，模拟手机转屏", result.rotations, "次，操作与回收通过");
  } catch (error) {
    const detail = /^([xdm][12] · |免费私房验收未通过 · )/.test(error?.message)
      ? error.message
      : "";
    console.error(game, phase, "未通过", detail);
    process.exitCode = 1;
  }
}

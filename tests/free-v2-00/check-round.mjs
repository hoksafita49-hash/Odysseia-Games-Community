// 独占运行一款。使用真实时限，保留从开局到再开期间的同一组页面。
import assert from "node:assert/strict";
import { checkFreeV2 } from "../free-v2-03/rooms.mjs";
import { checkRotation } from "../free-v2-03/rotation.mjs";
import { finish as d1 } from "../free-v2-07/finish.mjs";
import { finish as x1 } from "../free-v2-08/finish.mjs";
import { continueM1 as m1 } from "../free-v2-09a/continue.mjs";
import { continueM2 } from "../free-v2-09b/continue.mjs";
import { rematch } from "./rematch.mjs";

const finish = { d1, x1, m1, m2: (ctx) => continueM2({ ...ctx, untilEnd: true }) };

export async function checkRound(ctx, step) {
  const { game } = ctx;
  assert(process.env.NODE_ENV === "test" && Object.hasOwn(finish, game));
  step(ctx.fromDiscord ? "个人入口及开局" : "共用大厅邀请和开局");
  const opening = await checkFreeV2({ ...ctx, shared: true });
  ctx.checkpoint()();
  step("选中、旋转与首轮");
  const first = await checkRotation(ctx);
  assert(first.actCountChecked && first.rotations >= 2 && first.rotations % 2 === 0);
  step("继续到自然终局");
  const result = await finish[game](ctx);
  if (game === "x1") assert(result.plies === 23 && result.winner === "red");
  else assert.equal(result.finished, true);
  console.log(game, opening.seats, "席已到达终局，待验证原房再开");
  step("原房逐席再开");
  await rematch(ctx);
  step("核对房间数与释放资源");
  return opening.seats;
}

if (import.meta.main) {
  const [game, ...extra] = process.argv.slice(2);
  if (process.env.NODE_ENV !== "test" || extra.length || !Object.hasOwn(finish, game)) {
    console.error("仅接受隔离测试子进程和单个首发玩法");
    process.exitCode = 2;
  } else {
    let stage = "装配";
    try {
      const { withFourPlayers } = await import("./players.mjs");
      const [seats] = await withFourPlayers([game], (ctx) =>
        checkRound(ctx, (next) => {
          stage = next;
        }),
      );

      console.log(game, seats, "席共用大厅、自然终局、原房换局及回收通过");
    } catch (error) {
      // 底层错误可能含页面内容。只留来自实操脚本的公开步骤。
      const detail = /^([xdm][12] · |免费私房验收未通过 · )/.test(error?.message)
        ? error.message
        : "";
      console.error(game, stage, "未通过", detail);
      process.exitCode = 1;
    }
  }
}

// 仓库根运行 node tests/free-v2-15/d1-local.mjs，须 NODE_ENV=test。
import assert from "node:assert/strict";
import { deskControls, labelWindows, waitForPlayers } from "../free-v2-00/desk.mjs";
import { checkFreeV2, isolatedSite } from "../free-v2-03/rooms.mjs";

// 仅用公开行动标志定位首叫窗口，不读取牌面。置前后再次核对，防止恰逢超时换席。
export async function firstCaller(ctx, signal) {
  const { pages } = ctx;
  assert.equal(ctx.game, "d1");
  isolatedSite(ctx, 3);
  signal.throwIfAborted();
  const unchanged = ctx.checkpoint();
  const start = ctx.firstCallAt();
  const tables = pages.map((page) => page.locator(".d-table.dv-root"));
  const turns = await Promise.all(
    tables.map((table) => table.locator(".dv-seat.near .v-seat.current").count()),
  );
  assert(turns.every((n) => n === 0 || n === 1) && turns.filter(Boolean).length === 1);
  const index = turns.indexOf(1);
  signal.throwIfAborted();
  await pages[index].bringToFront();
  signal.throwIfAborted();
  const active = tables[index];
  const moves = active.locator(".d-controls .moves button:enabled");
  const counts = await Promise.all([
    active
      .locator(".dv-seat.near .v-seat.current .v-clock")
      .filter({ hasText: /^[1-8]$/ })
      .count(),
    ...["叫地主", "不叫"].map((name) =>
      active.getByRole("button", { name, exact: true }).and(moves).count(),
    ),
  ]);
  signal.throwIfAborted();
  assert(counts.every((n) => n === 1));
  assert.deepEqual(
    await Promise.all(pages.map((page) => page.title())),
    pages.map((_, i) => `第 ${i + 1} 窗 · 斗地主`),
  );
  signal.throwIfAborted();
  unchanged();
  for (const page of pages) assert.equal(ctx.countActs(page), 0);
  assert.equal(ctx.firstCallAt(), start);
  // 标准首叫 8 秒，从服务端最后一席准备时算起，不延长、不重置。
  const elapsed = Date.now() - start;
  assert(elapsed >= 0 && elapsed < 8000);
  return index + 1;
}

async function main() {
  if (
    process.env.NODE_ENV !== "test" ||
    process.argv.length !== 2 ||
    process.env.PWDEBUG ||
    process.env.DEBUG
  ) {
    console.error("请使用无调试输出的 NODE_ENV=test 环境直接运行本机斗地主三席入口。");
    process.exitCode = 2;
    return;
  }
  const { signal, close } = deskControls();
  let stage = "四桌装配与合成登录";
  try {
    console.log("斗地主 · 请等 READY。用 Alt+Tab 按标题切换三个试桌窗口，切窗时计时继续。");
    console.log("终局后三席各点「再来一局」。关闭三个窗口、输入 STOP 或按 Ctrl+C 结束。");
    const { withD1Desk } = await import("../free-v2-00/players.mjs");
    await withD1Desk(async (ctx) => {
      stage = "三席邀请与准备";
      assert.equal(ctx.game, "d1");
      isolatedSite(ctx, 3);
      const opening = await checkFreeV2({ ...ctx, signal });
      signal.throwIfAborted();
      assert(
        opening.game === "d1" && opening.started && opening.inviteRemoved && opening.seats === 3,
      );
      stage = "首叫交还，若已超时请重新启动";
      await labelWindows(ctx.pages, "斗地主", signal);
      signal.throwIfAborted();
      const caller = await firstCaller(ctx, signal);
      signal.throwIfAborted();
      console.log(`READY 斗地主 · 第 ${caller} 窗首叫，请本人选择「叫地主」或「不叫」。`);
      stage = "三窗及房间回收";
      await waitForPlayers(ctx.pages, signal);
    }, signal);
    console.log("STOPPED 斗地主本机试桌已关闭。");
  } catch {
    // 不输出页面、手牌、邀请地址或底层授权日志。
    console.error(`斗地主本机试桌未正常完成（${stage}）。`);
    process.exitCode = 1;
  } finally {
    close();
  }
}

if (import.meta.main) await main();

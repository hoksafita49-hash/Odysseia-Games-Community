// 仓库根运行 node tests/free-v2-15/x1-local.mjs，须 NODE_ENV=test。只用新开的两个临时窗口。
import assert from "node:assert/strict";
import { deskControls, waitForPlayers } from "../free-v2-00/desk.mjs";
import { checkX1, isolatedSite } from "../free-v2-03/rooms.mjs";

// 开钟之前只调整本次两个 Chromium 窗口。窗口管理器拒绝时仍可手动并排。
async function arrange(pages, signal) {
  const sessions = [];
  try {
    const { left, top, width, height } = await pages[0].evaluate(() => ({
      left: screen.availLeft ?? 0,
      top: screen.availTop ?? 0,
      width: Math.floor(screen.availWidth / 2),
      height: screen.availHeight,
    }));
    if (width < 420 || height < 500) return false;
    const windows = [];
    for (const page of pages) {
      if (signal.aborted) return false;
      const cdp = await page.context().newCDPSession(page);
      sessions.push(cdp);
      if (signal.aborted) return false;
      const { windowId } = await cdp.send("Browser.getWindowForTarget");
      windows.push(windowId);
    }
    if (windows[0] === windows[1]) return false;
    for (const [i, cdp] of sessions.entries()) {
      const windowId = windows[i];
      if (signal.aborted) return false;
      await cdp.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "normal" } });
      if (signal.aborted) return false;
      await cdp.send("Browser.setWindowBounds", {
        windowId,
        bounds: { left: left + i * width, top, width, height },
      });
    }
    return true;
  } catch {
    return false;
  } finally {
    await Promise.allSettled(sessions.map((cdp) => cdp.detach()));
  }
}

async function desk(ctx, signal) {
  const { pages } = ctx;
  assert.equal(ctx.game, "x1");
  isolatedSite(ctx, 2);
  if (signal.aborted) return;
  const arranged = await arrange(pages, signal);
  if (signal.aborted) return;
  if (!arranged) console.log("请将两个试桌窗口并排摆放。");
  // 真实四桌大厅创建免费房，授权后的第二席走邀请对话框，不读写系统剪贴板。
  const opening = await checkX1({ ...ctx, signal });
  if (signal.aborted) return;
  assert(opening.started && opening.inviteRemoved && opening.seats === 2);
  ctx.checkpoint()();
  for (const page of pages) {
    await page
      .locator(".xv2 .xv-message")
      .getByText("0 手", { exact: true })
      .waitFor({ timeout: 5000 });
    if (signal.aborted) return;
    assert.equal(ctx.countActs(page), 0);
  }
  const red = (await pages[0].locator(".xv2 .xv-bottom.xv-red").count()) === 1 ? 0 : 1;
  if (signal.aborted) return;
  await pages[red].bringToFront();
  if (signal.aborted) return;
  console.log(
    `READY 松风棋亭 · 第 ${red + 1} 窗执红先行，第 ${2 - red} 窗执黑。按各自窗口下方的「我」认席。`,
  );
  console.log("终局后两席各点「再来一局」。关闭两个窗口、输入 STOP 或按 Ctrl+C 结束。");
  await waitForPlayers(pages, signal);
}

async function main() {
  if (
    process.env.NODE_ENV !== "test" ||
    process.argv.length !== 2 ||
    process.env.PWDEBUG ||
    process.env.DEBUG
  ) {
    console.error("请使用无调试输出的 NODE_ENV=test 环境直接运行本机双席入口。");
    process.exitCode = 2;
    return;
  }
  const { signal, close } = deskControls();
  let stage = "四桌装配与合成登录";
  try {
    console.log("正在准备松风棋亭。请等 READY 再落子，只使用本次打开的两个窗口。");
    const { withX1Desk } = await import("../free-v2-00/players.mjs");
    if (!signal.aborted)
      await withX1Desk(async (ctx) => {
        stage = "双席入房与初盘";
        await desk(ctx, signal);
        stage = "双窗及房间回收";
      }, signal);
    console.log("STOPPED 松风棋亭本机试桌已关闭。");
  } catch {
    // 不输出底层调用日志、邀请内容或授权回跳地址。
    console.error(`松风棋亭本机试桌未正常完成（${stage}）。`);
    process.exitCode = 1;
  } finally {
    close();
  }
}
if (import.meta.main) await main();

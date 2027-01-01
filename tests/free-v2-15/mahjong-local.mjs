// 仓库根运行 node tests/free-v2-15/mahjong-local.mjs m1 或 m2，须 NODE_ENV=test。
import assert from "node:assert/strict";
import { deskControls, labelWindows, waitForPlayers } from "../free-v2-00/desk.mjs";
import { checkFreeV2, isolatedSite } from "../free-v2-03/rooms.mjs";

const names = { m1: "大众麻将", m2: "四川麻将" };
const title = (game, i) => `第 ${i + 1} 窗 · ${names[game]}`;

// 仅核公开阶段和控件数量，不读取牌面，不替玩家点选。
async function checkSeat(table, exchange, dealer) {
  const active = exchange || dealer;
  const status = exchange ? /^换三张 · 同门 0 \/ 3$/ : dealer ? /^请选择操作$/ : /^等待其他玩家$/;
  const seconds = exchange ? /^(?:[1-9]|1\d|20)\s*秒$/ : /^(?:[1-9]|1[0-5])\s*秒$/;
  const [clock, prompt, hand, enabled, selected, current] = await Promise.all([
    table.locator(".mj-dial time").filter({ hasText: seconds }).count(),
    table.locator(".m-bar [role=status]").filter({ hasText: status }).count(),
    table.locator(".m-hand > button").count(),
    table.locator(".m-hand > button:enabled").count(),
    table
      .locator('.m-hand > button[aria-pressed="true"], .m-bar .moves button[aria-pressed="true"]')
      .count(),
    table.locator(".m-seat.mj-pos-0.current").count(),
  ]);
  assert(clock === 1 && prompt === 1 && hand === (dealer ? 14 : 13));
  assert.equal(enabled > 0, active);
  assert.equal(selected, 0);
  if (!exchange) assert.equal(current, Number(dealer));
}

export async function handOver(ctx, signal) {
  const { pages, game } = ctx;
  assert(Object.hasOwn(names, game));
  isolatedSite(ctx, 4);
  signal.throwIfAborted();
  const unchanged = ctx.checkpoint();
  const start = ctx.openingAt();
  const exchange = game === "m2";
  await labelWindows(pages, names[game], signal);
  signal.throwIfAborted();
  const selector = exchange
    ? '.m-sichuan[data-stage="exchange"]'
    : '.m-table:not(.m-sichuan)[data-stage="turn"]';
  const tables = pages.map((page) => page.locator(selector));
  const dealers = await Promise.all(
    tables.map((table) =>
      table.locator(".m-seat.mj-pos-0 .v-role").filter({ hasText: /^庄 ·/ }).count(),
    ),
  );
  assert(dealers.every((n) => n === 0 || n === 1) && dealers.filter(Boolean).length === 1);
  // 换三张为四席同时操作，仅将一号窗置前。后续由本人切换。
  const index = exchange ? 0 : dealers.indexOf(1);
  signal.throwIfAborted();
  await pages[index].bringToFront();
  signal.throwIfAborted();
  await Promise.all(tables.map((table, i) => checkSeat(table, exchange, dealers[i] === 1)));
  signal.throwIfAborted();
  const labels = await Promise.all(pages.map((page) => page.title()));
  signal.throwIfAborted();
  assert(labels.every((label, i) => label === title(game, i)));
  unchanged();
  for (const page of pages) assert.equal(ctx.countActs(page), 0);
  assert.equal(ctx.openingAt(), start);
  // 标准局从服务端最后一席准备时开始计时，包含标题安装、切窗和核验耗时。
  const elapsed = Date.now() - start;
  assert(elapsed >= 0 && elapsed < (exchange ? 20000 : 15000));
  return index + 1;
}

async function main() {
  const [game, ...extra] = process.argv.slice(2);
  if (
    process.env.NODE_ENV !== "test" ||
    process.env.PWDEBUG ||
    process.env.DEBUG ||
    extra.length ||
    !Object.hasOwn(names, game)
  ) {
    console.error("请使用无调试输出的 NODE_ENV=test 环境，仅传 m1 或 m2。");
    process.exitCode = 2;
    return;
  }
  const { signal, close } = deskControls();
  const gameName = names[game];
  let stage = "四桌装配与合成登录";
  try {
    console.log(`${gameName} · 请等 READY。用 Alt+Tab 按标题切换四窗，切窗时计时继续。`);
    console.log("终局后四席各点「再来一局」。关闭四窗、输入 STOP 或按 Ctrl+C 结束。");
    const { withMahjongDesk } = await import("../free-v2-00/players.mjs");
    await withMahjongDesk(
      game,
      async (ctx) => {
        stage = "四席邀请与准备";
        assert.equal(ctx.game, game);
        isolatedSite(ctx, 4);
        signal.throwIfAborted();
        const opening = await checkFreeV2({ ...ctx, signal });
        signal.throwIfAborted();
        assert(
          opening.game === game && opening.started && opening.inviteRemoved && opening.seats === 4,
        );
        stage = "开局交还，若已超时请重新启动";
        const first = await handOver(ctx, signal);
        signal.throwIfAborted();
        console.log(
          game === "m1"
            ? `READY 大众麻将 · 第 ${first} 窗为庄家，尚未弃牌，请本人操作。`
            : "READY 四川麻将 · 四席换三张均未选牌，请逐窗操作，共用同一倒计时。",
        );
        stage = "四窗及房间回收";
        await waitForPlayers(ctx.pages, signal);
      },
      signal,
    );
    console.log(`STOPPED ${gameName}本机试桌已关闭。`);
  } catch {
    console.error(`${gameName}本机试桌未正常完成（${stage}）。`);
    process.exitCode = 1;
  } finally {
    close();
  }
}

if (import.meta.main) await main();

// 紧接 checkFreeV2(ctx)，从未出手的首窗开始。不要与转屏用例共用已走动的局面。
// 宿主在调用前后用 checkpoint 比对房间日志，此处只检查页面和本人动作计数。
import { isolatedSite } from "./rooms.mjs";

const games = {
  x1: [2, ".xv2", ".xv-bottom"],
  d1: [3, ".dv-root", ".dv-seat.near"],
  m1: [4, '.m-table[data-stage="turn"]', ".m-seat.mj-pos-0"],
  m2: [4, '.m-sichuan[data-stage="exchange"]', ".m-seat.mj-pos-0"],
};
const timeout = 7000;
const visible = (target) => target.waitFor({ state: "visible", timeout });
const button = (root, name) => root.getByRole("button", { name, exact: true });

function check(ok) {
  if (!ok) throw Error("原席核验失败");
}

async function controls(page, game, index) {
  const [size, selector, near] = games[game];
  const board = page.locator(".club.playing " + selector);
  await visible(board);
  // 首次推送可能早于同步回执。等 pending 解除，只观察按钮，不触发离开。
  await visible(
    button(page.locator(".club.playing .club-bar"), "离开").and(page.locator("button:enabled")),
  );
  // 只匹配公开席号前缀，不取昵称、牌面或完整的可访问名称。
  await visible(
    board.locator(near + ' .v-seat-button[aria-label^="查看座位资料，' + (index + 1) + ' 号位，"]'),
  );
  await board.locator(".v-offline").first().waitFor({ state: "hidden", timeout });
  check((await board.locator(".v-seat-button").count()) === size);
  check(
    (await page.locator("main.catalog, main.waiting, dialog[open], .club [role=alert]").count()) ===
      0,
  );
  if (game === "x1") {
    const active = (await board.locator(".xv-bottom.current").count()) === 1;
    await visible(board.getByText(active ? "轮到你了，请选棋子" : "等待对方走棋", { exact: true }));
    check((await board.locator(".x-grid button").count()) === 90);
    check((await board.locator(".x-grid button:enabled").count()) > 0 === active);
    return active;
  }
  if (game === "d1") {
    const active = (await board.locator(".dv-seat.near .v-seat.current").count()) === 1;
    await visible(board.getByText(active ? "轮到你叫地主" : "等待其他玩家", { exact: true }));
    check((await board.locator(".d-hand button:disabled").count()) === 17);
    const moves = board.locator(".d-controls .moves");
    if (active) {
      for (const name of ["叫地主", "不叫"]) {
        const choice = button(moves, name);
        await visible(choice);
        check(await choice.isEnabled({ timeout }));
      }
    } else check((await moves.locator("button").count()) === 0);
    return active;
  }
  const exchange = game === "m2";
  const dealer =
    (await board
      .locator(near + " .v-role")
      .filter({ hasText: /^庄 ·/ })
      .count()) === 1;
  const canPick = exchange || dealer;
  const hint = exchange ? "换三张 · 同门 0 / 3" : dealer ? "请选择操作" : "等待其他玩家";
  await visible(board.locator(".m-bar").getByText(hint, { exact: true }));
  check((await board.locator(".m-hand button").count()) === (dealer ? 14 : 13));
  check((await board.locator(".m-hand button:enabled").count()) > 0 === canPick);
  if (canPick) check(await button(board, "确认").isDisabled({ timeout }));
  else check((await board.locator(".m-bar .moves button").count()) === 0);
  return dealer;
}

export async function checkRefresh(ctx) {
  let stage = "隔离输入";
  const cleanup = [];
  try {
    const { pages } = ctx;
    const game = ctx.game.toLowerCase();
    check(Object.hasOwn(games, game));
    const [size] = games[game];
    const site = isolatedSite(ctx, size);
    const guest = pages[1];
    check(typeof ctx.countActs === "function");
    const inspect = () => Promise.all(pages.map((p, i) => controls(p, game, i)));
    const counts = () => Promise.all(pages.map((p) => ctx.countActs(p)));

    stage = "刷新前原席与操作区";
    const before = await inspect();
    check(before.filter(Boolean).length === 1);
    const acts = await counts();
    check(acts.every((n) => Number.isSafeInteger(n) && n >= 0));

    // 只允许受邀席的一次首页文档请求。无外部跳转、弹出页或其他席整页导航。
    let documents = 0;
    let unexpected = false;
    for (const page of pages) {
      const request = (r) => {
        if (!r.isNavigationRequest()) return;
        if (page !== guest || r.url() !== site.origin + "/") unexpected = true;
        documents++;
      };
      const popup = () => {
        unexpected = true;
      };
      page.on("request", request);
      page.on("popup", popup);
      cleanup.push(() => {
        page.off("request", request);
        page.off("popup", popup);
      });
    }
    stage = "受邀席刷新及会话恢复";
    const response = await guest.reload({ waitUntil: "domcontentloaded", timeout });
    check(response?.ok() && !unexpected && documents === 1);

    stage = "原局回到本人视角";
    await visible(guest.locator(".club.playing " + games[game][1]));
    check(!unexpected && guest.url() === site.origin + "/");
    check((await button(guest, "进入大厅").count()) === 0);
    const after = await inspect();
    check(after.every((role, i) => role === before[i]));
    stage = "确认全员在桌及动作计数不变";
    check((await counts()).every((n, i) => n === acts[i]));
    check(!unexpected && documents === 1 && pages.every((p) => ctx.isIsolatedPage(p) === true));
    return { game, seats: size, refreshed: true, seatViewsChecked: true, actCountChecked: true };
  } catch {
    throw Error("免费私房验收未通过 · 刷新 · " + stage);
  } finally {
    for (const off of cleanup) off();
  }
}

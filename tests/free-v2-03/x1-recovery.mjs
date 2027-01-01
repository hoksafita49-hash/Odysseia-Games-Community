// 独立新局。只切换黑方的合成浏览器上下文；不接管、不刷新、不点同步。
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { checkFreeV2, inputFor, isolatedSite } from "./rooms.mjs";

const timeout = 12_000;
const board = (page) => page.locator(".club.playing .xv2");
const visible = (node) => node.waitFor({ state: "visible", timeout });
const square = (page, at) => board(page).locator(`.x-grid button[aria-label^="${at} "]`);
const moves = [
  ["b2", "e2"],
  ["h9", "g7"],
  ["e2", "b2"],
];

function check(ok) {
  if (!ok) throw Error("双页状态不符");
}

// 取公开棋盘的坐标、子色和棋种，按坐标归一两端相反的朝向。只在内存比较。
async function position(page, index, red, ply) {
  const root = board(page);
  const turn = red === (ply % 2 === 0);
  const last = moves[ply - 1];
  await visible(
    root
      .locator(".xv-message")
      .getByText(last ? `${ply} 手 ${last.join(" → ")}` : "0 手", { exact: true }),
  );
  await visible(
    page.locator(".club.playing .club-bar button:enabled").filter({ hasText: /^离开$/ }),
  );
  await visible(
    root.locator(`.xv-bottom .v-seat-button[aria-label^="查看座位资料，${index + 1} 号位，"]`),
  );
  await visible(root.locator(red ? ".xv-bottom.xv-red" : ".xv-bottom:not(.xv-red)"));
  await visible(root.locator(turn ? ".xv-bottom.current time" : ".xv-top.current time"));
  await visible(root.getByText(turn ? "轮到你了，请选棋子" : "等待对方走棋", { exact: true }));
  await root.locator(".v-offline").first().waitFor({ state: "hidden", timeout });
  check(
    (await page.locator("dialog[open], .club [role=alert], main.catalog, main.waiting").count()) ===
      0,
  );
  check((await root.locator('.x-grid [aria-pressed="true"], .x-grid .target').count()) === 0);
  check((await root.locator(".x-grid button:enabled").count()) > 0 === turn);
  const cells = await root
    .locator(".x-grid button")
    .evaluateAll((nodes) =>
      nodes
        .map(
          (node) =>
            node.getAttribute("aria-label") +
            ":" +
            (node.classList.contains("red") ? "r" : node.classList.contains("black") ? "b" : "-"),
        )
        .sort(),
    );
  check(cells.length === 90 && (await root.locator(".x-grid .xv-man").count()) === 32);
  return cells.join("|");
}

// 本段固定为第一手后，黑钟走秒，红钟不动。整秒向上取整，两次读数允许差一秒。
async function clocks(page) {
  const at = performance.now();
  const read = async (selector) => {
    const value = await board(page).locator(selector).innerText({ timeout });
    const parts = /^(\d+):([0-5]\d)$/.exec(value.trim());
    check(parts);
    return Number(parts[1]) * 60 + Number(parts[2]);
  };
  const [black, red] = await Promise.all([
    read(".xv-player.current:not(.xv-red) time"),
    read(".xv-player.xv-red:not(.current) time"),
  ]);
  check(black > 0 && red > 0);
  return { at, end: performance.now(), black, red };
}

function continuous(a, b) {
  const spent = a.black - b.black;
  check(a.red === b.red && spent >= 0);
  check(spent >= Math.floor((b.at - a.end) / 1000) && spent <= Math.ceil((b.end - a.at) / 1000));
}

export async function checkX1Recovery(ctx) {
  let stage = "隔离双端";
  let navigated = false;
  const navigation = () => {
    navigated = true;
  };
  const observed = [];
  try {
    check(process.env.NODE_ENV === "test" && ctx.game === "x1");
    isolatedSite(ctx, 2);
    const { pages } = ctx;
    const touch = inputFor(ctx);
    check(!touch(pages[0]) && touch(pages[1]));
    stage = "共用大厅建房与开局";
    await checkFreeV2({ ...ctx, shared: true });
    for (const page of pages) {
      check(page.context().pages().length === 1 && ctx.isIsolatedPage(page) === true);
      page.on("framenavigated", navigation);
      observed.push(page);
    }
    const redIndex = (await board(pages[0]).locator(".xv-bottom.xv-red").count()) ? 0 : 1;
    const red = pages[redIndex],
      black = pages[1 - redIndex];
    const exact = (ply) => {
      check(
        !navigated &&
          ctx.countActs(red) === Math.ceil(ply / 2) &&
          ctx.countActs(black) === Math.floor(ply / 2),
      );
    };
    async function both(ply) {
      const [a, b] = await Promise.all(pages.map((p, i) => position(p, i, i === redIndex, ply)));
      check(a === b);
      exact(ply);
      return a;
    }
    async function move(ply) {
      const page = ply % 2 ? black : red;
      const [from, to] = moves[ply];
      const hit = (node) => (touch(page) ? node.tap({ timeout }) : node.click({ timeout }));
      await hit(square(page, from));
      await visible(board(page).locator('.x-grid .origin[aria-pressed="true"]'));
      await visible(square(page, to).and(page.locator(".target")));
      exact(ply);
      await hit(square(page, to));
      return both(ply + 1);
    }

    stage = "红方开炮并等待双方同步";
    await both(0);
    const before = await move(0);
    const unchanged = ctx.checkpoint();
    const pair = async () => {
      const [a, b] = await Promise.all([clocks(red), clocks(black)]);
      check(a.red === b.red && Math.abs(a.black - b.black) <= 1);
      return [a, b];
    };
    const start = await pair();
    const away = board(red)
      .locator(".xv-top .v-offline .v-away")
      .filter({ hasText: /^离线$/ });
    const context = black.context();
    let during;
    let restored = false;
    try {
      stage = "黑方临时断网，红方须看到对席离线";
      await context.setOffline(true);
      await visible(away);
      stage = "离线保局与黑方主钟走秒";
      const first = await clocks(red);
      continuous(start[0], first);
      await delay(2400);
      check(await away.isVisible());
      during = await clocks(red);
      continuous(first, during);
      check(during.black < first.black);
      unchanged();
      exact(1);
    } finally {
      try {
        await context.setOffline(false);
        restored = true;
      } catch {
        stage = "隔离上下文恢复网络失败";
      }
    }
    check(restored);

    stage = "自动恢复原席及同一棋盘";
    await away.waitFor({ state: "hidden", timeout });
    check((await both(1)) === before);
    stage = "恢复后双方主钟连续";
    const after = await pair();
    continuous(during, after[0]);
    await delay(1300);
    const later = await pair();
    for (const i of [0, 1]) {
      continuous(start[i], after[i]);
      continuous(after[i], later[i]);
      continuous(start[i], later[i]);
      check(later[i].black < after[i].black);
    }
    unchanged();
    exact(1);
    stage = "恢复后黑方走马";
    await move(1);
    stage = "恢复后红方回炮";
    await move(2);
    ctx.checkpoint()();
    return { game: "x1", recovered: true, finalPly: 3, acts: 3 };
  } catch {
    throw Error("x1 · 短断恢复 · " + stage);
  } finally {
    for (const page of observed) page.off("framenavigated", navigation);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    check(process.env.NODE_ENV === "test" && process.argv.length === 2);
    const { withFourPlayers } = await import("../free-v2-00/players.mjs");
    const [result] = await withFourPlayers(["x1"], checkX1Recovery);
    check(result.recovered && result.finalPly === 3 && result.acts === 3);
    console.log("象棋双页短断自动恢复、原席棋盘、主钟及双方续走通过");
  } catch (error) {
    console.error(
      error?.message?.startsWith("x1 · 短断恢复 · ") ? error.message : "象棋隔离装配或回收失败",
    );
    process.exitCode = 1;
  }
}

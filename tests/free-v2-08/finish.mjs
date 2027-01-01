import { inputFor, isolatedSite } from "../free-v2-03/rooms.mjs";
import { checkmate } from "./checkmate.ts";

// 紧接 checkX1Rotation 的 b2e2、h9g7。先各退回原位，再走
// games/xiangqi/test/engine.test.ts 的“双马控宫”19 手。棋盘翻面不改变坐标。
const continuation = checkmate.slice(2);
const timeout = 6000;
const visible = (node) => node.waitFor({ state: "visible", timeout });
const table = (page) => page.locator(".club.playing .xv2");

async function hit(page, touch, node) {
  await visible(node);
  // 自动滚动前核验可见范围与中心命中。选点或落点被遮挡时停止，不补点。
  const exposed = await node.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return (
      r.left >= -1 &&
      r.top >= -1 &&
      r.right <= innerWidth + 1 &&
      r.bottom <= innerHeight + 1 &&
      el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
    );
  });
  if (!exposed || !(await node.isEnabled({ timeout }))) throw Error("交点无法操作");
  if (touch(page)) await node.tap({ timeout });
  else await node.click({ timeout });
}

async function position(page, active, ply, move) {
  const root = table(page);
  const message = root.locator(".xv-message");
  await visible(
    message.getByText(`${ply} 手 ${move.slice(0, 2)} → ${move.slice(2)}`, { exact: true }),
  );
  await visible(message.getByText(active ? "轮到你了，请选棋子" : "等待对方走棋", { exact: true }));
  await visible(root.locator(active ? ".xv-bottom.current" : ".xv-top.current"));
  await visible(root.locator(`.x-grid button.xv-end[aria-label^="${move.slice(2)} "] .xv-man`));
  if (await root.locator('.x-grid [aria-pressed="true"]').count()) throw Error("仍有旧选点");
}

export async function finish(ctx) {
  let stage = "隔离双端";
  try {
    isolatedSite(ctx, 2);
    if (ctx.game.toLowerCase() !== "x1") throw Error("玩法不符");
    const { pages } = ctx;
    const touch = inputFor(ctx);
    stage = "第 2 手后识别红黑方";
    await Promise.all(pages.map((p) => visible(table(p).locator(".xv-bottom"))));
    const colors = await Promise.all(
      pages.map((p) => table(p).locator(".xv-bottom.xv-red").isVisible()),
    );
    if (colors[0] === colors[1]) throw Error("双方执色不符");
    const red = pages[colors.indexOf(true)];
    const black = pages[colors.indexOf(false)];
    const sides = [red, black];
    let last = "h9g7";
    for (const [i, move] of continuation.entries()) {
      const ply = i + 3;
      const page = sides[i % 2];
      stage = `第 ${ply - 1} 手双端同步`;
      await Promise.all(sides.map((p) => position(p, p === page, ply - 1, last)));
      if (ctx.onPosition) await ctx.onPosition(ply - 1, last);
      const grid = table(page).locator(".x-grid");
      const from = move.slice(0, 2);
      const to = move.slice(2);
      stage = `第 ${ply} 手选子`;
      const origin = grid.locator(`button:enabled[aria-label^="${from} "]`);
      await hit(page, touch, origin);
      await visible(grid.locator(`button[aria-pressed="true"][aria-label^="${from} "]`));
      if ((await grid.locator('[aria-pressed="true"]').count()) !== 1) throw Error("选子不唯一");
      stage = `第 ${ply} 手合法落点`;
      await hit(page, touch, grid.locator(`button.target:enabled[aria-label^="${to} "]`));
      last = move;
    }
    stage = "双端对局结束和红胜黑负";
    await Promise.all(
      sides.map(async (page) => {
        const outcome = page.locator("main.waiting.outcome");
        await visible(outcome.getByRole("heading", { name: "对局结束", exact: true }));
        await visible(outcome.getByText(page === red ? "本局获胜" : "本局落败", { exact: true }));
        await table(page).waitFor({ state: "detached", timeout });
      }),
    );
    return { game: "x1", plies: continuation.length + 2, winner: "red" };
  } catch {
    // 不转发可能包含房间、身份或邀请信息的浏览器调用日志。
    throw Error(`x1 · 续局 · ${stage}`);
  }
}

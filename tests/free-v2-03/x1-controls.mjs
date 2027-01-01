// 仅供独立运行。真实双页、真实棋钟，开新局，不接续终局脚本。
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const timeout = 4500;
const visible = (node) => node.waitFor({ state: "visible", timeout });
const board = (p) => p.locator(".club.playing .xv2");
const cell = (p, square) => board(p).locator(`.x-grid button[aria-label^="${square} "]`);
const control = (p, name) => board(p).locator(".moves").getByRole("button", { name, exact: true });
const message = (p, text) =>
  visible(board(p).locator(".xv-message").getByText(text, { exact: true }));

function check(ok) {
  if (!ok) throw Error("页面与预期不符");
}

// 在任何可能自动滚屏的点击前，同时检查棋盘、双钟、状态与操作区。
async function layout(p) {
  const problem = await board(p).evaluate(
    (root) => {
      const grid = root.querySelectorAll(".x-grid button");
      const clocks = root.querySelectorAll(".xv-player time");
      const controls = root.querySelectorAll(".moves button, .moves span, .xv-message p");
      if (
        innerWidth <= innerHeight ||
        grid.length !== 90 ||
        clocks.length !== 2 ||
        controls.length < 3
      )
        return "横屏结构";
      for (const [area, nodes] of [
        ["棋盘", grid],
        ["棋钟", clocks],
        ["操作区", controls],
      ]) {
        for (const el of nodes) {
          const r = el.getBoundingClientRect();
          if (
            !r.width ||
            !r.height ||
            r.left < -1 ||
            r.top < -1 ||
            r.right > innerWidth + 1 ||
            r.bottom > innerHeight + 1
          )
            return area + "越界";
          if (!el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)))
            return area + "遮挡";
        }
      }
      return null;
    },
    undefined,
    { timeout },
  );
  if (problem) throw new LayoutError(problem);
}

class LayoutError extends Error {}

async function position(p, acting, ply) {
  const root = board(p);
  await message(p, ["0 手", "1 手 b2 → e2", "2 手 h9 → g7"][ply]);
  await message(p, acting ? "轮到你了，请选棋子" : "等待对方走棋");
  await visible(root.locator(acting ? ".xv-bottom.current time" : ".xv-top.current time"));
  await visible(control(p, "悔棋"));
  check(await control(p, "求和").isDisabled({ timeout }));
  check(
    (await root.locator('.x-grid [aria-pressed="true"], .x-grid .target, .moves span').count()) ===
      0,
  );
  check((await root.locator(".x-grid button:enabled").count()) > 0 === acting);
  for (const [from, to, moved] of [
    ["b2", "e2", ply >= 1],
    ["h9", "g7", ply === 2],
  ]) {
    await visible(cell(p, moved ? to : from).locator(".xv-man"));
    check(
      (await cell(p, moved ? from : to)
        .locator(".xv-man")
        .count()) === 0,
    );
  }
  await layout(p);
}

async function clocks(p) {
  const values = await board(p).locator(".xv-player time").allInnerTexts();
  check(values.length === 2);
  return values.map((text) => {
    const parts = /^(\d+):([0-5]\d)$/.exec(text.trim());
    check(parts);
    const n = Number(parts[1]) * 60 + Number(parts[2]);
    check(n > 0);
    return n;
  });
}

async function replySeconds(p) {
  const text = await board(p).locator(".moves span").innerText({ timeout });
  const match = /^对方申请悔棋\s*·\s*(10|[1-9])\s*秒$/.exec(text.trim());
  check(match);
  return Number(match[1]);
}

export async function checkX1Controls(ctx) {
  let stage = "隔离双端";
  try {
    check(process.env.NODE_ENV === "test" && ctx.game === "x1");
    const { checkFreeV2, isolatedSite, inputFor } = await import("./rooms.mjs");
    isolatedSite(ctx, 2);
    const { pages } = ctx;
    const touch = inputFor(ctx);
    check(!touch(pages[0]) && touch(pages[1]));
    stage = "共同大厅建房及受邀开局";
    await checkFreeV2({ ...ctx, shared: true });
    stage = "手机横屏";
    const initial = ctx.checkpoint();
    await ctx.rotate(pages[1]);
    const colors = await Promise.all(
      pages.map((p) => board(p).locator(".xv-bottom.xv-red").count()),
    );
    check(colors[0] + colors[1] === 1);
    const sides = [pages[colors.indexOf(1)], pages[colors.indexOf(0)]];
    const counts = [0, 0];
    function exactWrites() {
      check(sides.every((p, i) => ctx.countActs(p) === counts[i]));
    }
    const both = (actor, ply) => Promise.all(sides.map((p) => position(p, p === actor, ply)));
    async function hit(p, node) {
      await visible(node);
      await layout(p);
      check(touch(p) === (p === pages[1]) && (await node.isEnabled({ timeout })));
      if (touch(p)) await node.tap({ timeout });
      else await node.click({ timeout });
    }
    await both(sides[0], 0);
    const [blackStart] = await clocks(sides[0]);
    let redAfterMove;
    initial();
    exactWrites();

    for (const [i, from, to] of [
      [0, "b2", "e2"],
      [1, "h9", "g7"],
    ]) {
      const mover = sides[i],
        responder = sides[1 - i];
      const origin = cell(mover, from),
        target = cell(mover, to);
      const label = i === 0 ? "红" : "黑";
      const unchanged = ctx.checkpoint();
      for (let attempt = 0; attempt < 2; attempt++) {
        stage = label + (attempt ? "方重选" : "方选子");
        await hit(mover, origin);
        await message(mover, "请选择落点");
        check((await origin.getAttribute("aria-pressed", { timeout })) === "true");
        check((await board(mover).locator(".x-grid .origin").count()) === 1);
        check(await target.evaluate((el) => el.classList.contains("target")));
        unchanged();
        exactWrites();
        if (!attempt) {
          stage = label + "方点回原子取消";
          await hit(mover, origin);
          await both(mover, i);
          unchanged();
          exactWrites();
        }
      }
      stage = label + "方合法落子";
      await hit(mover, target);
      counts[i]++;
      await both(responder, i + 1);
      exactWrites();

      stage = label + "方悔棋二次确认";
      const localOnly = ctx.checkpoint();
      await hit(mover, control(mover, "悔棋"));
      await message(mover, "确认悔棋？");
      await visible(control(mover, "取消"));
      localOnly();
      exactWrites();
      await hit(mover, control(mover, "确认悔棋"));
      counts[i]++;
      stage = label + "方申请送达及独立倒计时";
      await visible(control(responder, "拒绝"));
      await visible(control(responder, "同意"));
      await visible(control(mover, "悔棋"));
      check(await control(mover, "悔棋").isDisabled({ timeout }));
      check((await board(mover).locator(".moves span").count()) === 0);
      await Promise.all(sides.map(layout));
      exactWrites();

      // 答复方仍在行棋，自己的主钟和答复倒计时都应走秒，另一方主钟应保持。
      const noChange = ctx.checkpoint();
      const [idle, running] = await clocks(responder);
      const reply = await replySeconds(responder);
      const start = performance.now();
      await delay(1250);
      const [still, later] = await clocks(responder);
      const remaining = await replySeconds(responder);
      const limit = Math.ceil((performance.now() - start) / 1000) + 1;
      check(still === idle && running > later && running - later <= limit);
      check(reply > remaining && reply - remaining <= limit);
      noChange();
      exactWrites();

      // 红申请被拒，第一手保留；黑申请获准，第二手撤销，轮到黑方重新走。
      stage = i === 0 ? "黑方拒绝及棋钟延续" : "红方同意及棋盘回退";
      const repliedAt = performance.now();
      await hit(responder, control(responder, i === 0 ? "拒绝" : "同意"));
      counts[1 - i]++;
      await both(sides[1], 1);
      exactWrites();
      check(await control(mover, "悔棋").isDisabled({ timeout }));
      if (i === 0) {
        const [paused, active] = await clocks(responder);
        check(paused === idle && active <= later);
        redAfterMove = paused;
      } else {
        // 同意悔棋后恢复黑方落子前的两份钟值，黑方从恢复时刻重新走秒。
        const [redStopped, blackRunning] = await clocks(mover);
        const spent = Math.ceil((performance.now() - repliedAt) / 1000);
        check(
          redStopped === redAfterMove &&
            blackRunning <= blackStart &&
            blackRunning >= blackStart - spent,
        );
        await delay(1250);
        const [redStill, blackLater] = await clocks(mover);
        check(redStill === redStopped && blackLater < blackRunning);
        exactWrites();
      }
    }
    ctx.checkpoint()();
    return {
      game: "x1",
      moves: 2,
      rejected: 1,
      accepted: 1,
      finalPly: 1,
      acts: counts[0] + counts[1],
    };
  } catch (error) {
    const detail = error instanceof LayoutError ? " · " + error.message : "";
    throw Error("x1 · 专项 · " + stage + detail);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let stage = "测试入口";
  try {
    check(process.env.NODE_ENV === "test" && process.argv.length === 2);
    const { withFourPlayers } = await import("../free-v2-00/players.mjs");
    stage = "双端装配及回收";
    const [result] = await withFourPlayers(["x1"], checkX1Controls);
    check(result.acts === 6 && result.finalPly === 1);
    console.log("x1 双端横屏选子、取消、两步落子、双方悔棋申请与答复、棋钟及回收通过");
  } catch (error) {
    console.error(
      error?.message?.startsWith("x1 · 专项 · ") ? error.message : "x1 · " + stage + "失败",
    );
    process.exitCode = 1;
  }
}

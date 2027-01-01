import assert from "node:assert/strict";
import { inputFor, isolatedSite } from "../free-v2-03/rooms.mjs";

const tables = {
  x1: [2, ".xv2 .x-grid"],
  d1: [3, ".dv-root .d-hand"],
  m1: [4, '.m-table[data-stage="turn"] .m-hand'],
  m2: [4, '.m-sichuan[data-stage="exchange"] .m-hand'],
};

// 只在各桌正常终局后调用。先确认每人可再开，按席位顺序逐次操作，最后核对服务端记录。
export async function rematch(ctx) {
  const [size, table] = tables[ctx.game];
  isolatedSite(ctx, size);
  const touch = inputFor(ctx);
  const outcome = (page) => page.locator("main.waiting.outcome");
  const button = (page, name) => outcome(page).getByRole("button", { name, exact: true });
  const visible = (node) => node.waitFor({ state: "visible", timeout: 6000 });
  for (const page of ctx.pages) {
    await visible(outcome(page).getByRole("heading", { name: "对局结束", exact: true }));
    await visible(button(page, "再来一局"));
    assert((await outcome(page).locator("h1 + p").innerText()).trim());
  }
  const verify = ctx.beginRematch();
  for (const [i, page] of ctx.pages.entries()) {
    const again = button(page, "再来一局");
    if (touch(page)) await again.tap({ timeout: 5000 });
    else await again.press("Enter", { timeout: 5000 });
    if (i + 1 < size) {
      await visible(button(page, "等待其他玩家"));
      assert(await button(page, "等待其他玩家").isDisabled());
    }
  }
  for (const page of ctx.pages) {
    await visible(page.locator(`.club.playing ${table}`));
    assert.equal(await page.locator("main.waiting, .club [role=alert]").count(), 0);
  }
  verify();
}

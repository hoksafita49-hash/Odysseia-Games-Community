import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

const timeout = 4000;
async function exposed(control) {
  await control.waitFor({ state: "visible", timeout });
  assert(
    await control.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return (
        r.top >= -1 &&
        r.left >= -1 &&
        r.bottom <= innerHeight + 1 &&
        r.right <= innerWidth + 1 &&
        r.width > 0 &&
        r.height > 0 &&
        el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
        // 计时器在不拦截触控的 HUD 内。按钮仍须实际命中本人控件。
        (el.tagName === "TIME" ||
          el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)))
      );
    }),
    "控件须可见且未被遮挡",
  );
}

// 仅接入已开局的合成私房。随机首席按实际终端记录，不能将旁席旋转计为触控出牌。
export async function checkPartyOpening({
  game,
  pages,
  isIsolatedPage,
  isTouchPage,
  countActs,
  rotate,
}) {
  const fuse = game === "fuse";
  assert(
    (fuse && pages.length >= 2 && pages.length <= 5) || (game === "fog" && pages.length === 4),
  );
  assert(pages.every((page) => isIsolatedPage(page) === true));
  const roots = pages.map((page) =>
    page.locator(fuse ? ".party-table .fw-table" : ".party-table .fh"),
  );
  const hand = fuse ? ".fw-hand button" : ".fh-hand button";
  const clock = fuse ? ".fw-hints time" : ".fh-clock time";
  const before = await Promise.all(pages.map((page) => countActs(page)));
  const armed = [];
  for (const [i, root] of roots.entries()) {
    await root.locator(hand).first().waitFor({ state: "visible", timeout });
    assert.equal(await root.locator(hand).count(), fuse ? 8 : 5);
    if (fuse && isTouchPage(pages[i])) {
      const rack = root.locator(".fw-hand");
      assert(
        await rack.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
        "竖屏起手应看见全部八张牌",
      );
      await exposed(root.locator(hand).last());
    }
    if (await root.locator(fuse ? ".fw-actions" : ".fh-moves .fh-gold").count()) armed.push(i);
  }
  assert.equal(armed.length, 1);
  const i = armed[0],
    page = pages[i],
    root = roots[i];
  const touch = isTouchPage(page);
  async function press(node) {
    await exposed(node);
    assert(await node.isEnabled());
    if (touch) await node.tap({ timeout });
    else await node.press("Enter", { timeout });
  }
  const card = root.locator(fuse ? `${hand}:not(.fw-defuse)` : hand).first();
  const play = root.getByRole("button", { name: "出牌", exact: true });
  await press(card);
  const chosen = await card.elementHandle({ timeout });
  async function selected() {
    assert(
      await chosen.evaluate((el) => el.isConnected && el.getAttribute("aria-pressed") === "true"),
    );
    await exposed(card);
    assert(await play.isEnabled());
    assert.equal(await countActs(page), before[i]);
  }
  let rotated = 0;
  try {
    await selected();
    for (const [index, p] of pages.entries()) {
      if (!isTouchPage(p)) continue;
      const timer = roots[index].locator(clock);
      let prior = Number.parseInt(await timer.innerText({ timeout }), 10);
      const start = p.viewportSize();
      for (let n = 0; n < 2; n++) {
        await rotate(p);
        await exposed(timer);
        assert.equal(await roots[index].locator(hand).count(), fuse ? 8 : 5);
        const now = Number.parseInt(await timer.innerText({ timeout }), 10);
        assert(now > 0 && now <= prior, "同一行动窗转屏不得重置时钟");
        prior = now;
        await selected();
      }
      assert.deepEqual(p.viewportSize(), start);
      rotated++;
    }
    assert(rotated > 0, "至少需要一个手机席");
    await press(play);
    const until = Date.now() + timeout;
    while ((await countActs(page)) === before[i] && Date.now() < until) await delay(40);
    await root.locator(`${hand}[aria-pressed="true"]`).waitFor({ state: "hidden", timeout });
    for (const [index, p] of pages.entries()) {
      assert.equal(await countActs(p), before[index] + Number(index === i));
    }
    return { game, rotated, input: touch ? "触控" : "键盘", accepted: 1 };
  } finally {
    await chosen.dispose();
  }
}

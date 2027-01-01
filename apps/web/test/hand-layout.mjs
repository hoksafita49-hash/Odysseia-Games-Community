import assert from "node:assert/strict";

// 定缺时手牌按钮全部禁用，仍须逐张可见。日志只记尺寸和序号。
export async function checkHandLayout(page, expected) {
  const hand = page.locator(".m-hand");
  await hand.waitFor();
  const tiles = await hand.evaluate(async (root) => {
    await Promise.allSettled(
      root
        .getAnimations({ subtree: true })
        .filter((a) => Number.isFinite(a.effect?.getComputedTiming().endTime))
        .map((a) => a.finished),
    );
    const panel = root.closest(".m-v2").getBoundingClientRect();
    return [...root.querySelectorAll("button")].map((button) => {
      const face = button.querySelector(".tile.mj-ivory");
      const ink = face.querySelector("svg");
      const rect = button.getBoundingClientRect();
      const box = face.getBoundingClientRect();
      const mark = ink.getBoundingClientRect();
      const visible = [button, face, ink].every((el) =>
        el.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
      );
      const hit = document.elementFromPoint(mark.x + mark.width / 2, mark.y + mark.height / 2);
      return {
        w: rect.width,
        h: rect.height,
        width: mark.width,
        height: mark.height,
        left: box.left,
        right: box.right,
        top: box.top,
        bottom: box.bottom,
        visible,
        uncovered: button.contains(hit),
        bounded:
          box.left >= Math.max(0, panel.left) - 1 &&
          box.right <= Math.min(innerWidth, panel.right) + 1 &&
          box.top >= Math.max(0, panel.top) - 1 &&
          box.bottom <= Math.min(innerHeight, panel.bottom) + 1,
      };
    });
  });
  assert.equal(tiles.length, expected);
  console.log(
    "手牌几何",
    page.viewportSize(),
    expected,
    "张，最小牌面图形宽高",
    Math.min(...tiles.map((t) => t.width)),
    Math.min(...tiles.map((t) => t.height)),
  );
  for (const [i, t] of tiles.entries()) {
    const label = "手牌 " + (i + 1);
    assert(
      t.w >= 30 && t.h >= 43.9 && t.width >= t.w * 0.85 && t.height >= t.h * 0.85,
      label + " 尺寸异常 " + JSON.stringify(t),
    );
    assert(
      t.visible && t.bounded && t.uncovered,
      label + " 不可见、越界或中心被遮挡 " + JSON.stringify(t),
    );
    for (const [j, other] of tiles.slice(0, i).entries()) {
      const dx = Math.min(t.right, other.right) - Math.max(t.left, other.left);
      const dy = Math.min(t.bottom, other.bottom) - Math.max(t.top, other.top);
      assert(dx <= 0.5 || dy <= 0.5, label + " 与第 " + (j + 1) + " 张相交");
    }
  }
}

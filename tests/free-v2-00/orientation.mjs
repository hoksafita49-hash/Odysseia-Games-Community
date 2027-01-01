import assert from "node:assert/strict";

export function clientSize(game, index) {
  const size = [
    [1440, 900],
    [390, 844],
    [1280, 800],
    [360, 780],
    [1366, 768],
  ][index];
  const mobile = index % 2 === 1;
  const [width, height] = mobile && game !== "x1" && game !== "fuse" ? [size[1], size[0]] : size;
  return { width, height, mobile };
}

// 只在宿主比对本次内存日志。向验收脚本提供计数，不暴露席位映射、快照或邀请。
export function orientationChecks(pages, table) {
  const isolated = new Set(pages);
  const isIsolatedPage = (page) => isolated.has(page) && !page.isClosed();
  function isTouchPage(page) {
    assert(isIsolatedPage(page), "页面不属于本批隔离客户端");
    // 使用创建浏览器上下文的配置，触屏电脑也可能报告多个触点。
    return clientSize(table.plan.game, pages.indexOf(page)).mobile;
  }
  function seat(page) {
    assert(isIsolatedPage(page), "页面不属于本批隔离客户端");
    const index = pages.indexOf(page);
    const owner = table.accounts.get(table.plan.identities[index].id)?.accountId;
    assert(owner, "本次合成身份未入场");
    return owner;
  }
  function countActs(page) {
    const id = seat(page);
    return table.changes.filter(
      (x) => x.event.kind === "act" && x.receipts.some((r) => r.owner === id),
    ).length;
  }
  function current(page) {
    const id = seat(page);
    const last = table.changes.at(-1);
    const pos = last?.members.find((m) => m.id === id)?.seat;
    assert(last?.event.gameId && Number.isInteger(pos), "没有对应的在局席位");
    return [last.record.id, last.event.gameId, pos, countActs(page)];
  }
  async function rotate(page) {
    const before = current(page);
    const { width, height } = page.viewportSize();
    await page.setViewportSize({ width: height, height: width });
    await page.waitForFunction((wide) => innerWidth > innerHeight === wide, height > width);
    const after = current(page);
    assert(
      before.every((v, i) => after[i] === v),
      "旋转期间发生换房、换局、换席或意外操作",
    );
  }
  return { isIsolatedPage, isTouchPage, countActs, rotate };
}

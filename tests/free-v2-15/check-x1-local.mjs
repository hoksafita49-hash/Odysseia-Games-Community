// 仅测准备中停止与交还后的生存期，不加载 Playwright、引擎或监听器。
import assert from "node:assert/strict";
import { EventEmitter, getEventListeners } from "node:events";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { waitForPlayers } from "../free-v2-00/desk.mjs";
import { checkX1 } from "../free-v2-03/rooms.mjs";

function windowStub() {
  const page = new EventEmitter();
  let closed = false;
  page.isClosed = () => closed;
  page.close = () => {
    closed = true;
    page.emit("close");
  };
  return page;
}

for (const stop of ["双窗关闭", "停止信号", "提前停止"]) {
  test(`双席初盘交还 · ${stop}`, async () => {
    const controller = new AbortController();
    const pages = [windowStub(), windowStub()];
    if (stop === "提前停止") controller.abort();
    let returned = false;
    const done = waitForPlayers(pages, controller.signal).then(() => {
      returned = true;
    });
    if (stop !== "提前停止") {
      await tick();
      assert.equal(returned, false);
      pages[0].close();
      await tick();
      assert.equal(returned, false);
      if (stop === "双窗关闭") pages[1].close();
      else controller.abort();
    }
    await done;
    assert.equal(getEventListeners(controller.signal, "abort").length, 0);
    for (const page of pages) assert.equal(page.listenerCount("close"), 0);
  });
}

test("等待大厅按钮时停止，两席均不得再触发进入或建房", async () => {
  const controller = new AbortController();
  const site = "http://127.0.0.1:5173";
  let pressed = 0;
  function stubPage() {
    const button = {
      or: () => button,
      first: () => button,
      and: () => button,
      waitFor: async () => {},
      isVisible: async () => {
        controller.abort();
        return true;
      },
      press: async () => {
        pressed++;
      },
    };
    return {
      context: () => button,
      url: () => site,
      getByRole: () => button,
      locator: () => button,
    };
  }
  const pages = [stubPage(), stubPage()];
  await assert.rejects(
    checkX1({
      pages,
      site,
      signal: controller.signal,
      isIsolatedPage: (page) => pages.includes(page),
      isTouchPage: () => false,
    }),
    (e) => e === controller.signal.reason,
  );
  assert.equal(pressed, 0);
});

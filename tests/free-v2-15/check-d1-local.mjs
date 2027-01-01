// 只提供窗口、公开标志和计数。没有牌面、动作、浏览器或监听。
import assert from "node:assert/strict";
import { EventEmitter, getEventListeners } from "node:events";
import test from "node:test";
import { waitForPlayers } from "../free-v2-00/desk.mjs";
import { firstCaller } from "./d1-local.mjs";

function sample(turn = 0) {
  const site = "http://127.0.0.1:5173";
  const start = Date.now();
  const controller = new AbortController();
  const focused = [];
  const pages = [0, 1, 2].map((i) => {
    const count = () => Number(i === turn);
    const table = {
      locator: (key) => {
        assert.match(key, /^\.(dv-seat\.near \.v-seat\.current|d-controls \.moves button:enabled)/);
        return { count, filter: () => ({ count }) };
      },
      getByRole: (role, { name }) => {
        assert.equal(role, "button");
        assert(["叫地主", "不叫"].includes(name));
        return { and: () => ({ count }) };
      },
    };
    return Object.assign(new EventEmitter(), {
      url: () => site,
      title: async () => `第 ${i + 1} 窗 · 斗地主`,
      context: () => table,
      locator: (key) => {
        assert.equal(key, ".d-table.dv-root");
        return table;
      },
      bringToFront: async () => focused.push(i),
      isClosed: () => false,
    });
  });
  return {
    game: "d1",
    site,
    pages,
    controller,
    focused,
    checkpoint: () => () => {},
    isIsolatedPage: (p) => pages.includes(p),
    countActs: () => 0,
    firstCallAt: () => start,
  };
}

for (const seat of [0, 1, 2]) {
  test(`首叫在第 ${seat + 1} 窗，只置前一次`, async () => {
    const ctx = sample(seat);
    assert.equal(await firstCaller(ctx, ctx.controller.signal), seat + 1);
    assert.deepEqual(ctx.focused, [seat]);
  });
}

test("邀请跳转后窗口标题丢失或重复不交还", async () => {
  for (const title of ["Odysseia", "第 1 窗 · 斗地主"]) {
    const ctx = sample();
    ctx.pages[1].title = async () => title;
    await assert.rejects(firstCaller(ctx, ctx.controller.signal), assert.AssertionError);
  }
});

test("同上下文、无首叫、已操作、置前时推进或停止均不交还", async () => {
  for (const alter of [
    (c) => {
      c.pages[1].context = c.pages[0].context;
    },
    (c) => {
      c.pages[0].locator = c.pages[1].locator;
    },
    (c) => {
      c.pages[1].locator = c.pages[0].locator;
    },
    (c) => {
      c.countActs = () => 1;
    },
    (c) => {
      c.checkpoint = () => () => assert.fail("在途超时");
    },
    (c) => {
      c.pages[0].bringToFront = () => c.controller.abort();
    },
  ]) {
    const ctx = sample();
    alter(ctx);
    await assert.rejects(firstCaller(ctx, ctx.controller.signal));
  }
});

test("服务端首叫正点即截止，切窗不续时", async (t) => {
  const ctx = sample();
  const clock = t.mock.method(Date, "now", () => ctx.firstCallAt() + 7999);
  assert.equal(await firstCaller(ctx, ctx.controller.signal), 1);
  clock.mock.mockImplementation(() => ctx.firstCallAt() + 8000);
  await assert.rejects(firstCaller(ctx, ctx.controller.signal));
});

test("关一窗或两窗仍保留试桌，关第三窗清回调", async () => {
  const { pages, controller } = sample();
  let stopped = false;
  const done = waitForPlayers(pages, controller.signal).then(() => {
    stopped = true;
  });
  for (const p of pages) {
    assert(!stopped);
    p.isClosed = () => true;
    p.emit("close");
    await new Promise((resolve) => setImmediate(resolve));
  }
  await done;
  assert(stopped);
  for (const p of pages) assert.equal(p.listenerCount("close"), 0);
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
});

// 只提供公开阶段、标题和按钮计数，没有牌面、动作、浏览器或监听。
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { waitForPlayers } from "../free-v2-00/desk.mjs";
import { handOver } from "./mahjong-local.mjs";

function sample(game, dealer = 2) {
  const site = "http://127.0.0.1:5173";
  const exchange = game === "m2";
  const start = Date.now();
  const controller = new AbortController();
  const focused = [];
  const pages = [0, 1, 2, 3].map((i) => {
    const active = exchange || dealer === i;
    const hand = dealer === i ? 14 : 13;
    const status = exchange ? "换三张 · 同门 0 / 3" : active ? "请选择操作" : "等待其他玩家";
    let label;
    const page = Object.assign(new EventEmitter(), {
      selected: false,
      url: () => site,
      context: () => page,
      isClosed: () => false,
      evaluate: async (_, value) => {
        label = value;
      },
      title: async () => label,
      bringToFront: async () => focused.push(i),
      locator: (root) => {
        assert(root.includes(exchange ? '"exchange"' : '"turn"'));
        return {
          locator(selector) {
            const visible = {
              ".mj-dial time": "10 秒",
              ".m-bar [role=status]": status,
              ".m-seat.mj-pos-0 .v-role": dealer === i ? "庄 · 东" : "南",
            };
            if (Object.hasOwn(visible, selector))
              return {
                filter: ({ hasText }) => ({ count: () => Number(hasText.test(visible[selector])) }),
              };
            if (selector.includes("aria-pressed")) return { count: () => Number(page.selected) };
            const counts = {
              ".m-hand > button": hand,
              ".m-hand > button:enabled": active ? hand : 0,
              ".m-seat.mj-pos-0.current": Number(!exchange && active),
            };
            assert(Object.hasOwn(counts, selector));
            return { count: () => counts[selector] };
          },
        };
      },
    });
    return page;
  });
  return {
    game,
    site,
    pages,
    focused,
    controller,
    signal: controller.signal,
    isIsolatedPage: (page) => pages.includes(page),
    countActs: () => 0,
    checkpoint: () => () => {},
    openingAt: () => start,
  };
}

for (const game of ["m1", "m2"]) {
  test(`${game} 随机庄家四个位置，按窗号交还未操作首帧`, async () => {
    for (const dealer of [0, 1, 2, 3]) {
      const ctx = sample(game, dealer);
      const seat = game === "m1" ? dealer : 0;
      assert.equal(await handOver(ctx, ctx.signal), seat + 1);
      assert.deepEqual(ctx.focused, [seat]);
      for (const [i, page] of ctx.pages.entries())
        assert.equal(
          await page.title(),
          `第 ${i + 1} 窗 · ${game === "m1" ? "大众麻将" : "四川麻将"}`,
        );
    }
  });

  test(`${game} 同身份上下文、认窗丢失、预选、已提交、超时推进或提前停止均拒绝`, async () => {
    for (const alter of [
      (c) => {
        c.pages[3].context = c.pages[0].context;
      },
      (c) => {
        c.pages[1].title = async () => "大厅";
      },
      (c) => {
        c.pages[game === "m1" ? 2 : 3].selected = true;
      },
      (c) => {
        c.countActs = (p) => Number(p === c.pages[2]);
      },
      (c) => {
        c.checkpoint = () => () => assert.fail("已推进");
      },
      (c) => {
        c.pages[0].evaluate = async () => c.controller.abort();
      },
    ]) {
      const ctx = sample(game);
      alter(ctx);
      await assert.rejects(handOver(ctx, ctx.signal));
      if (ctx.signal.aborted) assert.deepEqual(ctx.focused, []);
    }
  });

  test(`${game} 置前不续时，截止前一毫秒可交还，正点拒绝`, async (t) => {
    const ctx = sample(game);
    const end = ctx.openingAt() + (game === "m1" ? 15000 : 20000);
    const clock = t.mock.method(Date, "now", () => end - 1);
    await handOver(ctx, ctx.signal);
    clock.mock.mockImplementation(() => end);
    await assert.rejects(handOver(ctx, ctx.signal));
  });
}

test("四窗全部关闭后才回收", async () => {
  const { pages, signal } = sample("m2");
  let ended = false;
  const done = waitForPlayers(pages, signal).then(() => {
    ended = true;
  });
  for (const p of pages) {
    assert(!ended);
    p.isClosed = () => true;
    p.emit("close");
    await new Promise((resolve) => setImmediate(resolve));
  }
  await done;
  for (const p of pages) assert.equal(p.listenerCount("close"), 0);
});

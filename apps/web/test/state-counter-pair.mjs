import { strict as assert } from "node:assert";

export async function checkPair({ game, left, right }) {
  const root = {
    d1: ".d-table.dv-root",
    m1: '.m-table[aria-label="大众麻将"]',
    m2: ".m-table.m-sichuan",
  }[game];
  assert.ok(root && left.page !== right.page);
  assert.ok(left.page.context() === right.page.context());
  assert.equal(new URL(left.page.url()).origin, new URL(right.page.url()).origin);

  // 只对照界面上的计数，不读取另一席的牌或偏好。麻将的折叠分页另有交互专项。
  async function counts(panel, first) {
    if (game === "d1") {
      const labels = panel.locator(".dv-points output");
      await labels.first().waitFor();
      const values = (await labels.allTextContents()).map(Number);
      assert.equal(values.length, 15);
      assert.equal(
        values.reduce((sum, n) => sum + n, 0),
        first ? 34 : 37,
      );
      return;
    }
    const cells = panel.locator(".mj-count-row > div");
    const expected = game === "m1" ? ["2万 已见 3 张"] : ["1万 已见 3 张", "4筒 已见 1 张"];
    await cells.locator("b").first().waitFor();
    assert.equal(await cells.count(), game === "m1" ? 34 : 27);
    const rows = await cells.evaluateAll((items) =>
      items.map((cell) => [cell.getAttribute("aria-label"), cell.querySelector("b")?.textContent]),
    );
    assert.deepEqual(
      rows.filter(([, n]) => n !== "0").map(([name]) => name),
      expected,
    );
    for (const [name, n] of rows) assert.ok(name?.endsWith(` 已见 ${n} 张`));
  }

  function controls({ page, mobile, writes }, first) {
    const tools = page.locator(root).locator(".v-tools");
    const settings = tools.getByRole("button", { name: "对局设置", exact: true });
    const counter = tools.getByRole("switch", { name: "记牌器", exact: true });
    const shortcut = tools.locator(".v-shortcut");
    const panel = tools.locator(".v-counter");

    async function operate(target) {
      await target.waitFor();
      assert.ok(await target.isEnabled());
      if (mobile) return target.tap();
      for (let i = 0; i < 64; i++) {
        if (await target.evaluate((el) => el === document.activeElement)) {
          return page.keyboard.press("Enter");
        }
        await page.keyboard.press("Tab");
      }
      assert.fail("键盘无法到达记牌器控件");
    }

    async function toggle(peer, wasEnabled) {
      await operate(settings);
      assert.equal(await counter.getAttribute("aria-checked"), String(wasEnabled));
      // 仅等待对页收到浏览器通知，不读取偏好键值。
      const signal = await peer.page.evaluateHandle(() => {
        const flag = { seen: false };
        window.addEventListener(
          "storage",
          (event) => {
            flag.seen = event.isTrusted && event.storageArea === window.localStorage;
          },
          { once: true },
        );
        return flag;
      });
      try {
        await operate(counter);
        await peer.page.waitForFunction((flag) => flag.seen, signal, { polling: 30 });
      } finally {
        await signal.dispose();
      }
    }

    async function check(state) {
      await settings.waitFor();
      assert.equal(await settings.getAttribute("aria-expanded"), "false");
      assert.equal(await shortcut.count(), Number(state !== "off"));
      assert.equal(await panel.count(), Number(state === "open"));
      if (state !== "off") {
        const open = state === "open";
        assert.ok((await shortcut.isVisible()) && (await shortcut.isEnabled()));
        assert.equal(await shortcut.getAttribute("aria-expanded"), String(open));
        assert.equal(await shortcut.getAttribute("aria-label"), open ? "收起记牌器" : "展开记牌器");
        if (open) await counts(panel, first);
      }
      assert.equal((await writes()).length, 0, "操作记牌器不应提交游戏命令");
    }

    return { check, toggle, flip: () => operate(shortcut) };
  }

  const a = controls(left, true);
  const b = controls(right, false);
  async function both(first, second) {
    await a.check(first);
    await b.check(second);
  }

  await both("off", "off");
  await a.toggle(right, false);
  await both("open", "off");
  await left.shot("pair-left-open");
  await right.shot("pair-right-off");
  await b.toggle(left, false);
  await both("open", "open");
  await a.flip();
  await both("folded", "open");
  await a.flip();
  await both("open", "open");
  await b.flip();
  await both("open", "folded");
  await b.flip();
  await both("open", "open");
  await a.toggle(right, true);
  await both("off", "open");
  await left.shot("pair-left-off");
  await right.shot("pair-right-open");
  await b.toggle(left, true);
  await both("off", "off");
}

import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "@playwright/test";
export async function check(url) {
  const dir = await mkdtemp(join(tmpdir(), "odys-views-"));
  const b = await chromium.launch({ channel: process.env.WEB_BROWSER ?? "chrome" });
  console.log(dir, b.version());
  try {
    for (const [width, height] of [
      [320, 568],
      [390, 844],
      [844, 390],
      [1440, 900],
      [1920, 1080],
    ]) {
      const mobile = width < 1000;
      const p = await b.newPage({
        viewport: { width, height },
        isMobile: mobile,
        hasTouch: mobile,
        reducedMotion: "reduce",
      });
      const errors = [];
      p.on("pageerror", (e) => errors.push(e.message));
      await p.route("**/*", (r) => (r.request().url().startsWith(url) ? r.continue() : r.abort()));
      p.setDefaultTimeout(4000);
      await p.goto(url);
      const by = (name) => p.getByRole("button", { name, exact: true });
      const click = (el) => (mobile ? el.tap() : el.press("Enter"));
      const scene = async (name) => {
        await p.getByLabel("场景").selectOption({ label: name });
        await p.locator(".v-tools").waitFor();
      };
      const shot = async (name) => {
        await p.screenshot({ path: join(dir, name + "-" + width + ".jpg"), quality: 93 });
        const size = await p.evaluate(() => [
          document.documentElement.scrollWidth,
          document.documentElement.scrollHeight,
        ]);
        assert(
          size[0] <= width && size[1] <= height + 1,
          name + " " + width + "×" + height + " 实际 " + size.join("×"),
        );
      };
      const hand = p.locator(".d-hand button");
      await hand.first().waitFor();
      assert.equal(await hand.count(), 20);
      const points = await hand.evaluateAll((cards) =>
        cards.map((c) => {
          const r = c.getBoundingClientRect();
          return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
        }),
      );
      const [a, z, t] = [points[0], points[6], points[3]];
      const cdp = await p.context().newCDPSession(p);
      const touch = (type, pt) =>
        cdp.send("Input.dispatchTouchEvent", { type, touchPoints: pt ? [pt] : [] });
      if (mobile) {
        await touch("touchStart", a);
        await touch("touchMove", z);
        await touch("touchMove", t);
        await touch("touchEnd");
      } else {
        await p.mouse.move(a.x, a.y);
        await p.mouse.down();
        await p.mouse.move(z.x, z.y);
        await p.mouse.move(t.x, t.y);
        await p.mouse.up();
      }
      assert.equal(await p.locator(".d-hand [aria-pressed=true]").count(), 4);
      await shot("d");
      await click(by("重选"));
      assert.equal(await p.locator(".d-hand [aria-pressed=true]").count(), 0);
      await click(hand.last());
      assert.equal(await p.locator(".d-hand [aria-pressed=true]").count(), 1);
      await click(by("出牌"));
      await p.getByText("已选 1 张").waitFor();
      for (const [s, op] of [
        ["叫地主", "不叫"],
        ["抢地主", "不抢"],
        ["暗加倍", "不加倍"],
        ["跟牌", "不出"],
      ]) {
        await scene(s);
        await click(by(op));
        await by("重置").waitFor();
        assert.equal(await p.locator(".moves button:enabled").count(), 0);
      }
      await scene("已锁定");
      await p.getByText("已锁定，等待统一揭晓").waitFor();
      await scene("已截止");
      assert.equal(await p.locator(".d-hand button:enabled").count(), 0);
      await scene("观战");
      assert.equal(await hand.count(), 0);
      await scene("红方行棋");
      await click(by("b2 炮"));
      await shot("x");
      await click(by("e2 空位"));
      await p.getByText("b2 → e2").waitFor();
      await click(by("重置"));
      assert(await by("悔棋").isDisabled());
      assert(await by("求和").isDisabled());
      await click(by("认输"));
      await click(by("取消"));
      await by("认输").waitFor();
      await scene("黑方视角");
      assert.equal(await p.locator(".x-grid button:enabled").count(), 0);
      await scene("观棋");
      assert.equal(await p.locator(".x-table button:enabled").count(), 0);
      await scene("大众打牌");
      const tiles = p.locator(".m-hand button");
      assert.equal(await tiles.count(), 14);
      await click(tiles.first());
      await shot("m1");
      await click(tiles.first());
      assert(await by("确认").isDisabled());
      await click(tiles.first());
      await click(by("确认打1万"));
      await p.getByText("已选打牌").waitFor();
      await scene("胡牌");
      await click(by("胡"));
      await click(by("确认胡"));
      await p.getByText("已提交，等待统一裁决").waitFor();
      await p.getByText("大众麻将", { exact: true }).first().waitFor();
      await scene("抢杠");
      await p.getByText("4 号补杠 5条").waitFor();
      await click(by("过"));
      await click(by("确认过"));
      await p.getByText("已提交，等待统一裁决").waitFor();
      await scene("胡牌已锁");
      assert.equal(await p.locator(".m-area button:enabled").count(), 0);
      await scene("换三张");
      await click(tiles.first());
      assert(await tiles.nth(6).isDisabled());
      await click(tiles.nth(1));
      await click(tiles.nth(2));
      await shot("m2");
      await click(by("确认换牌"));
      await p.getByText("已提交，等待统一裁决").waitFor();
      assert.equal(await by("缺万").count(), 0);
      await scene("换牌已锁");
      assert.equal(await p.locator(".m-area button:enabled").count(), 0);
      await scene("定缺");
      await click(by("缺万"));
      await click(by("确认缺万"));
      await scene("已定缺");
      assert.equal(await p.locator(".m-area button:enabled").count(), 0);
      await scene("四川打牌");
      assert(await tiles.last().isDisabled());
      await scene("麻将观战");
      assert.equal(await tiles.count(), 0);
      assert.deepEqual(errors, []);
      await p.close();
      console.log(width, height, "通过");
    }
  } finally {
    await b.close();
  }
}

import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { checkHandLayout } from "./hand-layout.mjs";

async function checkResponses(page) {
  await checkHandLayout(page, 13);
  const clock = await page.locator(".mj-dial time").boundingBox();
  const bar = await page.locator(".m-bar").boundingBox();
  assert(
    clock && bar && clock.height > 0 && clock.y >= 0 && clock.y + clock.height <= bar.y,
    "桌心倒计时须在操作栏上方完整显示",
  );
  const clear = await page.locator(".m-bar button").evaluateAll((buttons) => {
    const boxes = buttons.map((el) => el.getBoundingClientRect());
    return (
      buttons.length > 0 &&
      buttons.every((el, i) => {
        const r = boxes[i];
        return (
          r.width >= 44 &&
          r.height >= 44 &&
          r.left >= 0 &&
          r.right <= innerWidth &&
          r.top >= 0 &&
          r.bottom <= innerHeight &&
          el.scrollWidth <= el.clientWidth &&
          el.scrollHeight <= el.clientHeight &&
          document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === el &&
          boxes.every(
            (b, j) =>
              j === i ||
              b.right <= r.left ||
              b.left >= r.right ||
              b.bottom <= r.top ||
              b.top >= r.bottom,
          )
        );
      })
    );
  });
  assert(clear, "麻将响应按钮须完整可点且互不遮挡");
}

export async function check(url) {
  const dir = await mkdtemp(join(tmpdir(), "odys-public-"));
  const browser = await chromium.launch({ channel: process.env.WEB_BROWSER ?? "chrome" });
  try {
    console.log(dir, browser.version());
    for (const [width, height] of [
      [1440, 900],
      [320, 568],
      [844, 390],
    ]) {
      const mobile = width < 1000;
      const p = await browser.newPage({
        viewport: { width, height },
        hasTouch: mobile,
        isMobile: mobile,
      });
      p.setDefaultTimeout(3500);
      const errors = [];
      p.on("pageerror", (e) => errors.push(e.message));
      await p.route("**/*", (r) => (r.request().url().startsWith(url) ? r.continue() : r.abort()));
      await p.goto(url);
      const scene = async (name) => {
        await p.getByLabel("场景").selectOption({ label: name });
        await p.locator(".v-tools").waitFor();
      };
      const by = (name) => p.getByRole("button", { name, exact: true });
      const use = (el) => (mobile ? el.tap() : el.press("Enter"));
      const shot = async (name) => {
        await p.screenshot({
          path: join(dir, name + "-" + width + ".jpg"),
          quality: 94,
          animations: "disabled",
        });
        assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      };
      if (mobile) {
        const moves = p.locator(".d-controls .moves");
        await use(p.locator(".d-hand button").first());
        const button = by("重选");
        const rect = await button.boundingBox();
        assert(rect);
        const x = rect.x + rect.width / 2,
          y = rect.y + rect.height / 2;
        const cdp = await p.context().newCDPSession(p);
        const touch = (type, point) =>
          cdp.send("Input.dispatchTouchEvent", { type, touchPoints: point ? [point] : [] });
        await touch("touchStart", { x, y });
        await touch("touchMove", { x, y: y - 66 });
        await touch("touchEnd");
        assert.equal(await p.locator(".d-hand [aria-pressed=true]").count(), 1);
        await touch("touchStart", { x, y });
        await touch("touchCancel");
        assert.equal(await p.locator(".d-hand [aria-pressed=true]").count(), 1);
        // 只传触摸，不会由浏览器额外合成 click。
        const clicks = await button.evaluate((el) => {
          let count = 0;
          el.addEventListener("click", () => {
            count++;
          });
          const r = el.getBoundingClientRect();
          const pt = new Touch({ identifier: 1, target: el, clientX: r.x + 6, clientY: r.y + 6 });
          for (const name of ["touchstart", "touchend"])
            el.dispatchEvent(
              new TouchEvent(name, {
                bubbles: true,
                cancelable: true,
                touches: name === "touchstart" ? [pt] : [],
                changedTouches: [pt],
              }),
            );
          return count;
        });
        assert.equal(clicks, 1);
        assert.equal(await p.locator(".d-hand [aria-pressed=true]").count(), 0);
        assert.equal(await moves.count(), 1);
      }
      await scene("跟牌");
      await p.getByRole("img", { name: "3 号出牌 · 4", exact: true }).waitFor();
      await scene("暗加倍");
      for (const seat of [2, 3]) {
        const farmer = p.getByRole("button", {
          name: new RegExp(`查看座位资料，${seat} 号位，.*农民 · 17 张 ×1(?:，|$)`),
        });
        assert.equal(await farmer.count(), 1);
        assert(await farmer.isVisible());
      }
      await scene("同面吃牌");
      const selected = () =>
        p
          .locator(".m-hand .marked")
          .evaluateAll((els) => els.map((el) => Array.from(el.parentNode.children).indexOf(el)));
      const choices = p.getByRole("button", { name: /^吃 / });
      assert.deepEqual(await choices.allInnerTexts(), ["吃 1万 2万"]);
      assert.equal(await p.locator(".mj-run-art").count(), 0);
      await use(by("吃 1万 2万"));
      assert.deepEqual(await selected(), [1, 3]);
      await checkResponses(p);
      await shot("chi");
      await scene("三种吃法");
      const labels = (await choices.allInnerTexts()).map((s) => s.replace(/\s+/g, " "));
      assert.deepEqual(labels, ["吃 1万 2万", "吃 2万 4万", "吃 4万 5万"]);
      assert.equal(await p.locator(".mj-run-art:visible").count(), 3);
      assert(await p.getByText("3 种吃法可选", { exact: true }).isVisible());
      for (const [i, name] of labels.entries()) {
        const button = by(name);
        assert.equal(await button.count(), 1);
        await use(button);
        const positions = [2 * i + 1, 2 * i + 3];
        assert.deepEqual(await selected(), positions);
        assert.equal(await p.locator(".moves [aria-pressed=true]").count(), 1);
        assert.equal(await button.getAttribute("aria-pressed"), "true");
        const confirm = by(`确认${name}`);
        assert(await confirm.isEnabled());
        if (i === 1) await shot("runs");
        await checkResponses(p);
        if (width === 320 && i === 1) {
          for (const viewport of [
            { width: height, height: width },
            { width, height },
          ]) {
            await p.setViewportSize(viewport);
            await checkResponses(p);
            assert.deepEqual(await selected(), positions);
            assert(await confirm.isEnabled());
            assert.equal(await button.getAttribute("aria-pressed"), "true");
          }
        }
        assert(
          await p.locator(".m-hand button").evaluateAll(
            (els) =>
              els.length === 13 &&
              els.every((el) => {
                const r = el.getBoundingClientRect();
                return (
                  r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight
                );
              }),
          ),
        );
        await use(confirm);
        await p
          .getByText(`已选第 ${positions.map((n) => n + 1).join("、")} 张`, { exact: true })
          .waitFor();
        await use(by("重置"));
        assert.deepEqual(await selected(), []);
      }
      await scene("同面碰牌");
      assert.deepEqual(await selected(), []);
      assert.deepEqual(await p.locator('button[data-move="pong"]').allInnerTexts(), ["碰"]);
      await use(by("杠"));
      assert.deepEqual(await selected(), [1, 2, 3]);
      assert(await by("确认杠").isEnabled());
      await checkResponses(p);
      await use(by("碰"));
      assert.deepEqual(await selected(), [2, 3]);
      assert.equal(await p.locator(".moves [aria-pressed=true]").count(), 1);
      await checkResponses(p);
      await use(by("确认碰"));
      await by("重置").waitFor();
      await scene("抢杠");
      await use(by("胡"));
      assert(await by("确认胡").isEnabled());
      await checkResponses(p);
      await use(by("过"));
      assert(await by("确认过").isEnabled());
      assert.equal(await by("胡").getAttribute("aria-pressed"), "false");
      await checkResponses(p);
      await scene("补杠观战");
      await p.getByText("2 号补杠 3万").waitFor();
      assert.equal(await p.locator(".side-0 .tile").count(), 1);
      assert.equal(await p.locator(".side-1 .tile").count(), 4);
      assert.equal(await p.locator(".m-hand,.m-exchange,.m-area button").count(), 0);
      await shot("rob");
      await scene("一炮双响");
      await p.getByText("一炮双响 · 2 号、3 号").waitFor();
      await scene("定缺");
      await use(p.locator(".m-exchange summary"));
      await p.getByText(/收到 · 5万/).waitFor();
      await scene("血战继续");
      await p.getByText(/第 1 批胡/).waitFor();
      assert.equal(await p.getByText(/缺条/).count(), 4);
      assert.equal(await p.locator(".m-hand,.m-exchange,.m-area button").count(), 0);
      await shot("blood");
      await scene("待裁停钟");
      await p.getByText("待核 · 棋钟暂停").waitFor();
      assert.equal(await p.locator(".x-table button:enabled").count(), 0);
      await scene("悔棋请求");
      await p.getByText("对方申请悔棋 · 10 秒").waitFor();
      assert(await by("认输").isEnabled());
      await use(by("h9 马"));
      await shot("undo");
      await use(by("g7 空位"));
      await p.getByText("h9 → g7").waitFor();
      await scene("申请到时");
      assert.equal(await by("同意").count(), 0);
      assert(await by("认输").isEnabled());
      assert(await by("h9 马").isEnabled());
      await scene("观棋");
      assert.equal(await p.locator(".x-table button:enabled").count(), 0);
      assert.deepEqual(errors, []);
      console.log(width, height, "通过");
      await p.close();
    }
  } finally {
    await browser.close();
  }
}

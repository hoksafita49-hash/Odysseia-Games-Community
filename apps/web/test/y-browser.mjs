import assert from "node:assert/strict";
import { chromium, webkit } from "@playwright/test";

const base = new URL(process.argv[2]);
assert.equal(base.hostname, "127.0.0.1");
const channel = process.env.WEB_BROWSER ?? "chrome";
const browser = channel === "webkit" ? await webkit.launch() : await chromium.launch({ channel });
const failures = [];
try {
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
    [844, 390],
    [320, 568],
    [1920, 1080],
  ]) {
    const mobile = width < 1000;
    const p = await browser.newPage({
      viewport: { width, height },
      hasTouch: mobile,
      isMobile: mobile,
    });
    p.setDefaultTimeout(3200);
    p.on("pageerror", (e) => failures.push(e.message));
    await p.route("**/*", (route) =>
      new URL(route.request().url()).origin === base.origin ? route.continue() : route.abort(),
    );
    const btn = (name) => p.getByRole("button", { name, exact: true });
    const click = async (name) => (mobile ? btn(name).tap() : btn(name).click());
    const shot = async (name) => {
      await p.evaluate(() => document.fonts.ready);
      if (channel === "chrome")
        await p.screenshot({
          path: `test-results/y-${name}-${width}.jpg`,
          quality: 92,
          animations: "disabled",
        });
      const [x, y] = await p.evaluate(() => [
        document.documentElement.scrollWidth - innerWidth,
        document.documentElement.scrollHeight - innerHeight,
      ]);
      if (x > 0) failures.push([width, name, "横向溢出", x]);
      console.log(width, name, x, y);
    };
    const sample = async (name) => {
      await p.locator("summary").click();
      await click(name);
    };
    try {
      await p.goto(base.href);
      await btn("创建房间").waitFor();
      await shot("lobby");
      await click("个人资料");
      await p.keyboard.press("Escape");
      await click("创建房间");
      await p.getByLabel("宽松 40 秒").check();
      await click("创建免费房间");
      await p.getByText("免费私房 · 每手 40 秒").waitFor();
      await click("邀请好友");
      const link = await p.getByLabel("邀请链接").inputValue();
      await click("关闭");
      await click("准备");
      await p.getByText("已入座 4 / 4").waitFor();
      await p.getByText("座位有变动，请核对名单后重新准备。").waitFor();
      assert.equal(await p.locator(".chairs small").filter({ hasText: "未准备" }).count(), 4);
      await click("准备");
      await shot("room");
      await btn("出牌").waitFor();
      assert.equal(await btn("质疑").count(), 0);
      for (let n = 0; n < 3; n++) await p.locator(".face").nth(n).click();
      assert(await p.locator(".face").last().isDisabled());
      await click("出牌");
      await btn("质疑").waitFor();
      await p.locator(".face").nth(1).click();
      await shot("game");
      await click("质疑");
      await p.getByText("你赢了").waitFor();
      await click("再来一局");
      await btn("准备").waitFor();
      await click("离开");
      await click("确认离开");
      await click("加入房间");
      await p.locator("dialog input").fill(link);
      await click("接受邀请");
      await btn("准备").waitFor();
      assert.equal(await btn("邀请好友").count(), 0);
      await sample("强制质疑");
      await btn("质疑").waitFor();
      assert.equal(await btn("出牌").count(), 0);
      await sample("断线");
      assert(await btn("质疑").isDisabled());
      await click("重新同步");
      assert(await btn("质疑").isEnabled());
      await sample("出局");
      await p.getByText("你已出局 · 仅看公开进度").waitFor();
      assert.equal(await p.locator(".face,.moves").count(), 0);
      await sample("落败");
      await click("返回大厅");
      await btn("创建房间").waitFor();
      await p.goto(link);
      await p.reload();
      await btn("准备").waitFor();
    } catch (e) {
      failures.push([width, String(e)]);
    } finally {
      await p.close();
    }
  }
} finally {
  await browser.close();
}
assert.deepEqual(failures, []);
console.log(channel, browser.version(), "五视口隔离场景通过");

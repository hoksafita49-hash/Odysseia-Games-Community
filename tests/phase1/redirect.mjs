import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { viewports } from "./fixtures.ts";
import { callbackParams, cancelled } from "./issuer.mjs";
import { loopback } from "./loopback.mjs";

const origin = "http://127.0.0.1:5173";
const api = "http://127.0.0.1:3000";
const authorize = "https://discord.com/oauth2/authorize";

async function scenario(
  browser,
  [width, height],
  mode,
  expected,
  { challenge, profile, select },
  previous,
) {
  const touch = width < 1000;
  const invite = mode !== "首页" && mode !== "换浏览器";
  const page = await browser.newPage({
    viewport: { width, height },
    hasTouch: touch,
    isMobile: touch,
    serviceWorkers: "block",
  });
  page.setDefaultTimeout(7000);
  const errors = [];
  const checks = [];
  page.on("response", (response) => {
    if (new URL(response.url()).pathname === "/api/v1/invitations/restore")
      checks.push([response.status(), response.headers()["x-session-checked"]]);
  });
  let navigations = 0,
    restores = 0;
  page.on("pageerror", (e) => errors.push(e.name));
  const heading = (name) => page.getByRole("heading", { name, exact: true }).waitFor();
  async function press(name) {
    const button = page.getByRole("button", { name, exact: true });
    await button.scrollIntoViewIfNeeded();
    if (touch) {
      const box = await button.boundingBox();
      assert.ok(
        box &&
          box.width >= 40 &&
          box.height >= 40 &&
          box.x >= 12 &&
          box.x + box.width <= width - 12,
      );
      await button.tap();
    } else {
      for (
        let i = 0;
        i < 15 && !(await button.evaluate((el) => el === document.activeElement));
        i++
      )
        await page.keyboard.press("Tab");
      assert.ok(await button.evaluate((el) => el === document.activeElement));
      await page.keyboard.press("Enter");
    }
  }
  async function layout() {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  }
  try {
    await select(invite ? mode : "A");
    if (touch) {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Emulation.setSafeAreaInsetsOverride", {
        insets: { top: 24, bottom: 20, left: 12, right: 12 },
      });
    }
    // 只放行本次独占的前后端。授权页面由浏览器拦截，不接触 Discord。
    await page.context().route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin === origin || url.origin === api) {
        if (url.pathname === "/api/v1/invitations/restore") restores++;
        return route.continue();
      }
      if (url.origin + url.pathname === authorize) {
        navigations++;
        return route.fulfill({ contentType: "text/html", body: "<title>隔离授权</title>" });
      }
      return route.abort();
    });
    if (previous) {
      // 在另一个浏览器用尚未消费的回调模拟误开，不能继承旧浏览器的身份。
      const response = await page.goto(
        `${api}/api/v1/auth/discord/callback?${callbackParams(previous)}`,
      );
      assert.equal((await response.request().redirectedFrom()?.response())?.status(), 303);
      await heading("欢迎入席");
      assert.ok(page.url() === `${origin}/` && navigations === 0);
    }
    await page.goto(
      origin + (invite ? `/invite#locator=${randomBytes(32).toString("base64url")}` : "/"),
    );
    await heading(invite ? "接受房间邀请" : "欢迎入席");
    const entry = origin + (invite ? "/invite" : "/");
    assert.ok(page.url() === entry);
    await layout();
    if (invite) {
      await press("在外部浏览器打开");
      assert.ok((await page.getByLabel("安全首页地址").inputValue()) === `${origin}/`);
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "hidden" });
    }
    // 合并核验时，尚未登录的首次定位必须只取得一次明确的本人 401。
    // 独立旧版走 GET session，没有这一笔。两种情况下都单独核对回跳后的次数。
    const before = restores;
    if (before) {
      assert.ok(invite && before === 1);
      assert.deepEqual(checks, [[401, "1"]]);
    }
    await press("使用 Discord 登录");
    await page.waitForURL(`${authorize}**`);
    const attempt = challenge(page.url());
    if (mode === "换浏览器") return attempt;
    if (previous) assert.ok(previous.state !== attempt.state);
    const params = callbackParams(mode === "取消" ? cancelled(attempt) : attempt);
    const result = await page.goto(`${api}/api/v1/auth/discord/callback?${params}`);
    const target = origin + (expected || !invite ? "/" : "/invite");
    assert.equal(result?.status(), 200);
    const redirect = await result.request().redirectedFrom()?.response();
    assert.equal(redirect?.status(), 303);
    assert.ok(redirect.headers().location === target && page.url() === target);
    assert.ok(await page.evaluate(() => !document.referrer && !document.cookie));
    await heading(expected ?? (invite ? "邀请不可用或无权加入" : "已登录"));
    assert.ok(page.url() === target);
    await layout();
    if (expected) {
      assert.equal(restores - before, 0);
      assert.ok(await page.evaluate(() => !sessionStorage.getItem("odysseia.web.invitation")));
      await page.reload();
      // 回调通知的有效时间为 60 秒，刷新期间仍显示原提示。
      await heading(expected);
    } else {
      if (invite) {
        assert.equal(restores - before, 1);
        assert.deepEqual(checks.slice(before), [[403, undefined]]);
        assert.ok(await page.evaluate(() => !sessionStorage.getItem("odysseia.web.invitation")));
        await press("返回大厅");
        await heading("已登录");
      }
      assert.ok(page.url() === `${origin}/`);
      assert.equal(await page.locator("bdi").textContent(), profile);
      await page.reload();
      await heading("已登录");
      if (touch) await page.setViewportSize({ width, height: height - 60 });
      await layout();
      if (invite) {
        await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
        await page.locator("bdi").waitFor({ state: "hidden" });
        await page.context().clearCookies();
        await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow")));
        await heading("登录已过期");
      } else {
        await press("退出登录");
        await heading("欢迎入席");
      }
    }
    assert.equal(navigations, 1);
    assert.deepEqual(errors, []);
    console.log(width, height, mode, "页面验证通过");
  } finally {
    await page.close();
  }
}

export async function checkBrowsers(app, options) {
  const front = await loopback(app);
  try {
    let previous;
    for (const channel of process.argv.includes("--chromium")
      ? [undefined]
      : ["chrome", "msedge"]) {
      const browser = await front.launch(channel);
      try {
        if (options.provider) {
          await scenario(browser, viewports[2], "首页", null, options);
          console.log(channel ?? "Chromium", browser.version(), "正式适配器页面通过");
          continue;
        }
        for (const viewport of viewports) await scenario(browser, viewport, "A", null, options);
        for (const [mode, expected] of [
          ["首页", null],
          ["取消", "已取消授权"],
          ["错组", "暂未获得资格"],
          ["封禁", "账号已被封禁"],
          ["不可用", "暂时无法核验"],
          ["限流", "请求过于频繁"],
        ]) {
          await scenario(
            browser,
            viewports[2],
            mode,
            expected,
            options,
            mode === "首页" ? previous : undefined,
          );
        }
        if (channel === "chrome")
          previous = await scenario(browser, viewports[2], "换浏览器", null, options);
        else if (channel === "msedge") console.log("Chrome 未消费回调在 Edge 拒绝，重新授权通过");
        console.log(
          channel ?? "Chromium",
          browser.version(),
          "Web 登录、回调 303、邀请、注销、错误页面和独立上下文通过",
        );
      } finally {
        await browser.close();
      }
    }
  } finally {
    await front.close();
  }
}

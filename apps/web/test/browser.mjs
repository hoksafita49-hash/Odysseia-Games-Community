import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { version, webPaths } from "@odysseia/core";
import { chromium, webkit } from "@playwright/test";
import { preview } from "vite";
import { checkRecovery } from "./recovery.mjs";
import { checkSeatAccess } from "./y-access.mjs";

// 独立回环服务只读构建目录。所有外部请求在浏览器中拦截，不访问真实 Discord。
const screens = await mkdtemp(join(tmpdir(), "odys-web-qa-"));
console.log("截图", screens);
const server = await preview({
  configFile: false,
  root: fileURLToPath(new URL("../", import.meta.url)),
  preview: { host: "127.0.0.1", port: 0, strictPort: true },
});
const origin = server.resolvedUrls.local[0];
const locator = "V".repeat(22);
const sampleRef = "R".repeat(43);
const invite = `invite#locator=${locator}`;
const channel = process.env.WEB_BROWSER ?? "chrome";
const browser = channel === "webkit" ? await webkit.launch() : await chromium.launch({ channel });
console.log(channel, browser.version());
const failures = [];
const ok = { version, requestId: "sample", ok: true };
const guest = { code: "UNAUTHORIZED", status: 401 };
const self = { ...ok, user: { displayName: "旅人", avatarUrl: null }, returnTo: "/" };
const button = (p, name) => p.getByRole("button", { name, exact: true });
const heading = (p, name) => p.getByRole("heading", { name, exact: true }).waitFor();
const shot = async (p, name) => {
  await p.evaluate(() => document.fonts.ready);
  await p.screenshot({ path: join(screens, `${name}.jpg`), quality: 92, animations: "disabled" });
};
async function open(width, height, options = {}) {
  const events = [];
  const state = {
    session: guest,
    begin: { ...ok, authorizationUrl: "https://discord.com/oauth2/authorize" },
    locate: { ...ok, invitationRef: sampleRef },
    delay: 0,
  };
  const p = await browser.newPage({
    viewport: { width, height },
    reducedMotion: "reduce",
    isMobile: width < 1000,
    hasTouch: width < 1000,
    ...options,
  });
  p.setDefaultTimeout(channel === "webkit" ? 30000 : 8000);
  p.setDefaultNavigationTimeout(30000);
  p.on("pageerror", (e) => failures.push(e.message));
  await p.route("**/*", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (req.url().startsWith("https://discord.com/oauth2/authorize")) {
      events.push("external");
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: "<p>隔离的授权端点</p>",
      });
    }
    if (!req.url().startsWith(origin)) {
      failures.push("检测到未预期外部请求");
      return route.abort();
    }
    if (!path.startsWith("/api/")) return route.continue();
    events.push(path);
    assert.equal(req.url(), new URL(path, origin).href);
    assert.equal(req.headers().referer, undefined);
    if (path !== webPaths.session) {
      assert.equal(req.method(), "POST");
      assert.equal(req.headers().origin, origin.slice(0, -1));
      if (path !== webPaths.bootstrap) assert.equal(req.headers()["x-csrf-token"], "sample-csrf");
    }
    let value;
    switch (path) {
      case webPaths.session:
        assert.equal(req.method(), "GET");
        if (state.delay) await new Promise((r) => setTimeout(r, state.delay));
        value = state.sequence?.shift() ?? state.session;
        break;
      case webPaths.bootstrap:
        value = state.bootstrap ?? {
          ...ok,
          csrfToken: "sample-csrf",
          restoreWithSession: state.combined,
        };
        break;
      case webPaths.locate:
        assert.deepEqual(req.postDataJSON(), { version, locator: state.locator ?? locator });
        value = state.locate;
        break;
      case webPaths.restore:
        assert.equal(req.headers()["x-invitation-ref"], sampleRef);
        value = state.restore ?? { code: "ROOM_UNAVAILABLE", status: 403 };
        break;
      case webPaths.begin:
        assert.deepEqual(req.postDataJSON(), { version, destination: state.target ?? "home" });
        assert.equal(
          req.headers()["x-invitation-ref"],
          state.target === "invite" ? sampleRef : undefined,
        );
        value = state.begin;
        break;
      case webPaths.logout:
        value = ok;
        state.session = guest;
        break;
      default:
        throw Error("未预期路径");
    }
    if (value.hold) await value.hold;
    if (value === "network") return route.abort();
    const json = value.code
      ? { version, requestId: "sample", ok: false, error: { message: "内部样例", ...value } }
      : value;
    await route.fulfill({
      status: value.status ?? 200,
      json,
      headers: {
        ...(value.checked ? { "X-Session-Checked": "1" } : {}),
        "Retry-After": value.wait ?? "2",
        "Cache-Control": "no-store",
      },
    });
  });
  return { p, state, events };
}
async function fits(p) {
  const dimensions = await p.evaluate(() => {
    const art = document.querySelector(".fox").getBoundingClientRect();
    const action = document.querySelector(".action").getBoundingClientRect();
    return [
      document.documentElement.scrollWidth - innerWidth,
      art.width,
      art.height,
      action.height,
      action.bottom - innerHeight,
    ];
  });
  assert.ok(
    dimensions[0] <= 1 && dimensions[1] > 80 && dimensions[2] > 110 && dimensions[3] >= 44,
    JSON.stringify(dimensions),
  );
  return dimensions[4];
}
try {
  await checkSeatAccess({ open, origin, heading, button, self, shot });
  for (const [w, h] of [
    [1440, 900],
    [1920, 1080],
    [390, 844],
    [844, 390],
    [320, 568],
  ]) {
    const { p, state, events } = await open(w, h);
    await p.goto(`${origin}?returnTo=https://invalid.example#ignore`);
    await heading(p, "欢迎入席");
    assert.equal(p.url(), origin);
    assert.ok((await fits(p)) <= 0);
    assert.equal(await p.locator(".game-brand").textContent(), "Odysseia Games");
    assert.equal(await p.locator(".game-brand > *").count(), 0);
    await shot(p, `login-${w}`);
    if (w === 390 && channel !== "webkit") {
      const cdp = await p.context().newCDPSession(p);
      await cdp.send("Emulation.setSafeAreaInsetsOverride", {
        insets: { top: 47, bottom: 34, left: 0, right: 0 },
      });
      await p.waitForFunction(
        () => getComputedStyle(document.querySelector(".page-shell")).paddingBottom === "34px",
      );
      assert.ok((await fits(p)) <= -34);
      await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: {} });
      await cdp.detach();
    }
    const help = button(p, "授权说明");
    if (w < 1000) await help.tap();
    else {
      await help.focus();
      await p.keyboard.press("Enter");
    }
    await p.getByRole("dialog").waitFor();
    if (w === 390) await shot(p, "guide");
    await p.keyboard.press("Escape");
    await p.getByRole("dialog").waitFor({ state: "hidden" });
    if (w > 1000) assert.equal(await help.evaluate((el) => el === document.activeElement), true);
    await button(p, "静音").click();
    await button(p, "取消静音").waitFor();
    await p.reload({ waitUntil: "domcontentloaded" });
    await button(p, "取消静音").waitFor();
    assert.equal(
      await p.evaluate(() => JSON.parse(localStorage.getItem("odysseia.d.audio.v1")).muted),
      true,
    );
    await button(p, "取消静音").click();
    state.session = {
      ...self,
      user: { displayName: `来自远方的旅人${"Long昵称".repeat(12)}`, avatarUrl: null },
    };
    await p.reload({ waitUntil: "domcontentloaded" });
    await heading(p, "已登录");
    await fits(p);
    if (w === 390) await shot(p, "restored");
    if (w === 390) {
      const seen = events.slice();
      // 同一文档切到后台再返回，身份节点应当一直存在，不应再发起会话读取。
      const kept = await p.evaluate(async () => {
        const name = document.querySelector(".identity bdi");
        for (const hidden of [true, false, true, false]) {
          Object.defineProperty(document, "hidden", { value: hidden, configurable: true });
          document.dispatchEvent(new Event("visibilitychange"));
          await new Promise(requestAnimationFrame);
          if (!name?.isConnected || document.querySelector("h1")?.textContent !== "已登录")
            return false;
        }
        delete document.hidden;
        return true;
      });
      assert.ok(kept);
      assert.deepEqual(events, seen);
    }
    await p.addStyleTag({ content: ":root{font-size:150%}" });
    await fits(p);
    assert.equal(events.filter((x) => x === webPaths.begin).length, 0);
    await button(p, "退出登录").click();
    await heading(p, "欢迎入席");
    assert.deepEqual(events.slice(-2), [webPaths.bootstrap, webPaths.logout]);
    await p.close();
    console.log(w, h, "布局、触控或键盘、静音、会话恢复、长昵称、缩放、退出通过");
  }
  {
    const { p, state, events } = await open(390, 844, { userAgent: "Discord Embedded Browser" });
    await p.goto(origin + invite);
    await heading(p, "接受房间邀请");
    assert.equal(p.url(), `${origin}invite`);
    await p.getByText(/内置浏览器可能/).waitFor();
    await button(p, "在外部浏览器打开").tap();
    assert.equal(await p.getByRole("textbox").inputValue(), origin);
    await p
      .getByRole("dialog")
      .getByText(/重新打开原邀请链接/)
      .waitFor();
    await p.evaluate(() =>
      Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true }),
    );
    await button(p, "复制安全入口").tap();
    await p.getByText(/手动复制/).waitFor();
    await shot(p, "external");
    await button(p, "关闭").tap();
    await p.setViewportSize({ width: 844, height: 390 });
    await fits(p);
    await p.setViewportSize({ width: 390, height: 710 });
    await fits(p);
    state.target = "invite";
    await p.locator(".action").evaluate((el) => {
      el.click();
      el.click();
    });
    await p.getByText("隔离的授权端点").waitFor();
    assert.deepEqual(events, [
      webPaths.bootstrap,
      webPaths.session,
      webPaths.bootstrap,
      webPaths.locate,
      webPaths.begin,
      "external",
    ]);
    state.session = { ...self, returnTo: "/invite" };
    await p.goto(`${origin}invite`);
    await heading(p, "邀请不可用或无权加入");
    assert.equal(p.url(), `${origin}invite`);
    assert.equal(events.at(-1), webPaths.restore);
    assert.equal(await p.evaluate(() => sessionStorage.length), 0);
    await shot(p, "denied");
    assert.equal(await p.locator("main button").count(), 1);
    state.session = self;
    await button(p, "返回大厅").tap();
    await heading(p, "已登录");
    assert.equal(p.url(), origin);
    state.session = guest;
    await p.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    });
    await heading(p, "登录已过期");
    assert.equal(events.filter((e) => e === webPaths.begin).length, 1);
    await p.close();
    console.log("内置提示、剪贴板降级、旋转、邀请、双击、站内恢复和缓存返回通过");
  }
  {
    const { p, state, events } = await open(1440, 900);
    for (const [code, status, title] of [
      ["CANCELLED", 400, "已取消授权"],
      ["ROLE_REQUIRED", 403, "暂未获得资格"],
      ["SESSION_EXPIRED", 401, "登录已过期"],
      ["BANNED", 403, "账号已被封禁"],
      ["AUTH_UNAVAILABLE", 503, "暂时无法核验"],
      ["RATE_LIMITED", 429, "请求过于频繁"],
    ]) {
      state.session = { code, status };
      await p.goto(origin);
      await heading(p, title);
      assert.ok(!(await p.locator("body").innerText()).includes("内部样例"));
      if (status === 429) {
        const n = events.length;
        assert.ok(await p.locator(".action").isDisabled());
        state.session = guest;
        await button(p, "重新核验").click();
        await heading(p, "欢迎入席");
        assert.equal(events.length, n + 1);
      }
    }
    state.session = "network";
    await p.reload({ waitUntil: "domcontentloaded" });
    await heading(p, "暂时无法核验");
    state.session = guest;
    state.delay = 350;
    await button(p, "重试").click();
    await heading(p, "正在核验身份");
    await heading(p, "欢迎入席");
    state.delay = 0;
    state.begin = { ...ok, authorizationUrl: "https://discord.com.invalid/oauth2/authorize" };
    await button(p, "使用 Discord 登录").click();
    await heading(p, "暂时无法核验");
    assert.equal(p.url(), origin);
    state.begin = { ...ok, authorizationUrl: "https://discord.com/oauth2/authorize" };
    await button(p, "重试").click();
    await heading(p, "欢迎入席");
    await button(p, "使用 Discord 登录").click();
    await p.getByText("隔离的授权端点").waitFor();
    await p.goBack();
    await heading(p, "欢迎入席");
    assert.equal(events.filter((e) => e === "external").length, 1);
    console.log("取消、资格、封禁、过期、不可用、限流、网络、外跳拦截与浏览器后退通过");
    let projection;
    state.session = self;
    for (const mark of ["unknown", "expired", "revoked", "denied", "full"]) {
      state.locator = mark.padEnd(22, "A");
      await p.goto(`${origin}invite#locator=${state.locator}`);
      await heading(p, "邀请不可用或无权加入");
      const visible = await p.locator("main").innerText();
      projection ??= visible;
      assert.equal(visible, projection);
      assert.equal(p.url(), `${origin}invite`);
    }
    await p.close();
    console.log("五种定位输入无访问证明时公开反馈一致");
  }
  {
    const { p, state, events } = await open(390, 844);
    await p.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", {
        value: {
          writeText: async (value) => {
            window.copiedHome = value;
          },
        },
      });
      Object.defineProperty(document, "fullscreenEnabled", { value: false });
      Object.defineProperty(window, "localStorage", {
        get() {
          throw new Error("无法保存");
        },
      });
    });
    await p.goto(origin + invite);
    await heading(p, "接受房间邀请");
    assert.equal(await button(p, "全屏").count(), 0);
    await p.getByText("声音偏好仅在本页有效").waitFor();
    await button(p, "静音").tap();
    await button(p, "取消静音").waitFor();
    await button(p, "在外部浏览器打开").tap();
    await button(p, "复制安全入口").tap();
    await p.getByText("首页地址已复制。").waitFor();
    assert.equal(await p.evaluate(() => window.copiedHome), origin);
    await button(p, "关闭").tap();
    await button(p, "取消邀请").tap();
    await heading(p, "欢迎入席");
    assert.equal(p.url(), origin);
    assert.deepEqual(events, [webPaths.bootstrap, webPaths.session, webPaths.session]);
    await p.goto(origin + invite);
    state.locate = { status: 403, code: "ROOM_UNAVAILABLE" };
    await button(p, "使用 Discord 登录").tap();
    await heading(p, "邀请不可用或无权加入");
    assert.equal(events.at(-1), webPaths.locate);
    await p.close();
    console.log("无全屏、存储禁用、安全复制、取消邀请、定位拒绝通过");
  }
  {
    const { p, state, events } = await open(390, 844);
    const expired = { status: 401, code: "SESSION_EXPIRED" };
    const resume = () =>
      p.evaluate(() => {
        window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
        window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
      });
    await p.addInitScript(() => {
      Object.defineProperty(window, "BroadcastChannel", { value: undefined });
    });
    state.session = self;
    await p.goto(origin);
    await heading(p, "已登录");
    for (const [responses, title] of [
      [[expired, expired, self], "已登录"],
      [[expired, expired, expired], "登录已过期"],
      [[expired, { code: "ROLE_REQUIRED", status: 403 }], "暂未获得资格"],
      [[expired, "network"], "暂时无法核验"],
      [[{ code: "BANNED", status: 403 }], "账号已被封禁"],
      [[guest], "欢迎入席"],
    ]) {
      events.length = 0;
      state.sequence = [...responses];
      await resume();
      await heading(p, title);
      assert.deepEqual(
        events,
        responses.map(() => webPaths.session),
      );
      assert.equal(await p.locator("bdi").count(), title === "已登录" ? 1 : 0);
    }
    // 刻意让旧请求忽略中止，待新结果到达后才交付旧身份。
    await p.evaluate(() => {
      const original = window.fetch;
      window.fetch = async (...args) => {
        window.fetch = original;
        const response = await original(...args);
        const buffered = new Response(await response.text(), { status: response.status });
        await new Promise((resolve) => {
          window.releaseOld = resolve;
        });
        return buffered;
      };
    });
    await resume();
    await p.waitForFunction(() => typeof window.releaseOld === "function");
    state.session = { code: "BANNED", status: 403 };
    await resume();
    await heading(p, "账号已被封禁");
    await p.evaluate(async () => {
      window.releaseOld();
      await new Promise((resolve) =>
        window.requestAnimationFrame(() => window.requestAnimationFrame(resolve)),
      );
    });
    assert.equal(await p.locator("bdi").count(), 0);
    await heading(p, "账号已被封禁");
    await p.close();
    console.log("无跨页通道时限次复核、真实过期、撤权、断网、封禁与迟到身份隔离通过");
  }
  {
    const context = await browser.newContext();
    const a = await context.newPage();
    const b = await context.newPage();
    context.setDefaultTimeout(10000);
    let session = guest;
    let reads = 0;
    await context.route("**/*", async (route) => {
      const url = route.request().url();
      assert.ok(url.startsWith(origin));
      const path = new URL(url).pathname;
      if (!path.startsWith("/api/")) return route.continue();
      if (path === webPaths.bootstrap)
        return route.fulfill({ json: { ...ok, csrfToken: "sample-csrf" } });
      if (path === webPaths.logout) {
        session = guest;
        return route.fulfill({ json: ok });
      }
      assert.equal(path, webPaths.session);
      reads++;
      return route.fulfill(
        session === guest
          ? { status: 401, json: { ...ok, ok: false, error: guest } }
          : { json: session },
      );
    });
    await a.goto(origin);
    await heading(a, "欢迎入席");
    const guestRead = a.waitForResponse(
      (response) => new URL(response.url()).pathname === webPaths.session,
    );
    await a.evaluate(() => {
      window.hints = [];
      window.peer = new BroadcastChannel("odysseia.session.v1");
      window.peer.onmessage = (e) => window.hints.push(e.data);
      window.peer.postMessage("recheck");
    });
    await guestRead;
    await heading(a, "欢迎入席");
    assert.equal(reads, 2);
    assert.equal(await a.locator("bdi").count(), 0);
    session = self;
    await b.goto(origin);
    await Promise.all([heading(a, "已登录"), heading(b, "已登录")]);
    assert.equal(reads, 4);
    await button(b, "退出登录").click();
    await Promise.all([heading(a, "欢迎入席"), heading(b, "欢迎入席")]);
    assert.equal(reads, 5);
    assert.deepEqual(await a.evaluate(() => window.hints), ["recheck", "invalidate"]);
    let rateReads = 0;
    await a.route(`**${webPaths.session}`, (route) => {
      rateReads++;
      return route.fulfill({
        status: 429,
        headers: { "Retry-After": "130" },
        json: { ...ok, ok: false, error: { code: "RATE_LIMITED", status: 429 } },
      });
    });
    await a.reload();
    await heading(a, "请求过于频繁");
    await b.evaluate(async () => {
      const peer = new BroadcastChannel("odysseia.session.v1");
      for (const hint of ["recheck", "invalidate", "recheck"]) peer.postMessage(hint);
      peer.close();
    });
    await a.evaluate(() =>
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })),
    );
    assert.equal(rateReads, 1);
    assert.equal(await a.locator(".action").isDisabled(), true);
    await context.close();
    console.log(
      "限流中忽略跨页唤醒，双页登录和显式注销均以服务端复核为准，通知仅含固定提示且不回传",
    );
  }
  await checkRecovery({ open, origin, heading, button, shot, self, guest, invite });
  assert.deepEqual(failures, []);
} finally {
  await browser.close();
  await server.close();
}

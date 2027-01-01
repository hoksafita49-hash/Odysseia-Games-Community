// 编译独立样例到内存，Playwright 拦截所有资源。不会启动服务或改写生产构建目录。
import { strict as assert } from "node:assert";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { build } from "vite";

import { checkHandLayout } from "./hand-layout.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = await build({
  configFile: join(root, "../../vite.config.ts"),
  build: { write: false },
  plugins: [
    {
      name: "isolated-p2",
      transformIndexHtml: {
        order: "pre",
        handler: (html) => html.replace("/src/main.ts", "/test/table-p2-page.ts"),
      },
    },
  ],
});
const assets = new Map(
  output.output.map((a) => ["/" + a.fileName, a.type === "chunk" ? a.code : a.source]),
);
const dir = await mkdtemp(join(tmpdir(), "odys-p2-"));
const browser = await chromium.launch({ channel: process.env.WEB_BROWSER ?? "chrome" });
try {
  console.log(dir, browser.version());
  for (const [width, height] of [
    [1440, 900],
    [320, 568],
  ]) {
    const mobile = width === 320;
    const p = await browser.newPage({
      viewport: { width, height },
      hasTouch: mobile,
      isMobile: mobile,
    });
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await p.route("**/*", (route) => {
      const url = new URL(route.request().url());
      const body = assets.get(url.pathname);
      if (url.origin !== "http://127.0.0.1" || body === undefined) return route.abort();
      const contentType = url.pathname.endsWith(".js")
        ? "text/javascript"
        : url.pathname.endsWith(".css")
          ? "text/css"
          : "text/html";
      return route.fulfill({
        body: typeof body === "string" ? body : Buffer.from(body),
        contentType,
      });
    });
    p.setDefaultTimeout(4000);
    await p.goto("http://127.0.0.1/index.html");
    const by = (name) => p.getByRole("button", { name, exact: true });
    const click = async (name) => (mobile ? by(name).tap() : by(name).press("Enter"));
    const shot = async (tag) => {
      assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await p.screenshot({
        path: join(dir, tag + "-" + width + ".jpg"),
        quality: 92,
        animations: "disabled",
      });
    };
    await click("1 · 4");
    await click("2 · 3");
    await click("出牌");
    await click("结果未知");
    assert(await by("1 · 4").isDisabled());
    await click("明确拒绝");
    await p.getByText("操作未获接受，请重新选择").waitFor();
    assert(await by("出牌").isDisabled());
    await shot("reject");
    await click("2 · 3");
    await click("出牌");
    await click("旧拒绝");
    assert(await by("2 · 3").isDisabled());
    assert.deepEqual(await p.locator("output").allTextContents(), ["出牌 4,0", "出牌 0"]);
    await click("定缺");
    await click("缺万");
    await click("刷新");
    await p.getByText("9 秒").waitFor();
    assert.equal(await by("缺万").getAttribute("aria-pressed"), "true");
    await shot("refresh");
    await checkHandLayout(p, 13);
    await click("确认缺万");
    await p.getByText("定缺 0", { exact: true }).waitFor();
    await click("结果未知");
    await p.getByText("等待同步", { exact: true }).waitFor();
    assert.equal(await by("缺万").count(), 0);
    await click("明确拒绝");
    await p.getByText("操作未获接受，请重新选择").waitFor();
    assert.equal(await by("缺万").getAttribute("aria-pressed"), "false");
    assert(await by("确认").isDisabled());
    await shot("missing-retry");
    await checkHandLayout(p, 13);
    await click("缺筒");
    await click("确认缺筒");
    await click("结果未知");
    await click("旧拒绝");
    assert.equal(await by("缺筒").count(), 0);
    assert.deepEqual(await p.locator("output").allTextContents(), [
      "出牌 4,0",
      "出牌 0",
      "定缺 0",
      "定缺 1",
    ]);
    await click("明确拒绝");
    await click("缺万");
    await click("确认缺万");
    await click("锁定缺万");
    await click("明确拒绝");
    await p.getByText("已锁定，等待统一揭晓").waitFor();
    assert.equal(await p.locator(".m-area button:enabled").count(), 0);
    await click("响应");
    await click("碰");
    await click("刷新");
    await click("确认碰");
    await p.getByText("碰 0,1", { exact: true }).waitFor();
    assert.deepEqual(errors, []);
    await p.close();
    console.log(width, height, "通过");
  }
} finally {
  await browser.close();
}

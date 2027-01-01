// SPDX-License-Identifier: AGPL-3.0-only
// 在仓库根目录执行。Vite 只写内存，浏览器只收页面与脱敏的本人投影。
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { build } from "vite";
import { partyRoutes } from "../apps/server/four/party.mjs";

const mode = process.argv.slice(2);
assert.ok(
  mode.length === 1 && ["--check", "--write"].includes(mode[0]),
  "用 --check 核对，或用 --write 重新截图。",
);
const origin = "https://gallery.invalid";
const output = new URL("../docs/images/", import.meta.url);
const shots = [
  ["lobby", "", ".og-card", 6],
  ["x1", "红方行棋", ".x-grid button", 90],
  ["d1", "首出", ".d-hand button", 20],
  ["m1", "大众打牌", ".m-hand button", 14],
  ["m2", "换三张", ".m-hand button", 14],
  ["fuse", "", ".fw-hand button", 8],
  ["fog", "", ".fh-hand button", 5],
];

async function bundle() {
  const entry = await readFile(new URL("./art/gallery.mjs", import.meta.url), "utf8");
  const result = await build({
    configFile: fileURLToPath(new URL("../vite.config.ts", import.meta.url)),
    envDir: false,
    publicDir: false,
    logLevel: "error",
    build: { write: false, emptyOutDir: false, sourcemap: false },
    plugins: [
      {
        name: "offline-gallery",
        enforce: "pre",
        load(id) {
          if (id.endsWith("/apps/web/src/main.ts")) return entry;
        },
      },
    ],
  });
  const files = new Map();
  for (const part of [result].flat().flatMap((v) => v.output)) {
    files.set(`/${part.fileName}`, part.type === "chunk" ? part.code : part.source);
  }
  return files;
}

function project(game) {
  const { port, plan } = partyRoutes().find((entry) => entry.plan.game === game);
  // 仅为本地演示固定起手牌，随机源不进入游戏包。
  let seed = game === "fog" ? 9 : 3;
  const ctx = {
    now: 0,
    random(upper) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % upper;
    },
  };
  const gameId = "gallery",
    roomId = "shore";
  const { state } = port.init(gameId, ctx, plan.count);
  const take = (seat) => port.project(state, { roomId, gameId, seat, epoch: 1 }, 0);
  const { view } = take(null).frame;
  const self = game === "fog" ? view.game.actor : view.actor;
  const { frame, stateVersion } = take(self);
  const seats = ["甲席", "乙席", "丙席", "丁席", "戊席"]
    .slice(0, plan.count)
    .map((name) => ({ name, offline: false }));
  const clock = { now: 0, deadline: port.timer(state).deadline, version: stateVersion };
  return { roomId, gameId, self, blocked: false, frame: { ...frame, seats, clock } };
}

// 只选中，不提交。桌面与手机必须通过真实控件改变选择状态。
async function choose(page, game, controls, touch) {
  const indices = { lobby: [1, 0], d1: [11, 12, 13], m1: [13], m2: [0, 1, 2], fuse: [6], fog: [4] };
  const targets =
    game === "x1"
      ? [page.locator('.x-grid [aria-label^="b2 "]')]
      : indices[game].map((i) => controls.nth(i));
  for (const target of targets) {
    if (touch) await target.tap();
    else await target.click();
    assert.equal(await target.getAttribute("aria-pressed"), "true", `${game} 未选中`);
  }
  if (!touch) await page.mouse.move(0, 0);
  return targets;
}

// 手机用同一页面转屏、转回，逐张撤选。核对选中的实体在手牌或棋盘里仍处在原位置。
async function rotate(page, game, controls, targets) {
  const selection = () =>
    controls.evaluateAll((nodes) =>
      nodes.flatMap((n, i) => (n.getAttribute("aria-pressed") === "true" ? [i] : [])),
    );
  const initial = await selection();
  assert.equal(initial.length, targets.length, `${game} 已选数量`);
  for (const [width, height] of [
    [844, 390],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    assert.deepEqual(await selection(), initial, `${game} 转屏选择`);
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      `${game} 转屏溢出`,
    );
  }
  for (const target of targets.toReversed()) await target.tap();
  assert.deepEqual(await selection(), [], `${game} 撤选`);
  console.log(game, "转屏、转回与撤选通过");
}

const types = {
  html: "text/html",
  js: "text/javascript",
  css: "text/css",
  svg: "image/svg+xml",
  webp: "image/webp",
};
async function capture(browser, files, [game, scene, selector, count], width, height) {
  const touch = width < 1000;
  const page = await browser.newPage({
    viewport: { width, height },
    isMobile: touch,
    hasTouch: touch,
    serviceWorkers: "block",
    acceptDownloads: false,
    locale: "zh-CN",
  });
  try {
    page.setDefaultTimeout(5000);
    let errors = 0;
    page.on("pageerror", () => errors++);
    await page.route("**/*", (route) => {
      const url = new URL(route.request().url());
      const key = url.pathname === "/" ? "/index.html" : url.pathname;
      if (url.origin !== origin || !files.has(key) || route.request().method() !== "GET") {
        errors++;
        return route.abort();
      }
      return route.fulfill({
        body: files.get(key),
        contentType: types[key.split(".").at(-1)],
        headers: {
          "Content-Security-Policy":
            "default-src 'self'; connect-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:",
        },
      });
    });
    const params = new URLSearchParams({ game, scene, clean: "1" });
    await page.goto(`${origin}/?${params}`);
    if (game === "fog" || game === "fuse") {
      await page.evaluate((payload) => window.mountParty(payload), project(game));
    }
    const controls = page.locator(selector);
    await controls.first().waitFor();
    assert.equal(await controls.count(), count, `${game} 操作区不完整`);
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    });
    assert.ok(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <= innerWidth + 1 &&
          document.documentElement.scrollHeight <= innerHeight + 1,
      ),
      `${game} 页面溢出`,
    );
    const targets = await choose(page, game, controls, touch);
    const bytes = await page.screenshot({ animations: "disabled", fullPage: false });
    if (width === 390 && game !== "lobby") await rotate(page, game, controls, targets);
    assert.equal(errors, 0, `${game} 页内错误或非本地请求`);
    assert.equal(bytes.readUInt32BE(16), width);
    assert.equal(bytes.readUInt32BE(20), height);
    console.log(game, `${width}×${height}`, count, "个控件", bytes.length, "字节");
    return bytes;
  } finally {
    await page.close();
  }
}
const files = await bundle();
const browser = await chromium.launch();
try {
  const pictures = new Map();
  console.log("Chromium", browser.version());
  for (const shot of shots) {
    for (const [key, w, h] of [
      ["desktop", 1440, 900],
      ["mobile", 390, 844],
      ["landscape", 844, 390],
      ["narrow", 320, 568],
    ]) {
      const bytes = await capture(browser, files, shot, w, h);
      if (key === "desktop" || key === "mobile") pictures.set(`${shot[0]}-${key}.png`, bytes);
    }
  }
  if (mode[0] === "--write") {
    await mkdir(output, { recursive: true });
    for (const [name, data] of pictures) await writeFile(new URL(name, output), data);
  }
} finally {
  await browser.close();
}

// 同版工作区先构建 @odysseia/fenghuo-sanguo。全程合成数据，页面只读内存资源。
// NODE_ENV=test CHROMIUM_PATH=/usr/bin/chromium node tests/fenghuo/screen.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import tailwind from "@tailwindcss/vite";
import vue from "@vitejs/plugin-vue";
import { build } from "vite";

assert.equal(process.env.NODE_ENV, "test", "仅允许隔离测试环境");
const root = fileURLToPath(new URL("../../", import.meta.url));
const web = join(root, "apps/web");
const out = join(root, "test-results/fenghuo-screen");
const origin = "https://fenghuo.invalid";
const scenes = {
  S01: "虎牢关之战",
  S02: "赤壁之战",
  S03: "官渡之战",
  S04: "长坂坡之战",
  S05: "夷陵之战",
};
const hash = (data) => createHash("sha256").update(data).digest("hex");
const report = {
  scope:
    "合成预览，单桌固定 18 秒，弃牌为测试构建补帧。大厅宿主沿用本地倒计时，未连接服务器或真人。",
  checks: [],
  screenshots: [],
  failures: [],
};

// 预览已有选将、响应、观战和压力手牌。只补一个本地选项，提交仍由原组件和原入口记录。
const discard = `if (me && query.get("stage") === "discard") {
  sample.stage = "discard";
  sample.phase = "discard";
  sample.prompt = "请选择两张牌弃置";
  me.actions = [mockOption("discard", "弃牌", {
    ids: me.hand.map(c => c.id), minCards: 2, maxCards: 2
  })];
}`;

async function bundle() {
  let preview = false;
  const built = await build({
    root: web,
    configFile: false,
    envFile: false,
    publicDir: false,
    logLevel: "error",
    build: { write: false, emptyOutDir: false, assetsInlineLimit: 0, sourcemap: false },
    plugins: [
      {
        name: "fenghuo-local-preview",
        enforce: "pre",
        transformIndexHtml: {
          order: "pre",
          handler(html) {
            assert.equal(html.split("/src/main.ts").length, 2);
            return html.replace("/src/main.ts", "/test/fenghuo-preview.ts");
          },
        },
        transform(source, id) {
          if (!id.replaceAll("\\", "/").endsWith("/test/fenghuo-preview.ts")) return;
          const marker = 'if (query.has("watch"))';
          assert.equal(source.split(marker).length, 2, "预览入口已变");
          assert(!source.includes('"discard"'), "入口已支持弃牌，请撤下测试补帧");
          preview = true;
          return source.replace(marker, `${discard}\n${marker}`);
        },
      },
      vue(),
    ],
  });
  assert.ok(preview && !Array.isArray(built));
  const assets = new Map();
  const art = new Map();
  let table = false;
  for (const item of built.output) {
    const key = `/${item.fileName}`;
    const data = Buffer.from(item.type === "chunk" ? item.code : item.source);
    if (item.type === "chunk") {
      for (const file of Object.keys(item.modules)) {
        const path = file.replaceAll("\\", "/");
        if (path.endsWith("/src/fenghuo/FenghuoTable.vue")) table = true;
        assert.ok(
          !/\/(?:socket.io-client|apps\/server|apps\/web\/src\/(?:main|live)\.ts)(?:\/|$)/u.test(
            path,
          ),
        );
        if (path.includes("/games/fenghuo-sanguo/"))
          assert.match(path, /\/dist\/catalog\.js$/u, "页面引入非图鉴玩法模块");
      }
    }
    if (key.endsWith(".webp")) {
      const id = key.match(/\/([BHCRS]\d\d)-/u)?.[1];
      assert.ok(id && !art.has(id), "美术资源编号缺失或重复");
      assert.ok(
        data.equals(await readFile(join(web, "src/fenghuo/art", `${id}.webp`))),
        `美术与原件不符 ${id}`,
      );
      art.set(id, key);
    }
    assets.set(key, data);
  }
  assert.ok(table && assets.has("/index.html"));
  assert.equal(art.size, 101);
  report.artwork = art.size;
  report.bundleSha256 = hash(
    Array.from(assets, ([key, data]) => `${key} ${hash(data)}`)
      .sort()
      .join("\n"),
  );
  return { assets, art };
}

const mime = {
  html: "text/html; charset=utf-8",
  js: "text/javascript",
  css: "text/css",
  webp: "image/webp",
};
const csp =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none'; base-uri 'none'; form-action 'none'";
async function isolate(context, assets) {
  const fail = (message) => report.failures.push({ step: "页面隔离", message });
  await context.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const data = assets.get(url.pathname);
    if (
      request.method() !== "GET" ||
      url.origin !== origin ||
      !data ||
      (url.search && url.pathname !== "/index.html")
    ) {
      fail(`拒绝非内存请求 ${request.resourceType()}`);
      return route.abort();
    }
    await route.fulfill({
      status: 200,
      body: data,
      contentType: mime[url.pathname.split(".").at(-1)],
      headers: {
        "Content-Security-Policy": csp,
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      },
    });
  });
  await context.routeWebSocket("**/*", async (socket) => {
    fail("拒绝 WebSocket");
    await socket.close();
  });
  const page = await context.newPage();
  context.on("page", () => fail("额外页面"));
  page.on("pageerror", (error) => fail(error.message.slice(0, 160)));
  page.on("requestfailed", (request) => fail(`资源加载失败 ${request.resourceType()}`));
  page.on("console", (event) => {
    if (event.type() === "error") fail(event.text().slice(0, 160));
  });
  page.setDefaultTimeout(5000);
  return page;
}

async function paint(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(
      Array.from(document.images)
        .filter((img) => img.loading !== "lazy")
        .map((img) => img.decode()),
    );
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  });
}

async function shot(page, tag) {
  const file = `${tag}.png`;
  await paint(page);
  const data = await page.screenshot({
    path: join(out, file),
    type: "png",
    scale: "css",
    animations: "disabled",
  });
  const { width, height } = page.viewportSize();
  assert.equal(data.readUInt32BE(16), width);
  assert.equal(data.readUInt32BE(20), height);
  report.screenshots.push({ file, width, height, sha256: hash(data) });
}

// 只测已展示的层。身份和技能本就附着于武将牌，手牌刻意成扇形，分组检查及命中。
function geometry() {
  const issues = [];
  const dialog = document.querySelector("dialog[open]");
  const root = dialog ?? document.querySelector(".fh-table");
  const rect = (el) => el.getBoundingClientRect();
  const list = (selector) =>
    Array.from(root.querySelectorAll(selector)).filter((el) => el.getClientRects().length);
  const name = (el) =>
    el.getAttribute("aria-label") || el.textContent.trim().slice(0, 15) || el.className;
  const box = (el) => {
    const r = rect(el);
    return [r.left, r.top, r.width, r.height].map(Math.round);
  };
  const onscreen = (el) => {
    const r = rect(el);
    return (
      r.width > 0 &&
      r.height > 0 &&
      r.left >= -1 &&
      r.top >= -1 &&
      r.right <= innerWidth + 1 &&
      r.bottom <= innerHeight + 1
    );
  };
  function separate(a, b) {
    const x = rect(a),
      y = rect(b);
    if (
      Math.min(x.right, y.right) - Math.max(x.left, y.left) > 1 &&
      Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top) > 1
    )
      issues.push(`相交 ${name(a)} ${box(a)} / ${name(b)} ${box(b)}`);
  }
  if (
    document.documentElement.scrollWidth > innerWidth + 1 ||
    document.documentElement.scrollHeight > innerHeight + 1
  )
    issues.push("页面溢出");
  const rows = dialog
    ? ["header > *"]
    : [".fh-header > *", ".fh-command-line > *", ".fh-choose footer > *"];
  for (const selector of rows) {
    const row = list(selector);
    for (const [i, el] of row.entries()) {
      if (!onscreen(el)) issues.push(`越界 ${name(el)} ${box(el)}`);
      for (const b of row.slice(i + 1)) separate(el, b);
    }
  }
  const clocks = list("time");
  if (clocks.length !== 1 || !clocks[0].textContent.includes("18") || !onscreen(clocks[0]))
    issues.push("未显示唯一的当前时钟");
  const buttons = dialog
    ? list("header button")
    : list(
        ".fh-header button, .fh-rotate button, .fh-portrait, .fh-identity, .fh-skill, .fh-status, .fh-lock, .fh-candidate, .fh-candidate-details, .fh-command, .fh-expand-hand",
      );
  for (const button of buttons) {
    const r = rect(button);
    if (!onscreen(button)) issues.push(`按钮越界 ${name(button)} ${box(button)}`);
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    if (hit?.closest("button") !== button) issues.push(`中心被挡 ${name(button)} ${box(button)}`);
    if (button.matches(".fh-command,.fh-lock") && (r.width < 43.9 || r.height < 43.9))
      issues.push(`主操作不足 44px ${name(button)} ${box(button)}`);
  }
  if (!dialog) {
    const controls = list(".fh-command-line > *, .fh-commands > p");
    const neighbours = list(
      ".fh-portrait, .fh-skill, .fh-table-card, .fh-piles, .fh-status, .fh-hand",
    );
    for (const c of controls) for (const n of neighbours) separate(c, n);
    for (const el of list(".fh-seat .fh-nameplate b, .fh-life, .fh-slot-label, .fh-commands > p")) {
      if (!onscreen(el)) issues.push(`文字或体力越界 ${name(el)} ${box(el)}`);
    }
    for (const skill of list(".fh-skill")) {
      const seat = skill.closest(".fh-seat");
      for (const neighbour of list(".fh-portrait,.fh-identity")) {
        if (!seat.contains(neighbour)) separate(skill, neighbour);
      }
    }
  }
  return { buttons: buttons.length, clock: clocks.map(box), issues };
}

async function longPress(page, control) {
  await control.scrollIntoViewIfNeeded();
  const point = await control.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const x = Math.round(r.x + r.width / 2),
      y = Math.round(r.y + r.height / 2);
    if (document.elementFromPoint(x, y)?.closest("button") === el) return { x, y };
  });
  assert.ok(point, "长按区域被遮挡");
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
    try {
      await page.locator("dialog[open]").waitFor();
    } finally {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    }
  } finally {
    await cdp.detach();
  }
}

async function suite(page, art, width, height, seats) {
  const mobile = width < 1000;
  const full = width === 1440 || width === 844;
  const sample = full && seats === 8;
  const standard = seats === 5 ? "S01" : "S02";
  const prefix = `${width}x${height}-${seats}p-`;
  const el = (selector) => page.locator(selector);
  const dialog = el("dialog[open]");
  const confirm = el(".fh-command.fh-primary");
  const hand = el(".fh-hand .fh-hand-card");
  const picked = el('.fh-hand .fh-hand-card[aria-pressed="true"]');
  const target = el(".fh-chair-1 .fh-portrait");
  const cancel = page.getByRole("button", { name: "取消", exact: true });
  const press = (button) => (mobile ? button.tap() : button.click());
  let step;
  async function noWrite() {
    assert.equal(await el("#app").getAttribute("data-count"), null, "操作意外提交");
  }
  async function open(options = {}) {
    const query = new URLSearchParams({ seats: String(seats), ...options });
    const response = await page.goto(`${origin}/index.html?${query}`, { waitUntil: "load" });
    assert.equal(response?.status(), 200);
    await el(".fh-layout").waitFor();
    await paint(page);
    await noWrite();
    const scene = options.scene ?? standard;
    assert.equal(await el(".fh-scenery").getAttribute("src"), art.get(scene));
    assert.equal(await el(".fh-scene b").innerText(), scenes[scene]);
    assert.equal(
      await el(".fh-header strong").innerText(),
      seats === 5 ? "五人身份局" : "八人身份局",
    );
    if (options.stage === "choose") return;
    const watch = !!options.watch;
    const labels = await el(".fh-seat .fh-identity").allInnerTexts();
    assert.equal(labels.length, seats);
    assert.equal(labels.filter((t) => t === "主公").length, 1);
    assert.equal(labels.filter((t) => t === "?").length, seats - (watch ? 1 : 2));
    assert.equal(labels.at(-1), watch ? "?" : "我 · 忠臣");
    assert.equal(await el('.fh-portrait[aria-label*="身份未知"]').count(), seats - (watch ? 1 : 2));
    assert.equal(await el(".fh-slot").count(), 4);
    assert.equal(await hand.count(), watch ? 0 : options.stress ? 21 : 6);
    assert.equal(await el(".fh-clock time").getAttribute("aria-label"), "剩余18秒");
  }
  async function check(tag, capture = false) {
    await paint(page);
    const measured = await page.evaluate(geometry);
    step.scans.push({ tag, buttons: measured.buttons, clock: measured.clock });
    if (measured.issues.length)
      report.failures.push({ step: step.name, tag, issues: measured.issues });
    if (capture || measured.issues.length) await shot(page, `${step.name}-${tag}`);
  }
  async function close() {
    if (mobile) await press(dialog.locator(".fh-sheet-close"));
    else await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await noWrite();
  }
  async function submit(button, type, key, cards = [], targets = []) {
    await noWrite();
    assert.ok(await button.isEnabled(), "确认按钮不可用");
    await press(button);
    assert.ok(await button.isDisabled(), "未在首笔提交后锁定");
    const r = await button.boundingBox();
    assert.ok(r);
    const input = mobile ? page.touchscreen : page.mouse;
    const point = [r.x + r.width / 2, r.y + r.height / 2];
    if (mobile) await input.tap(...point);
    else await input.click(...point);
    assert.equal(await el("#app").getAttribute("data-count"), "1", "重复提交");
    assert.deepEqual(JSON.parse(await el("#app").getAttribute("data-action")), {
      type,
      key,
      cards,
      targets,
    });
    step.action = type;
  }
  async function run(name, test) {
    step = { name: prefix + name, scans: [] };
    report.checks.push(step);
    try {
      await test();
      if (!step.action) await noWrite();
      step.passed = !report.failures.some((f) => f.step === step.name);
    } catch (error) {
      step.passed = false;
      report.failures.push({ step: step.name, message: String(error.message).slice(0, 420) });
      await shot(page, `${step.name}-failed`).catch(() => {});
    } finally {
      if (page.viewportSize().width !== width) await page.setViewportSize({ width, height });
    }
  }
  for (const scene of full ? Object.keys(scenes) : [standard]) {
    await run(scene, async () => {
      await open(scene === standard ? {} : { scene });
      await check("table", true);
    });
  }

  await run("play", async () => {
    await open();
    assert.ok(await confirm.isDisabled());
    assert.equal(await hand.first().getAttribute("aria-label"), "1 · 杀 ♠7");
    if (mobile) await longPress(page, hand.first());
    else {
      await hand.first().hover();
      await el('.fh-side-details img[alt="普通杀"]').waitFor();
      await hand.first().press("Shift+F10");
    }
    await dialog.locator('img[alt="普通杀"]').waitFor();
    await check("detail", sample);
    await close();
    assert.equal(await picked.count(), 0);
    await press(el(".fh-status").first());
    await dialog.getByText("当前状态", { exact: true }).waitFor();
    assert.equal(await dialog.locator(".fh-figures b").innerText(), "身份未知");
    await close();
    await press(hand.first());
    assert.equal(await picked.count(), 1);
    assert.ok(await confirm.isDisabled());
    await press(target);
    assert.equal(await target.getAttribute("aria-pressed"), "true");
    await check("aim", sample);
    await press(cancel);
    assert.equal(await picked.count(), 0);
    assert.ok(await confirm.isDisabled());
    await press(hand.first());
    await press(target);
    if (mobile) {
      await page.setViewportSize({ width: height, height: width });
      await el(".fh-rotate").waitFor();
      assert.equal(await el(".fh-rotate time").innerText(), "18 秒");
      assert.equal(await el(".fh-command:visible").count(), 0);
      await check("portrait", sample);
      await page.setViewportSize({ width, height });
      await el(".fh-command-line").waitFor();
      assert.equal(await picked.count(), 1);
      assert.equal(await target.getAttribute("aria-pressed"), "true");
    }
    await press(el(".fh-home .fh-identity"));
    await dialog.waitFor();
    assert.equal(await dialog.locator(".fh-figures b").innerText(), "忠臣");
    await close();
    assert.equal(await target.getAttribute("aria-pressed"), "true");
    await submit(confirm, "play", "杀", ["a"], [1]);
  });

  await run("choose", async () => {
    await open({ stage: "choose" });
    const heroes = el(".fh-candidate");
    const lock = el(".fh-lock");
    assert.equal(await heroes.count(), 5);
    assert.equal(await el(".fh-mission h2").innerText(), "我 · 忠臣");
    assert.ok(await lock.isDisabled());
    await press(el(".fh-candidate-details").first());
    await dialog.locator('img[alt="关羽"]').waitFor();
    await close();
    await press(heroes.first());
    assert.equal(await heroes.first().getAttribute("aria-pressed"), "true");
    await check("hero", sample);
    await submit(lock, "choose", "关羽");
  });
  await run("respond", async () => {
    await open({ stage: "respond" });
    assert.equal(await el(".fh-command.fh-stop").innerText(), "放弃");
    await press(hand.nth(1));
    assert.equal(await confirm.innerText(), "确认响应");
    await check("dodge", sample);
    await submit(confirm, "respond", "闪", ["b"]);
  });
  await run("discard", async () => {
    await open({ stage: "discard" });
    await press(hand.first());
    assert.ok(await confirm.isDisabled());
    await press(hand.nth(1));
    assert.equal(await picked.count(), 2);
    assert.equal(await confirm.innerText(), "确认弃牌");
    await check("two", sample);
    await submit(confirm, "discard", "弃牌", ["a", "b"]);
  });
  await run("watch", async () => {
    await open({ watch: "1" });
    assert.equal(await el(".fh-watch strong").innerText(), "观战");
    assert.equal(
      await el(".fh-hand,.fh-command,.fh-usable,.fh-expand-hand,.fh-candidate").count(),
      0,
    );
    assert.doesNotMatch(await el(".fh-layout").innerText(), /我 · |忠臣|反贼|内奸/u);
    await check("public", sample);
    await press(el(".fh-home .fh-identity"));
    await dialog.waitFor();
    assert.equal(await dialog.locator(".fh-figures b").innerText(), "身份未知");
    await close();
  });
  await run("stress", async () => {
    await open({ stress: "1" });
    assert.equal(await el(".fh-lord .fh-high-hp b").innerText(), "8/9");
    assert.equal(await el(".fh-chair-1 .fh-nameplate b").innerText(), "颜良文丑");
    await check("wide", sample);
    await press(el(".fh-excess"));
    const expanded = dialog.locator(".fh-hand-card");
    await expanded.last().waitFor();
    assert.equal(await expanded.count(), 21);
    await expanded.last().scrollIntoViewIfNeeded();
    await check("expanded", sample);
    await press(expanded.first());
    await dialog.waitFor({ state: "detached" });
    assert.equal(await picked.count(), 1);
    await press(cancel);
    assert.equal(await picked.count(), 0);
  });
  if (!full) return;
  await run("skill", async () => {
    await open();
    await press(el(".fh-home .fh-usable"));
    await press(hand.nth(1));
    await press(el(`.fh-chair-${seats - 1} .fh-portrait`));
    await check("alternate");
    await submit(confirm, "skill", "龙胆 · 杀", ["b"], [seats - 1]);
  });
  await run("catalog", async () => {
    await open();
    await press(el(".fh-header .fh-book"));
    const list = dialog.locator(".fh-entry");
    await list.first().waitFor();
    assert.equal(await list.count(), 48);
    const search = dialog.getByRole("searchbox");
    await search.fill("龙胆");
    assert.equal(await list.count(), 1);
    await press(list.first());
    await dialog.locator('img[alt="赵云"]').waitFor();
    await check("general", sample);
    await press(dialog.getByRole("button", { name: /返回/u }));
    await press(dialog.getByRole("button", { name: "卡牌", exact: true }));
    assert.equal(await list.count(), 43);
    await close();
  });
  console.log(
    prefix,
    "完成",
    report.checks.filter((item) => item.name.startsWith(prefix) && item.passed).length,
    "组通过",
  );
}

// 对照单独牌桌，额外装配现有大厅宿主及房间聊天，用同一组禁止联网的浏览器规则。
async function clubSuite(browser) {
  const built = await build({
    root: web,
    configFile: false,
    envFile: false,
    publicDir: false,
    logLevel: "error",
    build: { write: false, assetsInlineLimit: 0 },
    plugins: [
      {
        name: "fenghuo-club",
        transformIndexHtml: {
          order: "pre",
          handler(html) {
            return html.replace("/src/main.ts", "/test/fenghuo-club.ts");
          },
        },
      },
      tailwind(),
      vue(),
    ],
  });
  assert.ok(!Array.isArray(built));
  const files = new Map(
    built.output.map((o) => [`/${o.fileName}`, o.type === "chunk" ? o.code : o.source]),
  );
  for (const [width, height, seats] of [
    [844, 390, 8],
    [1440, 900, 5],
    [568, 320, 8],
    [667, 375, 5],
    [1024, 768, 8],
  ]) {
    const size = { width, height };
    const context = await browser.newContext({
      viewport: size,
      screen: size,
      hasTouch: width < 1100,
      isMobile: width < 1100,
      locale: "zh-CN",
      acceptDownloads: false,
      serviceWorkers: "block",
      reducedMotion: "reduce",
    });
    const name = `${width}x${height}-${seats}p-club`;
    const step = { name, passed: false };
    report.checks.push(step);
    try {
      const page = await isolate(context, files);
      await page.goto(`${origin}/index.html?seats=${seats}`);
      const rect = async (selector) => {
        const box = await page.locator(selector).first().boundingBox();
        assert.ok(box && box.width > 0 && box.height > 0, `未显示 ${selector}`);
        return box;
      };
      await page.locator(".social-launch").waitFor();
      await page.locator(".fh-header .fh-book").waitFor();
      await paint(page);
      const album = await rect(".fh-header .fh-book");
      const talk = await rect(".social-launch");
      assert.ok(album.x + album.width <= talk.x, "聊天键遮挡图鉴");
      assert.ok(talk.y + talk.height <= (await rect(".fh-battle")).y, "聊天键遮挡首排武将");
      await shot(page, name);
      await page.locator(".social-launch").click();
      await page.locator(".social-pane textarea").waitFor();
      await paint(page);
      const pane = await rect(".social-pane");
      for (const selector of [
        ".fh-layout",
        ".fh-header .fh-book",
        ".fh-clock",
        ".fh-hand-list",
        ".fh-home .fh-abilities",
      ]) {
        const r = await rect(selector);
        assert.ok(r.x >= 0 && r.x + r.width <= pane.x + 1, `聊天遮挡 ${selector}`);
      }
      await shot(page, `${name}-chat`);
      step.passed = true;
    } finally {
      await context.close();
    }
  }
}

const { assets, art } = await bundle();
if (process.argv.includes("--build-only")) {
  console.log("内存构建完成，原图", report.artwork, "份，摘要", report.bundleSha256);
} else {
  assert.ok(process.env.CHROMIUM_PATH, "请指定隔离环境的系统 Chromium");
  await mkdir(out, { recursive: true });
  let browser;
  try {
    browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH,
      headless: true,
      args: ["--disable-dev-shm-usage", "--disable-background-networking"],
    });
    report.browser = browser.version();
    for (const [width, height] of [
      [1440, 900],
      [844, 390],
      [1920, 1080],
      [667, 375],
    ]) {
      const mobile = width < 1000;
      for (const seats of [5, 8]) {
        const size = { width, height };
        const context = await browser.newContext({
          viewport: size,
          screen: size,
          hasTouch: mobile,
          isMobile: mobile,
          deviceScaleFactor: 1,
          locale: "zh-CN",
          acceptDownloads: false,
          serviceWorkers: "block",
          reducedMotion: "reduce",
        });
        try {
          const page = await isolate(context, assets);
          await suite(page, art, width, height, seats);
        } finally {
          await context.close();
        }
      }
    }
    assert.equal(report.checks.length, 80);
    assert.equal(report.failures.length, 0, "存在未通过项，见 summary.json");
    assert.ok(report.checks.every((item) => item.passed));
    assert.equal(report.screenshots.length, 43);
    await clubSuite(browser);
    assert.equal(report.checks.length, 85);
    assert.equal(report.screenshots.length, 53);
    assert.equal(report.failures.length, 0);
    assert.ok(report.checks.every((item) => item.passed));
  } catch (error) {
    report.error = String(error.message).slice(0, 420);
    console.error(report.error, report.failures.slice(0, 3));
    process.exitCode = 1;
  } finally {
    await browser?.close();
    report.passed = report.checks.filter((item) => item.passed).length;
    const data = `${JSON.stringify(report, null, 2)}\n`;
    await writeFile(join(out, "summary.json"), data);
    console.log(
      "通过",
      report.passed,
      "/",
      report.checks.length,
      "截图",
      report.screenshots.length,
      "摘要",
      hash(data),
      out,
    );
  }
}

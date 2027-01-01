import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { chromium } from "@playwright/test";
import { build, preview } from "vite";
import { viewports } from "./fixtures.ts";

// 仅分析已构建的本地 Web。重建到内存核对输入模块及实际产物，避免误测旧目录。
const root = resolve("apps/web");
for (const flag of process.argv.slice(2))
  assert.ok(["--four", "--six", "--chromium", "--web-only"].includes(flag), "未知 Web 检查参数");
const four = process.argv.includes("--four");
const six = process.argv.includes("--six");
assert.ok(!(four && six), "一次只能验证一个网页入口");
const catalog = six ? "six" : four ? "four" : null;
const localSix = six && process.env.NODE_ENV === "test";
const official = six && !localSix;
const label = official
  ? "六款正式网页"
  : localSix
    ? "六款本机验收"
    : four
      ? "四桌本机验收"
      : "默认网页";
const site = process.env.ODYSSEIA_ORIGIN || "https://games.example.invalid";
const dist = resolve(
  root,
  catalog ? `.cache/${localSix ? "six-qa" : catalog}-client/dist` : "dist",
);
const files = readdirSync(dist, { recursive: true, withFileTypes: true });
const actual = files
  .filter((f) => f.isFile())
  .map((f) => resolve(f.parentPath, f.name))
  .sort();
const result = await build({
  configFile: catalog ? "vite.four.config.mjs" : undefined,
  ...(six ? { mode: "six" } : {}),
  envDir: false,
  logLevel: "silent",
  build: { write: false },
});
const outputs = [result].flat().flatMap((r) => r.output);
if (official) {
  const text = readFileSync(resolve("docs/licenses/browser.txt"));
  assert.ok(text.length > 0);
  outputs.push({ type: "asset", fileName: "THIRD_PARTY_NOTICES.txt", source: text });
}
const filesByPath = new Map();
assert.deepEqual(
  actual,
  outputs.map((x) => resolve(dist, x.fileName)).sort(),
  `${label}目录有残留或缺失文件`,
);
const markers = [
  /sailboat|sample-label|Sample\.vue|test\/sample|本机演示|选择隔离授权结果|雾港的旅人|允许授权|调试面板|模拟身份/i,
  /sample-csrf|offline_sample_locator|fixture-only|旅人Long昵称|雾港巡航员_测试昵称|独立装配验证|900719925474099[357]/,
  /DISCORD_(?:CLIENT_SECRET|BOT_TOKEN)|SESSION_SECRET|LOCAL_(?:PG|REDIS)_PASSWORD|client_secret|access_token|refresh_token|-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];
const modules = new Set();
const artwork = new Map([["xiangqi-v2-pines", "xiangqi-v2-pines.svg"]]);
if (six) {
  for (const name of ["cards", "harbor", "portraits"]) artwork.set(name, `fog-harbor/${name}.svg`);
}
for (const file of outputs) {
  const bytes = readFileSync(resolve(dist, file.fileName));
  assert.ok(
    bytes.equals(Buffer.from(file.type === "chunk" ? file.code : file.source)),
    file.fileName,
  );
  if (official)
    filesByPath.set(
      file.fileName === "index.html" ? "/" : `/${file.fileName}`,
      resolve(dist, file.fileName),
    );
  // 仅接受本入口声明的同版原图，防止把其他来源或错误版本的 SVG 一并放行。
  if (file.type === "asset" && file.fileName.endsWith(".svg")) {
    const key = /^assets\/([\w-]+)-[\w-]{8}\.svg$/.exec(file.fileName)?.[1];
    const source = artwork.get(key);
    assert.ok(source, `非本入口图案或图案重复 ${file.fileName}`);
    assert.ok(
      bytes.equals(readFileSync(resolve(root, "src", source))),
      `图案与同版原图不符 ${key}`,
    );
    artwork.delete(key);
  } else {
    if (file.fileName !== "THIRD_PARTY_NOTICES.txt")
      assert.match(file.fileName, /^(?:index\.html|assets\/[\w-]+\.(?:js|css|webp))$/);
  }
  if (file.type === "chunk")
    for (const id of file.moduleIds) modules.add(relative(process.cwd(), id).replaceAll("\\", "/"));
  if (!file.fileName.endsWith(".webp")) {
    const source = bytes.toString();
    for (const [i, rule] of markers.entries())
      assert.ok(!rule.test(source), `${file.fileName} 命中排除规则 ${i + 1}`);
  }
}
if (catalog) {
  const js = outputs
    .filter((file) => file.type === "chunk")
    .map((file) => file.code)
    .join("\n")
    .replaceAll("\\", "");
  if (official && process.env.ODYSSEIA_SOURCE_URL) {
    assert.ok(js.includes(process.env.ODYSSEIA_SOURCE_URL));
    assert.ok(js.includes(process.env.ODYSSEIA_REVISION));
  }
  assert.equal(js.includes(site), official, `${label}与交付来源不符`);
  assert.equal(js.includes("127.0.0.1"), !official, `${label}回环入口检查失败`);
}
const hasWebModule = (file) => [...modules].some((id) => id.endsWith(`apps/web/src/${file}`));
assert.ok(hasWebModule(catalog ? "launch-main.ts" : "main.ts"));
for (const file of [
  "six-main.ts",
  "party/PartyTable.vue",
  "party/PartyOutcome.vue",
  "FuseWorkshop.vue",
  "fog-harbor/FogHarbor.vue",
])
  assert.equal(hasWebModule(file), six, `游戏目录与实际打包模块不符 ${file}`);
if (catalog) {
  assert.ok(!hasWebModule("main.ts"));
  assert.equal(artwork.size, 0, `${label}缺少原图`);
  for (const file of [
    "GameTable.ts",
    "DoudizhuTable.vue",
    "MahjongTable.vue",
    "XiangqiTable.vue",
    "FreeTableRoom.vue",
    "LiveClub.vue",
    "live.ts",
    "WatchTable.vue",
  ])
    assert.ok(hasWebModule(file), `${label}缺少 ${file}`);
}
assert.ok([...modules].some((id) => id.endsWith("apps/web/src/gateway.ts")));
for (const id of modules) {
  assert.ok(
    !/\/(?:tests?|__tests__|fixtures?|apps\/(?:bot|server)|packages\/(?:database|auth))\//i.test(
      `/${id}`,
    ),
    "发现测试或服务端模块",
  );
}
console.log(
  `${label}文件逐字节一致，模块来源与已知测试标记通过`,
  outputs.map((x) => x.fileName),
);

// Bot 的离线预览是单独的构建文件。防止发布入口错误地加载预览或测试身份。
for (const dir of process.argv.includes("--web-only")
  ? []
  : ["apps/server/dist", "packages/auth/dist", "apps/bot/dist"]) {
  for (const name of readdirSync(dir).filter((n) => n.endsWith(".js"))) {
    const js = readFileSync(resolve(dir, name), "utf8");
    if (dir === "apps/bot/dist" && name === "preview.js") {
      console.log("单独的 Bot 离线预览存在，发布时需排除", name);
      continue;
    }
    assert.ok(
      !/(?:offline_sample_locator|fixture-only|独立装配验证|900719925474099[357]|sample-csrf|雾港的旅人|选择隔离授权结果|\/preview\.js|\/test\/)/.test(
        js,
      ),
      name,
    );
  }
}
// 正式六款在全新上下文按原站地址逐个提供已核字节，不启动站点、不向实际站点发请求。
const server = official
  ? undefined
  : await preview({
      configFile: false,
      envDir: false,
      root: catalog ? resolve(dist, "..") : root,
      preview: { host: "127.0.0.1", port: 0, strictPort: true },
    });
const origin = server ? new URL(server.resolvedUrls.local[0]).origin : site;
async function inspect(browser, width, height) {
  const touch = width < 1000;
  const context = await browser.newContext({
    viewport: { width, height },
    isMobile: touch,
    hasTouch: touch,
    serviceWorkers: "block",
    storageState: { cookies: [], origins: [] },
  });
  let sessions = 0,
    unexpected = 0;
  try {
    await context.routeWebSocket("**/*", (ws) => {
      unexpected++;
      return ws.close();
    });
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin === origin) {
        if (url.pathname === "/api/v1/session" && route.request().method() === "GET") {
          sessions++;
          return route.fulfill({
            status: 401,
            json: {
              version: 1,
              ok: false,
              requestId: "qa",
              error: { status: 401, code: "UNAUTHORIZED", message: "请先登录" },
            },
          });
        }
        if (official) {
          const file = filesByPath.get(url.pathname);
          if (file && route.request().method() === "GET") return route.fulfill({ path: file });
        } else if (!url.pathname.startsWith("/api/")) return route.continue();
      }
      unexpected++;
      return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    page.on("pageerror", () => unexpected++);
    await page.goto(`${origin}/?debug=1&demo=1#fixture`);
    await page.getByRole("heading", { name: "欢迎入席" }).waitFor();
    assert.ok(page.url() === `${origin}/`);
    assert.equal(await page.locator(".game-brand").textContent(), "Odysseia Games");
    if (official && process.env.ODYSSEIA_SOURCE_URL) {
      const link = page.getByRole("link", { name: /本版本源码/ });
      assert.ok(await link.isVisible());
      assert.equal(await link.getAttribute("href"), process.env.ODYSSEIA_SOURCE_URL);
      assert.ok((await link.textContent()).includes(process.env.ODYSSEIA_REVISION.slice(0, 8)));
      assert.equal(
        await page.getByRole("link", { name: "第三方声明" }).getAttribute("href"),
        "/THIRD_PARTY_NOTICES.txt",
      );
    }
    assert.equal(await page.locator(".game-brand > *, .sample-label, bdi").count(), 0);
    assert.equal(await page.locator('link[rel="icon"]').getAttribute("href"), "data:,");
    assert.equal(await page.getByRole("button", { name: /调试|模拟|允许授权/ }).count(), 0);
    const button = (name) => page.getByRole("button", { name, exact: true });
    const baseline = await button("使用 Discord 登录").evaluate((el) =>
      Number.parseFloat(getComputedStyle(el).fontSize),
    );
    await page.addStyleTag({ content: ":root{font-size:150% !important}" });
    const after = await button("使用 Discord 登录").evaluate((el) =>
      Number.parseFloat(getComputedStyle(el).fontSize),
    );
    assert.ok(after >= baseline * 1.49, "字体没有按预期放大");
    assert.ok(
      await page.evaluate(() => {
        const brand = document.querySelector(".game-brand").getBoundingClientRect();
        const actions = document.querySelector(".mast > div").getBoundingClientRect();
        return (
          document.documentElement.scrollWidth <= innerWidth + 1 &&
          brand.right <= actions.left &&
          actions.right <= innerWidth + 1
        );
      }),
      "品牌或工具栏溢出",
    );
    const external = button("在外部浏览器打开");
    if (touch) await external.tap();
    else {
      for (
        let i = 0;
        i < 12 && !(await external.evaluate((el) => el === document.activeElement));
        i++
      )
        await page.keyboard.press("Tab");
      assert.ok(await external.evaluate((el) => el === document.activeElement));
      await page.keyboard.press("Enter");
    }
    assert.ok((await page.getByLabel("安全首页地址").inputValue()) === `${origin}/`);
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    assert.equal(sessions, 1);
    assert.equal(unexpected, 0);
    console.log(label, width, height, "纯文字品牌、未登录入口、150% 字体和外开通过");
  } finally {
    await context.close();
  }
}
const failures = [];
try {
  for (const channel of process.argv.includes("--chromium") ? [undefined] : ["chrome", "msedge"]) {
    const browser = await chromium.launch({
      channel,
      ...(official
        ? {
            args: [
              "--disable-background-networking",
              "--disable-quic",
              "--host-resolver-rules=MAP * ~NOTFOUND",
            ],
          }
        : {}),
    });
    try {
      console.log(channel ?? "Chromium", browser.version());
      let passed = 0;
      for (const [width, height] of viewports) {
        try {
          await inspect(browser, width, height);
          passed++;
        } catch (error) {
          failures.push([
            channel ?? "Chromium",
            width,
            height,
            error.stack?.match(/release\.mjs:\d+:\d+/)?.[0],
          ]);
        }
      }
      console.log(label, passed, "项通过");
    } finally {
      await browser.close();
    }
  }
} finally {
  await server?.close();
}
assert.deepEqual(failures, [], `${label}视口失败`);

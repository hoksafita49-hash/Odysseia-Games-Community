// V2-R3 真实引擎投影的隔离浏览器验证入口。
// Node 24 直接读取测试侧 TypeScript 投影，浏览器只加载展示组件。
// 单页四玩法运行 node apps/web/test/state-browser.mjs
// 同桌双页记牌器运行 node apps/web/test/state-browser.mjs --pair
// 定向运行：node apps/web/test/state-browser.mjs d1 m1
// 使用已安装的 Chromium：WEB_BROWSER=chromium，默认 chrome。

import { strict as assert } from "node:assert";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { chromium } from "@playwright/test";
import { build } from "vite";

const root = fileURLToPath(new URL("../", import.meta.url));
const origin = "https://odysseia-state.invalid";
const args = process.argv.slice(2);
const pair = args.includes("--pair");
const games = pair ? ["d1", "m1", "m2"] : ["d1", "x1", "m1", "m2"];
const requested = args.filter((arg) => arg !== "--pair");
const selected = requested.length ? [...new Set(requested)] : games;

for (const game of selected) {
  if (!games.includes(game)) {
    throw Error(`当前模式仅允许 ${games.join("、")}`);
  }
}

const viewports = [
  { width: 1440, height: 900, mobile: false },
  { width: 390, height: 844, mobile: true },
];

async function pairFrames(game) {
  const source = await import(`./state-${game}.ts`);
  const make = source[`${game}Pair`];
  assert.equal(typeof make, "function", "缺少双席投影入口");
  const views = await make();
  assert.ok(Array.isArray(views) && views.length === 2, "需要两份投影");
  const [a, b] = views;
  assert.ok(typeof a.gameId === "string" && a.gameId.trim() && a.gameId === b.gameId);
  const minimum = game === "d1" ? 0 : 1;
  assert.ok(Number.isSafeInteger(a.version) && a.version >= minimum && a.version === b.version);
  for (const v of views) {
    const seat = v.viewerSeat;
    assert.ok(Number.isInteger(seat) && seat >= 0 && seat < (game === "d1" ? 3 : 4));
    if (game === "d1") assert.equal(v.self?.seat, seat);
    else assert.ok(v.mine && v.variant === (game === "m1" ? "大众麻将" : "四川麻将"));
  }
  assert.notEqual(a.viewerSeat, b.viewerSeat);
  assert.deepEqual(a.counts, b.counts, "双席公开手牌数不一致");
  assert.equal(a.seconds, b.seconds, "双席剩余时长不一致");
  // 仅在独立上下文中区分左右页，不使用局号、席位或身份生成偏好键。
  return [
    { ...a, preferenceKey: "isolated-left" },
    { ...b, preferenceKey: "isolated-right" },
  ];
}

// 各模块独立导入自己的轨迹。
// 外层另取确定性参考投影，拒绝误传完整状态、轨迹及附加私有字段。
async function referenceFrames(game) {
  switch (game) {
    case "d1": {
      const { d1Frames, d1SpectatorFrames, d1Straight } = await import("./state-d1.ts");
      return [...d1Frames(), ...d1SpectatorFrames(), d1Straight()];
    }
    case "x1": {
      const { x1Frames } = await import("./state-x1.ts");
      return x1Frames();
    }
    case "m1": {
      const { m1Frames } = await import("./state-m1.ts");
      return m1Frames();
    }
    case "m2": {
      const { m2Frames } = await import("./state-m2.ts");
      return m2Frames();
    }
    default:
      throw Error("未知玩法");
  }
}

async function compile() {
  const output = await build({
    configFile: join(root, "../../vite.config.ts"),
    envFile: false,
    build: {
      write: false,
      sourcemap: false,
      emptyOutDir: false,
    },
    plugins: [
      {
        name: "isolated-state-browser",
        transformIndexHtml: {
          order: "pre",
          handler(html) {
            const entry = "/src/main.ts";
            assert.equal(html.split(entry).length, 2, "生产入口定位失败");
            return html.replace(entry, "/test/state-browser-page.ts");
          },
        },
      },
    ],
  });

  assert.ok(!Array.isArray(output) && "output" in output, "预期单份内存构建");
  const assets = new Map();

  for (const asset of output.output) {
    if (asset.type === "chunk") {
      for (const id of Object.keys(asset.modules)) {
        const path = id.replaceAll("\\", "/");
        assert.ok(
          !/\/games\/(?:doudizhu|xiangqi|mahjong)\//u.test(path) &&
            !/\/@odysseia\/(?:doudizhu|xiangqi|mahjong)\//u.test(path) &&
            !/\/test\/state-(?:d1|x1|m1|m2)\.ts(?:\?|$)/u.test(path) &&
            !/\/test\/(?:visual-traces\.ts|TableDemo\.vue)(?:\?|$)/u.test(path) &&
            !/\/apps\/web\/src\/main\.ts(?:\?|$)/u.test(path),
          "浏览器产物引入了引擎、轨迹或生产入口",
        );
      }
    }

    const path = `/${asset.fileName}`;
    assert.ok(!assets.has(path), "内存资源路径重复");
    assets.set(path, asset.type === "chunk" ? asset.code : asset.source);
  }

  assert.ok(assets.has("/index.html"), "缺少隔离页面入口");
  return assets;
}

function contentType(path) {
  if (path.endsWith(".html")) return "text/html; charset=utf-8";
  if (path.endsWith(".js") || path.endsWith(".mjs")) return "text/javascript";
  if (path.endsWith(".css")) return "text/css";
  if (path.endsWith(".svg")) return "image/svg+xml";
  if (path.endsWith(".png")) return "image/png";
  if (path.endsWith(".webp")) return "image/webp";
  if (path.endsWith(".woff2")) return "font/woff2";
  return "application/octet-stream";
}

const policy = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

async function verify(browser, assets, dir, game, frames, check, viewport) {
  const { width, height, mobile } = viewport;
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 1,
    isMobile: mobile,
    hasTouch: mobile,
    locale: "zh-CN",
    serviceWorkers: "block",
    acceptDownloads: false,
  });

  const pages = [];
  let shown = 0;
  let blocked = 0;
  let errors = 0;
  let unexpectedPages = 0;
  const screenshots = [];

  function healthy() {
    assert.equal(blocked, 0, "出现未获允许的资源或连接请求");
    assert.equal(errors, 0, "隔离页面发生脚本或资源错误");
    assert.equal(unexpectedPages, 0, "隔离页面意外打开了新页面");
  }

  async function prepareContext() {
    await context.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const body = assets.get(url.pathname);

      if (request.method() !== "GET" || url.origin !== origin || url.search || body === undefined) {
        blocked++;
        await route.abort("blockedbyclient");
        return;
      }

      await route.fulfill({
        status: 200,
        contentType: contentType(url.pathname),
        body: typeof body === "string" ? body : Buffer.from(body),
        headers: {
          "Cache-Control": "no-store",
          "Content-Security-Policy": policy,
          "Referrer-Policy": "no-referrer",
          "X-Content-Type-Options": "nosniff",
        },
      });
    });

    await context.routeWebSocket("**/*", async (socket) => {
      blocked++;
      await socket.close();
    });

    // 先创建预期空白页，任何页面脚本执行前就开始监测额外页面。
    pages.push(await context.newPage());
    if (pair) pages.push(await context.newPage());

    context.on("page", () => {
      unexpectedPages++;
    });
  }

  async function attach(p, permitted, side = "") {
    const commands = [];
    if (side) await p.bringToFront();
    p.on("pageerror", () => {
      errors++;
    });
    p.on("console", (message) => {
      if (message.type() === "error") errors++;
    });
    p.on("requestfailed", () => {
      errors++;
    });

    p.setDefaultTimeout(5000);
    p.setDefaultNavigationTimeout(10000);

    const response = await p.goto(`${origin}/index.html`, {
      waitUntil: "load",
    });
    assert.equal(response?.status(), 200, "隔离入口加载失败");

    await p.waitForFunction(() => typeof window.__odState?.show === "function");
    healthy();

    async function show(view) {
      assert.ok(
        view !== null && typeof view === "object" && !Array.isArray(view),
        "show 只允许接收一帧投影",
      );

      const authorized = permitted.find((frame) => isDeepStrictEqual(frame, view));
      assert.ok(authorized, "输入不是本玩法已授权的隔离投影");

      // 仅传参考集合中匹配的一帧，不传全部轨迹或驱动对象。
      await p.evaluate(
        async (frame) => {
          await window.__odState.show(frame);
        },
        { game, view: authorized },
      );

      shown++;
      await p.locator("#app .surface").waitFor({ state: "visible" });
      assert.equal(await p.locator("#app .surface").count(), 1, "牌桌实例数量异常");

      const geometry = await p.evaluate(() => {
        const table = document.querySelector("#app .surface");
        const rect = table?.getBoundingClientRect();
        return {
          width: rect?.width ?? 0,
          height: rect?.height ?? 0,
          overflow: document.documentElement.scrollWidth - innerWidth,
        };
      });

      assert.ok(geometry.width > 0 && geometry.height > 0, "牌桌没有有效尺寸");
      assert.ok(geometry.overflow <= 1, "页面出现横向溢出");
      healthy();
    }

    // 浏览器仅临时保留尚未取出的提交。累计对照保存在 Node 内存中。
    async function writes() {
      const batch = await p.evaluate(() => window.__odState.drain());
      assert.ok(Array.isArray(batch), "提交记录格式错误");

      for (const command of batch) {
        assert.ok(
          command !== null && typeof command === "object" && !Array.isArray(command),
          "提交首参必须是命令对象",
        );
        commands.push(command);
      }

      healthy();
      return structuredClone(commands);
    }

    async function shot(tag) {
      assert.ok(shown > 0, "截图前尚未提供投影");
      assert.ok(
        typeof tag === "string" && /^[\p{L}\p{N}_-]{1,64}$/u.test(tag),
        "截图标签仅允许简短场景名",
      );

      const number = String(screenshots.length + 1).padStart(2, "0");
      const name = `隔离投影-${game}-${width}x${height}-${side}${number}-${tag}.png`;

      healthy();
      await p.screenshot({
        path: join(dir, name),
        type: "png",
        fullPage: false,
        scale: "css",
      });
      healthy();

      screenshots.push(name);
      return name;
    }

    if (side) {
      await show(permitted[0]);
      return { page: p, mobile, writes, shot };
    }

    await check({ page: p, mobile, show, writes, shot });
    assert.ok(shown > 0, "模块未展示任何真实投影");

    // 各玩法已核最后一笔。截图或控件清理期间新增的提交也必须令本组失败。
    assert.equal(
      (await p.evaluate(() => window.__odState.drain())).length,
      0,
      "末次对账后出现额外提交",
    );
    healthy();
    return commands.length;
  }

  try {
    await prepareContext();
    let submissions = 0;
    if (pair) {
      const left = await attach(pages[0], [frames[0]], "left-");
      const right = await attach(pages[1], [frames[1]], "right-");
      await check({ game, left, right });
      assert.equal(shown, 2, "双页必须各自展示一份投影");
      assert.equal(screenshots.length, 4, "每个开关方向均须留存两席截图");
      // 最后一次业务断言之后到达的提交也必须被发现。
      const [a, b] = await Promise.all([left.writes(), right.writes()]);
      assert.equal(a.length, 0, "左页记牌器不得提交游戏动作");
      assert.equal(b.length, 0, "右页记牌器不得提交游戏动作");
      healthy();
    } else {
      submissions = await attach(pages[0], frames);
    }

    return {
      game,
      width,
      height,
      input: mobile ? "模拟触控" : "桌面键盘",
      framesShown: shown,
      submissions,
      screenshots,
      status: "通过",
    };
  } finally {
    try {
      for (const page of pages) if (!page.isClosed()) await page.close();
    } finally {
      await context.close();
    }
  }
}

// 优先核对模块和轨迹。缺少玩法产物时不为该玩法启动浏览器。
const prepared = [];
const results = [];
let failed = false;
for (const game of selected) {
  try {
    if (pair) {
      const { checkPair } = await import("./state-counter-pair.mjs");
      assert.equal(typeof checkPair, "function", "缺少 checkPair 导出");
      prepared.push({ game, frames: await pairFrames(game), check: checkPair });
      continue;
    }
    const { check } = await import(`./state-browser-${game}.mjs`);
    assert.equal(typeof check, "function", "缺少 check 导出");
    const frames = await referenceFrames(game);
    assert.ok(frames.length > 0, "缺少参考投影");
    prepared.push({ game, frames, check });
  } catch (error) {
    failed = true;
    const reason =
      error?.code === "ERR_MODULE_NOT_FOUND"
        ? "缺少检查模块或已构建的玩法依赖"
        : "检查模块或投影初始化失败";
    if (pair) {
      for (const { width, height } of viewports) {
        results.push({ game, width, height, status: "未执行", reason });
      }
    } else results.push({ game, status: "未执行", reason });
    console.error(game, reason);
  }
}

const dir = await mkdtemp(join(tmpdir(), "odys-state-browser-"));
const channel = process.env.WEB_BROWSER || "chrome";
let browser;
console.log("隔离真实投影验收目录", dir);

try {
  if (prepared.length > 0) {
    const assets = await compile();
    browser = await chromium.launch({ channel });
    console.log("浏览器", channel, browser.version());

    for (const { game, frames, check } of prepared) {
      for (const viewport of viewports) {
        const { width, height } = viewport;
        try {
          const result = await verify(browser, assets, dir, game, frames, check, viewport);
          results.push(result);
          console.log(
            game,
            `${width}×${height}`,
            "通过",
            "展示帧数",
            result.framesShown,
            "提交数",
            result.submissions,
            "截图数",
            result.screenshots.length,
          );
        } catch (error) {
          failed = true;

          // 不打印断言差异、原始命令、页面内容或投影。
          const source = String(error?.stack ?? "")
            .split("\n")
            .map(
              (line) =>
                line.match(
                  /state-(?:browser(?:-(?:d1|x1|m1|m2))?|counter-pair)\.mjs:\d+:\d+/u,
                )?.[0],
            )
            .find(Boolean);

          const reason =
            error?.name === "TimeoutError"
              ? "等待超时"
              : error?.name === "AssertionError"
                ? "断言失败"
                : "页面或检查执行失败";

          results.push({
            game,
            width,
            height,
            status: "失败",
            reason,
            source: source ?? null,
          });
          console.error(game, `${width}×${height}`, reason, source ?? "无源码位置");
        }
      }
    }
  }
} finally {
  try {
    await browser?.close();
  } finally {
    const passed = results.filter((item) => item.status === "通过").length;
    const complete =
      !failed && selected.length === games.length && passed === games.length * viewports.length;

    await writeFile(
      join(dir, pair ? "result-pair.json" : "result.json"),
      `${JSON.stringify(
        {
          source: "隔离真实引擎投影，合成身份，无正式联机",
          mode: pair ? "pair" : "single",
          channel,
          selected,
          ...(pair ? { pairComplete: complete } : { complete }),
          passed,
          results,
        },
        null,
        2,
      )}\n`,
      "utf8",
    );

    const scope = pair ? "三玩法同桌双页双视口" : "四玩法双视口";
    console.log("已通过组数", passed, complete ? `${scope}已执行` : "仅部分范围");
  }
}

if (failed) process.exitCode = 1;

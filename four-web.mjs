import assert from "node:assert/strict";

const main = '<script type="module" src="/src/main.ts"></script>';
const four =
  '<script type="module">import { mountFourClub } from "/src/launch-main.ts"; mountFourClub();</script>';
const six = '<script type="module" src="/src/six-main.ts"></script>';
const seven = '<script type="module" src="/src/seven-main.ts"></script>';
const entries = { four, six, seven, "seven-live": seven };

export function webCatalog(args) {
  if (!args.length) return;
  const flag = args[0];
  assert(
    args.length === 1 && flag.startsWith("--") && Object.hasOwn(entries, flag.slice(2)),
    "未知 Web 构建入口",
  );
  return flag.slice(2);
}

function checkWebModule(catalog, id) {
  const path = id.replaceAll("\\", "/").split("?")[0];
  if (/(?:^|\/)(?:games|@odysseia)\/fenghuo-sanguo\//.test(path)) {
    assert(
      catalog === "seven" && path.endsWith("/fenghuo-sanguo/dist/catalog.js"),
      "网页只允许七款入口加载烽火三国公开图鉴",
    );
  }
  // 共用房间投影和时钟。牌桌、图鉴、原画只由七款入口加载。
  if (catalog !== "seven" && /(?:^|\/)apps\/web\/src\/fenghuo\//.test(path))
    assert(/\/(?:frame|room-clock)\.ts$/.test(path), "当前入口不得加载烽火三国专属资源");
}

// 六款只有一份正式交付。离线浏览器读独立目录，不能覆盖、复用或发布正式文件。
export function fourWeb(catalog = "four", ...extra) {
  assert(
    !extra.length && typeof catalog === "string" && Object.hasOwn(entries, catalog),
    "无效的游戏目录",
  );
  // 独立发行目录不与合成身份的本机试玩共用。测试进程不能产出正式入口。
  const live = catalog === "seven-live";
  if (live) assert.notEqual(process.env.NODE_ENV, "test", "测试环境不能构建发行目录");
  const offline = process.env.NODE_ENV === "test";
  const folder = catalog === "six" && offline ? "six-qa" : catalog;
  return {
    envDir: false,
    publicDir: false,
    define: {
      "import.meta.env.ODYSSEIA_LOOPBACK": JSON.stringify(
        (catalog !== "six" && !live) || offline ? "yes" : "no",
      ),
    },
    build: { outDir: `.cache/${folder}-client/dist`, sourcemap: false },
    plugins: [
      {
        name: "free-room-entry",
        transform(_code, id) {
          checkWebModule(live ? "seven" : catalog, id);
        },
        transformIndexHtml: {
          order: "pre",
          handler(html) {
            assert.equal(html.split("/src/main.ts").length, 2, "网页入口数量异常");
            assert(
              html.includes(main) &&
                !html.includes("/src/launch-main.ts") &&
                !html.includes("/src/six-main.ts") &&
                !html.includes("/src/seven-main.ts"),
              "网页入口不符",
            );
            return html.replace(main, entries[catalog]);
          },
        },
      },
    ],
  };
}

import assert from "node:assert/strict";

const main = '<script type="module" src="/src/main.ts"></script>';
const four =
  '<script type="module">import { mountFourClub } from "/src/launch-main.ts"; mountFourClub();</script>';
const six = '<script type="module" src="/src/six-main.ts"></script>';

// 六款只有一份正式交付。离线浏览器读独立目录，不能覆盖、复用或发布正式文件。
export function fourWeb(catalog = "four", ...extra) {
  assert(!extra.length && (catalog === "four" || catalog === "six"), "无效的游戏目录");
  const offline = process.env.NODE_ENV === "test";
  const folder = catalog === "six" && offline ? "six-qa" : catalog;
  return {
    envDir: false,
    publicDir: false,
    define: {
      "import.meta.env.ODYSSEIA_LOOPBACK": JSON.stringify(
        catalog === "four" || offline ? "yes" : "no",
      ),
    },
    build: { outDir: `.cache/${folder}-client/dist`, sourcemap: false },
    plugins: [
      {
        name: "free-room-entry",
        transformIndexHtml: {
          order: "pre",
          handler(html) {
            assert.equal(html.split("/src/main.ts").length, 2, "网页入口数量异常");
            assert(
              html.includes(main) &&
                !html.includes("/src/launch-main.ts") &&
                !html.includes("/src/six-main.ts"),
              "网页入口不符",
            );
            return html.replace(main, catalog === "six" ? six : four);
          },
        },
      },
    ],
  };
}

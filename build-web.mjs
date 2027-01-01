import { copyFileSync, existsSync } from "node:fs";
import { build } from "vite";
import { webCatalog } from "./four-web.mjs";

const catalog = webCatalog(process.argv.slice(2));
if (catalog) {
  await build({
    configFile: "vite.four.config.mjs",
    ...(catalog === "four" ? {} : { mode: catalog }),
  });
  if (catalog !== "four" && process.env.NODE_ENV !== "test")
    copyFileSync(
      "docs/licenses/browser.txt",
      `apps/web/.cache/${catalog}-client/dist/THIRD_PARTY_NOTICES.txt`,
    );
} else if (existsSync("apps/web/index.html")) await build();
else console.log("缺少 Web 入口，仅构建工作区服务端组件。");

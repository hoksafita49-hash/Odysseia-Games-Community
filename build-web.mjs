import { copyFileSync, existsSync } from "node:fs";
import { build } from "vite";

const args = process.argv.slice(2);
if (args.length === 1 && args[0] === "--four") await build({ configFile: "vite.four.config.mjs" });
else if (args.length === 1 && args[0] === "--six") {
  await build({ configFile: "vite.four.config.mjs", mode: "six" });
  if (process.env.NODE_ENV !== "test")
    copyFileSync(
      "docs/licenses/browser.txt",
      "apps/web/.cache/six-client/dist/THIRD_PARTY_NOTICES.txt",
    );
} else if (args.length) throw Error("未知 Web 构建入口");
else if (existsSync("apps/web/index.html")) await build();
else console.log("缺少 Web 入口，仅构建工作区服务端组件。");

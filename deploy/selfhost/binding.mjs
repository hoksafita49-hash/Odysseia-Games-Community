import { readFileSync, writeFileSync } from "node:fs";
// biome-ignore lint/style/noRestrictedImports: 自托管启动器在未安装工作区依赖的宿主或独立镜像中直接加载对应版本。
import { publicSource } from "../../packages/core/dist/deployment.js";

const info = publicSource(
  process.env.ODYSSEIA_ORIGIN,
  process.env.ODYSSEIA_SOURCE_URL,
  process.env.ODYSSEIA_REVISION,
);
writeFileSync("public-version.json", JSON.stringify(info));
const template = readFileSync(new URL("./site.template", import.meta.url), "utf8");
writeFileSync(
  new URL("./site.conf", import.meta.url),
  template.replaceAll("@HOST@", new URL(info.origin).hostname).replaceAll("@ORIGIN@", info.origin),
);

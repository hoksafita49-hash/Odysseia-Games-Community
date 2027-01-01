import { cpSync, lstatSync, mkdirSync, readdirSync } from "node:fs";
import { relative, sep } from "node:path";

const out = "/bundle/";
mkdirSync(out);
// 与 VPS 的 release.py 保持一致。运行镜像只携带工作区编译出的服务模块。
const development = new Set([
  "apps/server/dist/main.js",
  "apps/bot/dist/preview.js",
  "packages/database/dist/cli.js",
]);
function runtimeModule(file) {
  const entry = lstatSync(file);
  if (entry.isDirectory()) return true;
  return (
    entry.isFile() &&
    /\.m?js$/.test(file) &&
    !development.has(relative(".", file).split(sep).join("/"))
  );
}
function keep(name, filter) {
  cpSync(name, out + name, { recursive: true, verbatimSymlinks: true, filter });
}
for (const file of [
  "LICENSE",
  "THIRD_PARTY_NOTICES.md",
  "docs/licenses/server.txt",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "package.json",
  "public-version.json",
  "deploy/selfhost/boot.mjs",
  "deploy/selfhost/migrate.mjs",
  "deploy/selfhost/areas.mjs",
  "apps/bot/friend-linux.mjs",
  "apps/bot/linux-runtime.mjs",
  "apps/bot/assets",
  "apps/server/production-linux.mjs",
  "apps/server/four",
  "packages/database/migrations",
  "packages/database/party",
])
  keep(file);
for (const dir of ["apps", "games", "packages"]) {
  for (const project of readdirSync(dir, { withFileTypes: true })) {
    if (!project.isDirectory()) continue;
    const path = dir + "/" + project.name;
    if (
      ![
        "apps/server",
        "apps/bot",
        "packages/core",
        "packages/auth",
        "packages/database",
        "packages/game-sdk",
      ].includes(path) &&
      dir !== "games"
    )
      continue;
    keep(path + "/package.json");
    keep(path + "/dist", runtimeModule);
  }
}

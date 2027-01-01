import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const configFile = fileURLToPath(new URL("../../vite.config.ts", import.meta.url));
const fourConfig = fileURLToPath(new URL("../../vite.four.config.mjs", import.meta.url));
const entry = '<script type="module" src="/src/main.ts"></script>';

// 与服务端同批选定玩法。只替换构建输入，保留正式 App、邀请流程和房间通道。
export function freeEntry(game) {
  assert(["x1", "d1", "m1", "m2"].includes(game), "只接受首发免费房");
  const arg = JSON.stringify(game);
  return {
    name: "free-room-entry",
    transformIndexHtml: {
      order: "pre",
      handler(html) {
        assert.equal(html.split("/src/main.ts").length, 2);
        assert(html.includes(entry), "找不到正式网页入口");
        return html.replace(
          entry,
          `<script type="module">import { mountFreeClub } from "/src/launch-main.ts"; mountFreeClub(${arg});</script>`,
        );
      },
    },
  };
}

// 构建单款或共服大厅。测试宿主在回调内等浏览器、回环与服务端关闭后再释放临时站点。
export async function withFreeWeb(game, run) {
  const config =
    game === "four" ? { configFile: fourConfig } : { configFile, plugins: [freeEntry(game)] };
  assert.equal(typeof run, "function");
  const { build } = await import("vite");
  const { loopback } = await import("../phase1/loopback.mjs");
  const root = await mkdtemp(join(tmpdir(), "odysseia-free-web-"));
  try {
    await build({
      ...config,
      envDir: false,
      publicDir: false,
      logLevel: "warn",
      build: { outDir: join(root, "dist"), emptyOutDir: false, sourcemap: false },
    });
    return await run((app, observe, upgrade) => loopback(app, observe, upgrade, root));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

// 仅在独立回环端口打包测试入口。常规构建不引用样例。
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build, preview } from "vite";

const root = fileURLToPath(new URL("../", import.meta.url));
const outDir = await mkdtemp(join(tmpdir(), "odys-web-sample-"));
const config = {
  root,
  configFile: fileURLToPath(new URL("../../../vite.config.ts", import.meta.url)),
  build: { outDir, emptyOutDir: false },
};
await build({
  ...config,
  plugins: [
    {
      name: "local-only",
      transformIndexHtml: {
        order: "pre",
        handler(html) {
          return html.replace("/src/main.ts", "/test/y-demo.ts");
        },
      },
    },
  ],
});
const server = await preview({
  ...config,
  preview: {
    host: "127.0.0.1",
    port: 0,
    strictPort: true,
    proxy: {},
    headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  },
});
console.log(server.resolvedUrls.local[0]);

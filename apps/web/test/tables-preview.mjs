import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build, preview } from "vite";

const outDir = await mkdtemp(join(tmpdir(), "odys-tables-"));
const config = {
  configFile: fileURLToPath(new URL("../../../vite.config.ts", import.meta.url)),
  build: { outDir, emptyOutDir: false },
};
await build({
  ...config,
  plugins: [
    {
      name: "isolated-tables",
      transformIndexHtml: {
        order: "pre",
        handler: (html) => html.replace("/src/main.ts", "/test/tables.ts"),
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
    headers: {
      "Cache-Control": "no-store",
      "Content-Security-Policy": "img-src 'self' data:; connect-src 'self'; object-src 'none'",
    },
  },
});
const url = server.resolvedUrls.local[0];
console.log(url);
const modes = ["--check", "--display", "--visual"].filter((name) => process.argv.includes(name));
if (modes.length) {
  try {
    for (const mode of modes) {
      const { check } =
        mode === "--visual"
          ? await import("./visual-browser.mjs")
          : mode === "--display"
            ? await import("./public-check.mjs")
            : await import("./tables-check.mjs");
      await check(url);
    }
  } finally {
    await server.close();
  }
}

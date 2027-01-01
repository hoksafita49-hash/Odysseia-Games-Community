import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite";

export default defineConfig({
  root: fileURLToPath(new URL("./apps/web/", import.meta.url)),
  // 牌桌模板在构建时编译。固定浏览器运行时，避免宿主的解析条件将 Node 版编译器打进网页。
  resolve: { alias: [{ find: /^vue$/, replacement: "vue/dist/vue.runtime.esm-bundler.js" }] },
  // 默认入口仅用于本机开发和合成验收。六款入口的构建会显式覆盖此项。
  define: { "import.meta.env.ODYSSEIA_LOOPBACK": JSON.stringify("yes") },
  plugins: [
    vue(),
    tailwindcss(),
    {
      name: "local-api-boundary",
      configureServer(server) {
        // 代理连接失败时 Vite 会把 URL 写入错误日志。只转发无查询的固定路径。
        const paths = new Set([
          "/api/v1/session",
          "/api/v1/auth/bootstrap",
          "/api/v1/auth/discord/begin",
          "/api/v1/auth/logout",
          "/api/v1/invitations/locate",
          "/api/v1/invitations/restore",
        ]);
        server.middlewares.use((req, res, next) => {
          if (req.url?.startsWith("/api") && !paths.has(req.url)) {
            res.writeHead(404, { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
            res.end();
            return;
          }
          next();
        });
      },
    },
  ],
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: {
      "/socket.io/": { target: "http://127.0.0.1:3000", ws: true },
      "/api": { target: "http://127.0.0.1:3000" },
    },
  },
});

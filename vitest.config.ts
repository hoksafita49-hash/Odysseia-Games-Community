import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vitest/config";
export default defineConfig({
  plugins: [vue()],
  test: {
    // 部署者可在同一终端设置构建变量。单测用自己的合成来源，各用例可单独覆盖。
    env: {
      ODYSSEIA_ORIGIN: "",
      ODYSSEIA_SOURCE_URL: "",
      ODYSSEIA_REVISION: "",
      ODYSSEIA_LOOPBACK: "",
    },
    include: ["*.test.ts", "{games,apps,packages,tests,scripts}/**/*.test.{ts,mts,js,mjs}"],
    exclude: ["**/dist/**", "**/node_modules/**"],
  },
});

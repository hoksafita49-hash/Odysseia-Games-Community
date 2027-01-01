import { defineConfig } from "@playwright/test";
import { isCI } from "./ci-mode.mjs";

const ci = isCI(process.env.CI);
export default defineConfig({
  testDir: "./tests",
  testMatch: "**/*.spec.{ts,mts,js,mjs}",
  ...(ci ? {} : { workers: 1 }),
  forbidOnly: ci,
  use: { baseURL: "http://127.0.0.1:5173" },
});

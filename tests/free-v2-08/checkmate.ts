import { readFileSync } from "node:fs";

// 双方先各进退一次，再走引擎回归里的“双马控宫”。各入口独立核对每手及双席终局。
export const checkmate = readFileSync(new URL("./checkmate.txt", import.meta.url), "utf8")
  .trim()
  .split(/\s+/);

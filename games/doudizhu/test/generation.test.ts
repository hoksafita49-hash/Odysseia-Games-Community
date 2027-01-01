import { expect, it } from "vitest";
import { classify } from "../src/cards.js";
import { legalPlays } from "../src/plays.js";
import { cards, need } from "./fixtures.js";

// 单独复现可用 pnpm exec vitest run games/doudizhu/test/generation.test.ts --maxWorkers=1
// 样本计数由逐一判定全部非空实体子集核对。时间仅作观测，不设受主机负载影响的门槛。
it.each([
  ["33334444555566667777", "", 36739, 360704],
  ["333444555666778899XY", "", 2930, 23032],
  ["66667777889TJQKXY", "33344455", 563, 4490],
  ["66667777889TJQKXY", "5555", 3, 10],
] as const)("出牌枚举样本 %s，桌面 %s", (text, previous, expectedCount, expectedSize) => {
  const hand = cards(text);
  const table = previous ? need(classify(cards(previous))) : undefined;
  const samples: number[] = [];
  for (let run = 0; run < 6; run++) {
    let count = 0;
    let size = 0;
    const start = performance.now();
    for (const play of legalPlays(hand, table)) {
      count++;
      size += play.length;
    }
    const ms = performance.now() - start;
    expect([count, size]).toEqual([expectedCount, expectedSize]);
    if (run > 0) samples.push(ms);
  }
  const median = need(samples.sort((a, b) => a - b)[2]);
  console.info(
    `手牌 ${text}，桌面 ${previous || "领出"}，${expectedCount} 种出牌，5 次中位数 ${median.toFixed(3)} 毫秒`,
  );
});

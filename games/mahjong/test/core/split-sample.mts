// 在仓库根目录构建麻将包后单独运行 node games/mahjong/test/core/split-sample.mts。
// 固定输入和次数，采样不设时延门槛，也不进入 Vitest 套件。
import assert from "node:assert/strict";
import { hrtime } from "node:process";
import { splitFaces } from "@odysseia/mahjong";

const repeats = 5000;
const cases = [
  ["11122233344455", 4],
  ["11223344556677", 4],
  ["11122233344458", 0],
] as const;

console.log(process.version, process.platform, process.arch, "每批次数", repeats);
for (const [digits, expected] of cases) {
  const faces = Array.from(digits, (d) => Number(d) - 1);
  function batch() {
    let count = 0;
    const start = hrtime.bigint();
    for (let i = 0; i < repeats; i++) count += splitFaces(faces, 0, 136).length;
    const elapsed = Number(hrtime.bigint() - start);
    assert.equal(count, expected * repeats);
    return Math.round(elapsed / repeats);
  }
  batch();
  const ns = Array.from({ length: 7 }, batch);
  console.log(
    digits,
    "万，每次拆法数",
    expected,
    "各批平均纳秒",
    ns.join("、"),
    "中位数",
    ns.toSorted((a, b) => a - b)[3],
  );
}

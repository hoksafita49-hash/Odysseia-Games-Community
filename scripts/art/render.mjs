// SPDX-License-Identifier: AGPL-3.0-only
// 封面只校验原件，绘图预览只输出到忽略目录。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { banner } from "./banner.mjs";
import { cards } from "./cards.mjs";
import { emojis } from "./emoji.mjs";
import { bamboo, felt, lake, walnut } from "./land.mjs";
import { atlas } from "./mahjong.mjs";
import { portraits } from "./portraits.mjs";
import { avatars, prints } from "./posters.mjs";
import { harbor, pines } from "./scenes.mjs";

assert.equal(
  resolve(fileURLToPath(new URL("../../", import.meta.url))),
  resolve(process.cwd()),
  "请在对应的仓库根目录执行。",
);
const mode = process.argv.slice(2);
assert.ok(
  mode.length === 1 && ["--check", "--write"].includes(mode[0]),
  "用 --check 核对，或用 --write 生成候选预览。",
);
const web = "apps/web/src/";
const atlasPath = `${web}prints.webp`;
const original = await readFile(atlasPath);
assert.equal(
  createHash("sha256").update(original).digest("hex"),
  "9a59693cd0adbc039182b7e20480eb0607954c31eaf5d97f6949a37c9fb66755",
  "登录与大厅图集偏离已确认原件，请检查来源。禁止用绘图脚本重建。",
);
const sources = new Map([
  ["apps/bot/assets/panel-banner.png", banner()],
  ["docs/design/lobby/stage-art.png", avatars()],
  ["docs/design/lobby/print-covers.png", prints()],
  [`${web}landscape/lake.webp`, lake()],
  [`${web}landscape/bamboo.webp`, bamboo()],
  [`${web}landscape/felt.svg`, felt()],
  [`${web}xiangqi-v2-walnut.svg`, walnut()],
  [`${web}xiangqi-v2-pines.svg`, pines()],
  [`${web}fog-harbor/harbor.svg`, harbor()],
  [`${web}fog-harbor/portraits.svg`, portraits()],
  [`${web}fog-harbor/cards.svg`, cards()],
]);
for (let i = 0; i < 4; i++) sources.set(`${web}landscape/art${i}.webp`, atlas(i));
for (const [i, data] of emojis.entries())
  sources.set(`${web}social/emoji/temporary/E${String(i + 1).padStart(2, "0")}.svg`, data);
assert.equal(sources.size, 31);
assert.ok(!sources.has(atlasPath));

async function rasterize(page, source, type) {
  const result = await page.evaluate(
    async ({ source, type }) => {
      const img = new Image();
      img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(source)}`;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(img, 0, 0);
      const rgba = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      const palette = new Set();
      for (let i = 0; i < rgba.length; i += 4) {
        if (rgba[i + 3] !== 0) palette.add(rgba[i] * 65536 + rgba[i + 1] * 256 + rgba[i + 2]);
        if (palette.size > 12) break;
      }
      if (!palette.size) throw Error("发现完全透明的图");
      return {
        width: img.naturalWidth,
        height: img.naturalHeight,
        data: type === "svg" ? "" : canvas.toDataURL(`image/${type}`, 0.91),
      };
    },
    { source, type },
  );
  if (type !== "svg") assert.ok(result.data.startsWith(`data:image/${type};base64,`));
  const bytes =
    type === "svg" ? Buffer.from(source) : Buffer.from(result.data.split(",")[1], "base64");
  return { ...result, bytes };
}
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ offline: true, serviceWorkers: "block" });
  console.log("Chromium", browser.version());
  const files = new Map();
  for (const [file, source] of sources) {
    const type = file.split(".").at(-1);
    const { width, height, bytes } = await rasterize(page, source, type);
    if (type === "svg") {
      // Vite 只将四幅大图单列为文件，六款发行检查逐一核对这些文件。
      const external = file.includes("fog-harbor/") || file.endsWith("-pines.svg");
      assert.equal(bytes.length >= 4096, external, `${file} 的内联方式发生变化`);
    } else if (file.endsWith("panel-banner.png")) assert.ok(bytes.length < 5000000);
    if (mode[0] === "--check") {
      const current = await readFile(file);
      assert.ok(
        current.equals(bytes),
        `${file} 与本机渲染结果不同。请检查源文件和 Chromium 平台版本。`,
      );
    }
    files.set(file, bytes);
    console.log(file, `${width}×${height}`, bytes.length);
  }
  if (mode[0] === "--write") {
    for (const [file, bytes] of files) {
      const candidate = resolve(".cache/art-review", file);
      await mkdir(dirname(candidate), { recursive: true });
      await writeFile(candidate, bytes);
    }
    console.log("预览已写入 .cache/art-review，未改动正式文件。");
  }
} finally {
  await browser.close();
}

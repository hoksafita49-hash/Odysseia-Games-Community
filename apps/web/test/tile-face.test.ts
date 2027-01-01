/// <reference types="node" />
import { expect, it } from "vitest";
import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import TileFace from "../src/TileFace.vue";

function render(face: number) {
  return renderToString(createSSRApp(() => h(TileFace, { face })));
}

function glyphs(html: string) {
  return Array.from(html.matchAll(/<text\b[^>]*>([^<]*)<\/text>/g), (match) => match[1]);
}

const honors = ["东", "南", "西", "北", "中", "发", "白"];

it("前三门 27 种和七种字牌均有唯一可访问名称，保留手牌和河牌共用选择器", async () => {
  const labels = ["万", "筒", "条"].flatMap((suit) =>
    Array.from({ length: 9 }, (_, i) => String(i + 1) + suit),
  );
  for (const [face, name] of [...labels, ...honors].entries()) {
    const html = await render(face);
    expect(html).toContain('class="tile mj-ivory"');
    expect(html.match(/<svg\b/g)).toHaveLength(1);
    expect(html).toContain('role="img"');
    expect(html).toContain(`aria-label="${name}"`);
    expect(html).toContain('viewBox="0 0 48 66"');
    expect(html).not.toMatch(/<(button|image|foreignObject)\b/);
  }
});

it("万子逐张显示黑色中文数字和红色繁体萬", async () => {
  for (let face = 0; face < 9; face++) {
    const html = await render(face);
    expect(glyphs(html)).toEqual(["一二三四五六七八九"[face], "萬"]);
    const fills = Array.from(html.matchAll(/<text\b[^>]*fill="([^"]+)"/g), (m) => m[1]);
    expect(fills).toEqual(["#121517", "#ac1725"]);
    expect(html).not.toContain("mj-mark-");
  }
});

for (const [start, mark] of [
  [9, "dot"],
  [18, "bamboo"],
] as const) {
  it(`${start === 9 ? "筒子" : "条子"}逐张清点独立图案，不出现额外文字`, async () => {
    for (let rank = 1; rank <= 9; rank++) {
      const face = start + rank - 1;
      const html = await render(face);
      const marks = Array.from(html.matchAll(/class="mj-mark-([^"]+)"/g), (m) => m[1]);
      expect(marks).toEqual(face === 18 ? ["bird"] : Array(rank).fill(mark));
      expect(html.match(/<circle\b/g) ?? []).toHaveLength(start === 9 ? rank : 0);
      expect(
        html
          .replace(/<title\b[^>]*>.*?<\/title>/g, "")
          .replace(/<[^>]*>/g, "")
          .trim(),
      ).toBe("");
      if (rank === 1) continue;
      const slots = Array.from(html.matchAll(/translate\(([^)]+)\)/g), (m) => m[1]);
      expect(new Set(slots).size).toBe(rank);
    }
  });
}

it("四风和中發各自独立，白板保留双框", async () => {
  for (const [i, glyph] of [..."東南西北中發"].entries()) {
    expect(glyphs(await render(27 + i))).toEqual([glyph]);
  }
  const white = await render(33);
  expect(glyphs(white)).toEqual([]);
  expect(white.match(/<rect\b/g)).toHaveLength(2);
});

it("越界、缺失或非整数牌面不产生可见牌图", async () => {
  for (const face of [-1, 34, Number.NaN, 1.5]) {
    expect(await render(face)).not.toContain("<svg");
  }
});

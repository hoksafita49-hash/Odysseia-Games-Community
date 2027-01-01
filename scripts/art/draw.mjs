// SPDX-License-Identifier: AGPL-3.0-only
// 所有图案只由本目录的几何形状构成。坐标保留一位小数，减少图集与内联图的体积。
export const ink = "#152a35";
export const ivory = "#fff2cf";
export const gold = "#ffc768";
export const dark = "#25182a";
export const red = "#cf4930";
export const fmt = (n) => +n.toFixed(1);
export const repeat = (n, fn) => Array.from({ length: n }, (_, i) => fn(i)).join("");
export function brush(seed) {
  let n = seed;
  return (max = 1) => {
    n = (Math.imul(n, 1664525) + 1013904223) >>> 0;
    return fmt((n * max) / 4294967296);
  };
}
export const attr = (color, border, width = 1) =>
  (color ? ` fill="${color}"` : "") + (border ? ` stroke="${border}" stroke-width="${width}"` : "");
export function path(d, color = "none", border, width) {
  return `<path d="${d}"${attr(color, border, width)}/>`;
}
export const pen = (d, c, w = 1) => path(d, "none", c, w);
export const rect = (x, y, w, h, c, r = 0, border, width) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}"${r ? ` rx="${r}"` : ""}${attr(c, border, width)}/>`;
export const oval = (x, y, a, b, c, stroke, width) =>
  `<ellipse cx="${x}" cy="${y}" rx="${a}" ry="${b}"${attr(c, stroke, width)}/>`;
export const dot = (x, y, r, c, b, w) => `<circle cx="${x}" cy="${y}" r="${r}"${attr(c, b, w)}/>`;
export const layer = (body, attrs) => `<g ${attrs}>${body}</g>`;
export const place = (x, y, body, scale = 1, deg = 0) =>
  layer(
    body,
    `transform="translate(${x} ${y})${deg ? ` rotate(${deg})` : ""}${scale !== 1 ? ` scale(${scale})` : ""}"`,
  );
export const mirror = (body) => body + layer(body, 'transform="scale(-1 1)"');
export const fade = (opacity, body) => layer(body, `opacity="${opacity}"`);
export const def = (id, body) => `<g id="${id}">${body}</g>`;
export const use = (id, x = 0, y = 0) => `<use href="#${id}" x="${x}" y="${y}"/>`;
export const ref = (id) => `url(#${id})`;
export const pattern = (id, w, h, content) =>
  `<pattern id="${id}" width="${w}" height="${h}" patternUnits="userSpaceOnUse">${content}</pattern>`;
export const clip = (id, shape, body) =>
  `<clipPath id="${id}">${shape}</clipPath>${layer(body, `clip-path="${ref(id)}"`)}`;
export function gradient(id, colors, orientation = 'x2="0" y2="1"') {
  const tag = orientation === "radial" ? "radialGradient" : "linearGradient";
  const stops = colors
    .map(
      (tone, i) => `<stop offset="${(i / (colors.length - 1)).toFixed(3)}" stop-color="${tone}"/>`,
    )
    .join("");
  return `<${tag} id="${id}" ${orientation === "radial" ? "" : orientation}>${stops}</${tag}>`;
}
export const star = (r, c, points = 4, ratio = 0.24, stroke, width) =>
  path(
    `${repeat(points * 2, (i) => {
      const a = (Math.PI * i) / points,
        b = i % 2 ? r * ratio : r;
      return `${i ? "L" : "M"}${fmt(b * Math.sin(a))} ${fmt(-b * Math.cos(a))}`;
    })}Z`,
    c,
    stroke,
    width,
  );
export function svg(w, h, title, art, defs = "", fit = "", zoom = 1) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w * zoom}" height="${h * zoom}" viewBox="0 0 ${w} ${h}" stroke-linecap="round" stroke-linejoin="round"${fit ? ` preserveAspectRatio="${fit}"` : ""}>
<title>${title}</title>
${defs ? `<defs>${defs}</defs>` : ""}
${art}
</svg>
`;
}

// SPDX-License-Identifier: AGPL-3.0-only
import {
  brush,
  dot,
  fade,
  fmt,
  gold,
  gradient,
  ivory,
  oval,
  path,
  pattern,
  pen,
  place,
  rect,
  ref,
  repeat,
  svg,
} from "./draw.mjs";

// 连山、远雁、碎波。固定种子仅用于勾勒细节。
export function ridge(horizon, height, c, seed, w = 1600) {
  const r = brush(seed);
  const steps = Math.ceil(w / 7);
  const angles = [r(6.2), r(6.2), r(6.2)];
  const profile = repeat(steps + 1, (i) => {
    const k = i / steps;
    const lift =
      0.48 +
      0.23 * Math.sin(12 * k + angles[0]) +
      0.12 * Math.sin(35 * k + angles[1]) +
      0.09 * Math.cos(65 * k + angles[2]) +
      0.05 * Math.sin(123 * k) +
      r(0.11);
    return `L${fmt(w * k)} ${fmt(horizon - height * lift)}`;
  });
  return path(`M0 ${horizon}${profile}V${horizon}Z`, c);
}

export const flock = (x, y, s, c) =>
  place(
    x,
    y,
    path(
      "M0 1Q10-2 19 3Q24-9 44-11Q28-9 20 10Q11 3 0 1 M40 17Q45 17 52 20Q58 12 67 12Q58 15 53 25Q47 19 40 17 M-24 16Q-17 14-12 19Q-5 12 4 14Q-6 15-12 22Q-17 17-24 16",
      c,
    ),
    s,
  );

export function ripples(w, y, h, n, s, c) {
  const r = brush(y + 1253);
  return fade(
    0.54,
    repeat(n, () => {
      const k = r(h),
        x = r(w);
      return oval(
        x,
        fmt(k + y),
        fmt((0.46 + k / h) * s * (0.3 + r())),
        fmt(0.5 + (1.5 * k) / h),
        c,
      );
    }),
  );
}
export const cloud = (x, y, s, c) =>
  place(
    x,
    y,
    path(
      "M-175 0Q-121 0-101-8C-95-9-86-10-81-8C-52-6-69-25-45-28Q-37-29-26-22C-23-68 37-57 43-31Q76-34 74-12C116-12 110-2 170 0L50 6Q-42 1-100 5Z M-59 16Q-20 11 16 15L92 16Q-17 20-59 16Z",
      c,
    ),
    s,
  );

export function sailboat(sail, hull) {
  return (
    pen("M-1 0V-109M-66-29-29 2M37 0 69-31", hull, 3) +
    path("M-8-103Q-15-56-9-20L-71-20Z M5-89Q19-45 54-21L8-21Z", sail, hull, 2) +
    path("M-7-96-58-24H-47Z M14-66Q22-35 44-24H34Z", "#df7042") +
    path("M0-108Q25-124 46-114Q34-116 29-104Q10-110 0-101Z", "#ce482d") +
    path("M-81-16Q0 1 78-16L57 6H-58Z", hull) +
    pen("M-61-8Q0 2 63-9", gold, 3)
  );
}
export const leaf = (w, h, c) =>
  path(
    "M0 0Q" +
      fmt(w * 0.46) +
      " " +
      fmt(-h * 0.2) +
      " " +
      w +
      " " +
      h +
      "Q" +
      fmt(w * 0.4) +
      " " +
      fmt(h * 0.9) +
      " 0 0Z",
    c,
  );

export function willow(s, c, c2) {
  const r = brush(s);
  return repeat(18, (i) => {
    const x = i * 25 + r(20);
    const h = 90 + r(180) - i * 4;
    return place(
      x,
      0,
      pen(`M0-10q27 66-8 ${fmt(h + 10)}`, c, 1) +
        repeat(8, (j) =>
          place(
            fmt(8 - (j / 8) ** 2 * 19),
            fmt(h * (j / 8)),
            leaf((j % 2 ? -1 : 1) * (18 + r(28)), 60, j % 3 ? c : c2),
            0.75,
          ),
        ),
      1,
      r(14) - 7,
    );
  });
}

export function lake() {
  const defs =
    gradient("sky", ["#488d9c", "#a6e1dc", "#ffefab"]) +
    gradient("water", ["#9cd4cb", "#47aab0", "#096778"]) +
    gradient("hills", ["#4d938f", "#bee1c2"]);
  const art =
    rect(0, 0, 1600, 265, ref("sky")) +
    dot(1040, 128, 94, "#ffefaa") +
    fade(
      0.74,
      cloud(938, 163, 1.3, ivory) + cloud(475, 86, 0.94, ivory) + cloud(1395, 144, 1.8, ivory),
    ) +
    ridge(263, 193, "#8cc7bc", 731) +
    ridge(263, 153, ref("hills"), 192) +
    ridge(263, 97, "#448981", 34) +
    flock(835, 106, 1.5, "#254e55") +
    flock(626, 130, 0.74, "#254e55") +
    rect(0, 261, 1600, 304, ref("water")) +
    ripples(1600, 262, 294, 340, 35, "#a9e0cd") +
    fade(0.67, place(936, 265, ripples(170, 0, 240, 70, 46, "#ffefac"))) +
    mirrorBank() +
    place(1183, 276, sailboat(ivory, "#194653"), 0.86) +
    place(1060, 265, sailboat(ivory, "#245662"), 0.43) +
    place(588, 252, sailboat(ivory, "#266964"), 0.31) +
    willow(320, "#0c5149", "#508557") +
    place(1600, -55, willow(722, "#174e41", "#57864a"), "-1 1");
  return svg(1600, 560, "烟波湖畔 · 稻穗与归帆", art, defs);
}
function mirrorBank() {
  return (
    path(
      "M0 200Q180 227 283 242T477 283L350 289L368 304L0 333Z M1600 207Q1500 217 1476 233C1400 247 1408 261 1307 267L1600 299Z",
      "#1b6663",
    ) +
    pen("M1310 272L1497 286M420 279 474 282M0 338 285 318", "#dbe4a2", 4) +
    place(
      0,
      255,
      repeat(26, (i) =>
        place(i * 14, fmt(i * 1.75), grass(i % 3 ? "#a4b449" : "#e4c458"), 0.7, -25 + (i % 6) * 12),
      ),
    ) +
    place(
      1600,
      282,
      repeat(22, (i) =>
        place(
          i * 13,
          fmt(i * 0.55),
          grass(i % 3 ? "#638143" : "#b7b542"),
          0.64,
          -25 + (i % 5) * 14,
        ),
      ),
      "-1 1",
    )
  );
}
export function grass(c) {
  return (
    pen("M0 38Q11-25 32-61", c, 3) +
    path(
      "M19-38Q22-60 50-82Q48-61 19-38 M7-2Q35-44 62-39Q40-34 7-2 M7-9Q-23-37-21-66Q-12-42 7-9Z",
      c,
    )
  );
}

function stalk(x, w, r, c, shift) {
  let bamboo =
    rect(-w / 2, -250, w, 1580, c, 6) +
    pen(`M${fmt(w * 0.34)}-240V1300`, "#f2ffc430", fmt(w * 0.12));
  for (let i = 0; i < 7; i++) {
    const y = i * 181 + r(22) - 55;
    const node =
      rect(fmt(-w * 0.54), -3, fmt(w * 1.08), 5, "#032f2a", 2) +
      rect(fmt(-w * 0.51), -7, fmt(w * 1.02), 4, "#edee9666", 2) +
      path(`M${fmt(-w * 0.44)} -5l-9-9 9 5Z`, "#334e25");
    bamboo += place(0, fmt(y), node + (i % 2 ? frond(r, c) : ""));
  }
  return place(x, 0, bamboo, 1, shift);
}
function frond(r, c) {
  return place(
    0,
    0,
    pen("M0 0Q61-88 184-64", c, 3) +
      repeat(14, (i) => {
        const t = i / 14,
          x = fmt(60 * 2 * t * (1 - t) + 184 * t * t),
          y = fmt(-88 * 2 * t * (1 - t) - 64 * t * t);
        return place(
          x,
          y,
          leaf(25 + r(38), 50 + r(60), i % 4 ? c : "#7a9f59"),
          0.7,
          i % 3 ? -r(60) : r(90) + 135,
        );
      }),
    0.72 + r(0.66),
    r(120) - 74,
  );
}
export function bamboo() {
  const r = brush(1977);
  const defs =
    gradient("fog", ["#286b66", "#95ac75", "#e5d899", "#315f4f"]) +
    gradient("shaft", ["#032e28", "#235e43", "#458150", "#103b34"], 'x2="1" y2="0"');
  let art = rect(0, 0, 1600, 900, ref("fog"));
  for (let i = 0; i < 3; i++) {
    const n = [26, 17, 11][i];
    art += fade(
      [0.18, 0.3, 0.55][i],
      repeat(n, (j) => stalk(fmt((j * 1600) / n + r(120)), 10 + r(18), r, "#155147", r(18) - 8)),
    );
  }
  art +=
    path("M260 0 840 0 340 900 0 900Z M903 0 962 0 418 900 391 900Z", "#ffeb9514") +
    path("M978 0 1222 0 511 900 474 900Z", "#fffab61a");
  for (const [x, w, a] of [
    [72, 48, -7],
    [162, 28, 13],
    [208, 48, -6],
    [398, 26, 17],
    [1236, 28, -4],
    [1360, 48, -18],
    [1590, 34, 8],
  ]) {
    art += stalk(x, w, r, ref("shaft"), a);
  }
  art += repeat(28, (i) =>
    place(
      i % 2 ? 65 + r(300) : 1500 - r(180),
      r(830),
      frond(r, i % 3 ? "#083831" : "#2c6644"),
      i % 2 ? 1 : "-1 1",
    ),
  );
  art += repeat(126, () => dot(r(1600), r(900), 1 + r(3), "#fff5b186"));
  return svg(1600, 900, "云竹 · 雾中竹林", art, defs);
}

export function felt() {
  const weave =
    pen("M0 2 4 0M4 4 8 2M0 6 4 4M4 8 8 6", "#fff", 0.66) + pen("M0 0 8 4M0 4 8 8", "#18161c", 1);
  return svg(
    160,
    160,
    "交错亚麻",
    fade(0.15, rect(0, 0, 160, 160, ref("fiber"))),
    pattern("fiber", 8, 8, weave),
  );
}

export function walnut() {
  const body =
    rect(0, 0, 520, 900, ref("base")) +
    fade(0.25, rect(0, 0, 520, 900, ref("grain"))) +
    fade(0.2, rect(0, 0, 520, 900, ref("lines")));
  const grain =
    path(
      "M9 0C6 123 62 162 29 383S38 842 9 900C42 727 7 630 37 441S44 175 9 0M65 0Q8 188 74 463T65 900Q132 687 79 453T65 0",
      "#210c04",
    ) + pen("M26 0C90 218-19 456 26 900M110 0Q74 191 119 492T110 900", "#f1ac59", 2);
  const defs =
    gradient("base", ["#4a291a", "#75462a", "#58311c", "#824d2d", "#4a291a"], 'x2="1" y2="0"') +
    pattern("grain", 130, 900, grain) +
    pattern(
      "lines",
      52,
      900,
      repeat(8, (i) =>
        pen(`M${3 + 6 * i} 0q${1 + i} 225 0 450t0 450`, i % 2 ? "#1a0802" : "#e68b38", 0.7),
      ),
    );
  return svg(520, 900, "胡桃木纹", body, defs);
}

// SPDX-License-Identifier: AGPL-3.0-only
import {
  brush,
  clip,
  def,
  dot,
  fade,
  fmt,
  gold,
  gradient,
  ink,
  ivory,
  layer,
  mirror,
  oval,
  path,
  pattern,
  pen,
  place,
  rect,
  ref,
  repeat,
  svg,
  use,
} from "./draw.mjs";
import { cloud, flock, ridge, ripples, sailboat } from "./land.mjs";

export function pavilion(wood, tile, light) {
  return (
    mirror(
      rect(-66, -62, 66, 62, wood) +
        rect(-56, -51, 9, 44, light) +
        rect(-34, -51, 16, 44, light) +
        path("M0-134Q-56-78-105-96Q-89-78-70-70L0-62Z", tile) +
        pen("M0-128Q-33-86-78-91M0-115Q-7-99-44-89M-102-92Q-78-72 0-76", light, 2) +
        pen("M-72-70 -15-61M-80 0H2M-80-9H0M-78-21H0", wood, 4) +
        repeat(5, (i) => rect(-80 + i * 18, -26, 4, 25, wood)),
    ) +
    rect(-4, -147, 8, 90, wood) +
    dot(0, -144, 6, light) +
    rect(-80, -5, 160, 8, tile)
  );
}

function pineNeedles() {
  const r = brush(2345);
  return (
    repeat(48, () => {
      const x = r(180) - 90,
        y = fmt((Math.abs(x) / 9) ** 2 * 0.3 - r(23));
      return oval(x, y, 18 + r(18), 7 + r(10), y < -8 ? "#163f39" : "#0b302d");
    }) +
    repeat(16, () =>
      path(`M${fmt(r(156) - 78)} ${fmt(-4 - r(23))}l-15 6q16-3 37-2l-9-5Z`, "#386154"),
    )
  );
}

function pinesBank() {
  const trunk =
    path("M-6 400C201 393 63 170 206-13L271-10C70 154 306 441-18 449Z", "#282d26") +
    pen(
      "M23 408C183 384 132 253 145 185 S194 26 226-3M113 374Q183 259 159 184M91 408C151 372 174 296 171 236",
      "#60442c",
      7,
    ) +
    path(
      "M164 274Q236 195 347 223L401 156 352 211Q284 198 250 206L320 135Q208 193 164 224Z M145 179Q94 150 37 81Q67 151 144 195Z M132 329Q71 288 0 283V305Q92 299 119 356Z M167 137Q236 53 335 81Q225 30 166 97Z",
      "#282d26",
    );
  return (
    trunk +
    [
      [48, 43, 1.5],
      [257, 74, 0.78],
      [76, 95, 0.84],
      [17, 140, 0.53],
      [320, 135, 0.8],
      [402, 156, 0.86],
      [390, 194, 0.44],
      [280, 195, 0.52],
      [14, 271, 1],
      [65, 288, 0.42],
      [296, 10, 1.3],
      [385, 44, 0.59],
      [446, 173, 0.38],
    ]
      .map(([x, y, s]) => place(x, y, use("needles"), s))
      .join("")
  );
}

export function pines() {
  const defs =
    gradient("morning", ["#f6cd94", "#fff0c7", "#e9cc86", "#8dbfa7"]) +
    gradient("jade", ["#5d8d7d", "#e2d89c"]) +
    def("needles", pineNeedles()) +
    def("bank", pinesBank());
  const art =
    rect(0, 0, 1200, 450, ref("morning")) +
    dot(707, 170, 92, "#ed7651") +
    fade(0.76, cloud(557, 135, 1.2, ivory) + cloud(821, 208, 0.74, ivory)) +
    ridge(317, 221, "#e9bd83", 4146, 1200) +
    ridge(317, 164, ref("jade"), 11, 1200) +
    ridge(317, 103, "#537e61", 28, 1200) +
    path("M554 321Q630 306 679 278L735 260 787 260 827 246Q1050 127 1200 166V321Z", "#38685d") +
    place(809, 271, pavilion("#593c26", "#253d36", "#ffe08c"), 0.62) +
    rect(0, 317, 1200, 133, "#a9c4a4") +
    ripples(1200, 317, 130, 115, 40, "#fff0b9") +
    place(511, 364, sailboat(ivory, ink), 0.41) +
    flock(610, 153, 0.9, "#723a27") +
    flock(512, 189, 0.58, "#723a27") +
    use("bank") +
    place(1200, -5, use("bank"), "-.83 1") +
    path(
      "M0 372 160 363 233 403 354 428 463 433 513 451H0Z M1200 352 1087 372 1020 407 886 417 819 451H1200Z",
      "#123632",
    );
  return svg(1200, 450, "松风棋亭 · 远山落日", art, defs);
}

function town() {
  const r = brush(2345);
  return repeat(32, (i) => {
    const h = r(68) + 32;
    return place(
      i * 39 + 160,
      271,
      rect(-22, -h, 44, h, "#102e46") +
        place(0, -h, path("M-27 3V-3L0-21 27-3V3Z", "#14253d")) +
        repeat(3, (j) =>
          rect(j * 11 - 16, fmt(8 - h), 7, 10, r() > 0.4 ? "#ffc476" : "#397485", 1),
        ) +
        rect(-13, -23, 9, 16, r() > 0.63 ? "#f69954" : "#1b5064", 1),
    );
  });
}
function lantern() {
  const rim = "#2c2030",
    brass = "#c88240";
  return (
    rect(-3, -112, 6, 76, rim) +
    dot(0, -43, 8, "none", brass, 3) +
    dot(0, 7, 103, ref("glow")) +
    path("M-23-30H23L31 13 20 39H-20L-31 13Z", ref("fire"), rim, 5) +
    path("M0-40 -37-25 -32-22H32L37-25Z M-32 30H32L21 44H-21Z", brass, rim, 5) +
    mirror(pen("M-6-23C-20-1-28 15-8 29M-24-10 23 19", rim, 3)) +
    dot(0, 41, 6, gold, rim, 3)
  );
}
function wall() {
  const shelf =
    path("M0 144H345V157H0Z M0 295H384V311H0Z", "#744331", "#0a1522", 5) +
    pen("M0 143H342M0 294H380", "#c18149", 3);
  const bottles =
    repeat(9, (i) => place(i * 30 + 20, 141, use("bottle"), 0.7 + (i % 3) * 0.15)) +
    repeat(10, (i) => place(i * 29 + 26, 291, use("bottle"), 1.1 - (i % 4) * 0.18));
  return (
    rect(0, 0, 388, 480, ref("planks")) +
    bottles +
    shelf +
    rect(321, 0, 69, 480, ref("pillar"), 0, "#0b0e1c", 4) +
    rect(309, 0, 14, 480, "#602f31") +
    place(399, 77, layer(use("lamp"), 'class="lamp"'))
  );
}

export function harbor() {
  const window = "M411 333V186C411 61 530-27 800-27S1165 64 1165 186V333Z";
  // 背景铺满桌面，按舷窗本身的宽高比调整月亮、灯塔和挂灯，避免手机竖屏压窄。
  const fit = `<style>
    .moon{transform-origin:947px 114px}
    @media(max-aspect-ratio:9/4){
      .moon{transform:translateX(36px) scale(1.56,.87)}
      .lamp{transform:scale(1.45,.85)}
      .beacon{transform:scaleX(1.5)}
    }
    @media(max-aspect-ratio:3/2){
      .moon{transform:translateX(36px) scale(1.76,.72)}
      .lamp{transform:scale(1.75,.77)}
      .beacon{transform:scaleX(1.9)}
    }
    @media(max-aspect-ratio:5/4){.moon{transform:translateX(36px) scale(1.76,.60)}}
    @media(min-aspect-ratio:19/5){.moon{transform:scaleX(.82)}}
  </style>`;
  const defs =
    fit +
    gradient("night", ["#121935", "#285379", "#76acb6"]) +
    gradient("sea", ["#48879f", "#19516a"]) +
    gradient("fire", ["#ffc638", "#ffe783", "#ff9414"]) +
    gradient("glow", ["#ff8d55cc", "#db491500"], "radial") +
    gradient("grain", ["#241931", "#47212f", "#361b2a", "#211831"], 'x2="1" y2="0"') +
    gradient("pillar", ["#0f1625", "#773d31", "#512831", "#1b1c2b"], 'x2="1" y2="0"') +
    pattern(
      "planks",
      52,
      500,
      rect(0, 0, 52, 500, ref("grain")) +
        pen("M10 0Q30 268 8 496M14 12Q34 268 14 480", "#84483e55", 2),
    ) +
    def(
      "bottle",
      path("M-11 0V-44L-5-57V-74H5V-57L11-44V0Z", "#0c3239", "#130d1c", 3) +
        pen("M-6-41V-17", "#417269", 2) +
        rect(-7, -34, 14, 22, "#ae7747", 2) +
        rect(-7, -75, 14, 7, "#995643"),
    ) +
    def("lamp", lantern()) +
    def("wall", wall());
  const skyline =
    rect(0, -27, 1600, 350, ref("night")) +
    layer(dot(947, 114, 55, "#def3d6"), 'class="moon"') +
    fade(0.7, cloud(1022, 129, 1.3, "#4682a3") + cloud(726, 75, 1.8, "#305379")) +
    ridge(275, 183, "#244e6a", 33) +
    town() +
    rect(0, 269, 1600, 70, ref("sea")) +
    ripples(1600, 272, 61, 115, 22, "#93d9e5") +
    place(
      616,
      256,
      layer(
        path("M-20 0 -11-116H11L20 0Z", "#ffd299", "#122a42", 4) +
          path("M-14-76 12-90 13-72 -15-58Z M-17-28 15-43 17-26 -19-9Z", "#ac3a37") +
          rect(-15, -132, 30, 25, "#ffe89e", 1, ink, 3) +
          path("M-20-132H20L0-148Z M-23-107H23V-99H-23Z", ink),
        'class="beacon"',
      ) +
        path("M7-118 356-225 370-174Z", "#fff6c939") +
        dot(0, -122, 40, ref("glow")),
    ) +
    place(1032, 277, sailboat("#43657a", ink), 0.97) +
    pen("M500 21V328M707 2V331M879 0V329M1087 0V330M418 167H1166", "#18243a", 13);
  const art =
    rect(0, 0, 1600, 480, ref("planks")) +
    clip("port", path(window, ink), skyline) +
    pen(window, "#101421", 39) +
    pen(window, "#8f5136", 23) +
    pen(window, "#361d26", 15) +
    pen(window, "#d89255", 3) +
    rect(341, 327, 918, 26, "#72362c", 5, "#201425", 6) +
    rect(344, 328, 912, 6, "#cc8650", 3) +
    use("wall") +
    place(1600, 0, use("wall"), "-1 1");
  return svg(1600, 480, "雨港 · 舷窗外的灯塔", art, defs, "none");
}

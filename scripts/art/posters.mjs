// SPDX-License-Identifier: AGPL-3.0-only
// 六幅套色小版画。单格 900×300，中间一带供登录页竖裁，边缘供横版房间拉宽。

import { emblems } from "./cards.mjs";
import {
  brush,
  clip,
  dark,
  dot,
  fmt,
  gold,
  ink,
  ivory,
  mirror,
  oval,
  path,
  pen,
  place,
  rect,
  repeat,
  star,
  svg,
} from "./draw.mjs";
import { cloud, flock, grass, leaf, ridge, ripples, sailboat } from "./land.mjs";
import { animal } from "./portraits.mjs";
import { pavilion } from "./scenes.mjs";

const pine = "#144945",
  tomato = "#d7422b",
  sand = "#f2cf8c";
const blossom =
  repeat(5, (i) => place(0, 0, oval(0, -12, 9, 12, "#ffe7bd", tomato, 1.5), 1, i * 72)) +
  dot(0, 0, 6, tomato);
function spray(c, seed) {
  const r = brush(seed);
  return (
    pen("M-14 5Q95-14 180-134", c, 4) +
    repeat(14, (i) => {
      const t = i / 14;
      const x = fmt(-14 + 218 * t - 24 * t * t),
        y = fmt(5 - 38 * t - 101 * t * t);
      return place(x, y, leaf(20 + r(19), 40 + r(52), c), 1, i % 2 ? -92 + r(26) : 152 + r(37));
    })
  );
}
function stamp(i) {
  const c = ["#df7d3c", "#28615f", tomato, "#275a50", "#d66c46", "#bd472c"][i];
  return place(
    785,
    82,
    rect(-20, -26, 40, 53, c, 5, ivory, 2) +
      path("M-11 5H12L7 12H-5ZM-10 1 -1-14V1Z M2-9 10 1H2Z", ivory) +
      pen("M-8 16H9", ivory, 1.5),
    1,
    -6,
  );
}
const stars = (seed) => {
  const r = brush(seed);
  return repeat(54, () => place(r(900), r(300), star(3 + r(8), ivory, 4, 0.36)));
};
function frame(art, i) {
  const bright = i === 1 || i === 3 || i === 4;
  const c = bright ? "#ffffd6" : "#f1c365";
  return clip(
    `cover${i}`,
    rect(0, 0, 900, 300, ink),
    art +
      stamp(i) +
      rect(20, 18, 860, 264, "none", 16, c, 1.2) +
      place(450, 0, mirror(place(-430, 150, star(9, c, 4, 0.55)))),
  );
}

function fog() {
  const sky =
    rect(0, 0, 900, 300, "#133848") +
    stars(77) +
    dot(474, 150, 136, "#ffd17b") +
    dot(454, 128, 127, "#f6bc63") +
    path("M0 145Q136 88 245 166T496 162T900 145V300H0Z", "#246263") +
    path("M0 185Q138 144 244 206T493 192T900 169V300H0Z", "#143d45") +
    place(270, 196, sailboat(sand, ink), 0.64) +
    ripples(900, 194, 120, 84, 35, "#6c9c83");
  const cards = repeat(3, (i) =>
    place(
      307 + i * 44,
      292 - 14 * i,
      rect(-44, -62, 88, 125, ivory, 7, dark, 4) +
        rect(-38, -56, 76, 113, "none", 6, "#8e5127", 1.8) +
        place(-25, -42, emblems[i], 0.19) +
        place(0, 0, emblems[i], 0.54),
      1,
      -30 + i * 12,
    ),
  );
  return (
    sky +
    place(477, 7, animal("fox", 4), 1.05) +
    cards +
    place(641, 171, emblems[1], 0.94, -14) +
    place(691, 114, star(16, ivory)) +
    place(23, 300, spray("#0a2b39", 1), 0.82, -6) +
    place(901, 295, spray("#b27439", 77), "-.82 .81", 5)
  );
}
function gears(r, c) {
  return (
    star(r, c, 16, 0.78, ink, 3) +
    dot(0, 0, r * 0.66, "none", ink, 3) +
    dot(0, 0, r * 0.38, ink) +
    dot(0, 0, r * 0.21, c) +
    repeat(8, (i) => place(0, 0, dot(0, -r * 0.5, r * 0.08, ink), 1, 45 * i))
  );
}
function fuse() {
  const bg =
    rect(0, 0, 900, 300, "#eea350") +
    place(454, 165, star(550, "#ffdb8a", 22, 0.1)) +
    place(179, 92, gears(98, "#c25a34"), 1, -35) +
    place(715, 278, gears(108, "#e47433")) +
    place(802, 164, gears(65, "#2b7370")) +
    place(438, 16, animal("cat", -4));
  const dynamo = place(
    590,
    210,
    pen("M9-52C41-80 10-130 76-134", dark, 9) +
      pen("M14-57C45-85 14-127 74-132", ivory, 2) +
      place(
        76,
        -134,
        star(48, tomato, 8, 0.24, dark, 2) + star(34, ivory, 6, 0.35) + dot(0, 0, 7, gold),
      ) +
      rect(-14, -74, 37, 29, "#de6a34", 6, dark, 5) +
      pen("M-5-69v12M5-69v12M14-69v12", dark, 2) +
      dot(0, 0, 62, ink, dark, 5) +
      path("M-48 2Q-48-43 3-49Q-21-45-30-24Z", "#4fa9a6") +
      path("M0-30 -15 9H0L-4 31 23-12 7-10 16-30Z", gold) +
      pen("M-36 40Q3 70 40 33", "#e0643c", 6),
    1.1,
    12,
  );
  return (
    bg +
    dynamo +
    place(295, 181, star(33, ivory, 4, 0.29, ink, 2)) +
    place(308, 120, star(14, tomato))
  );
}

function fish() {
  const body =
    path(
      "M-99-18Q-46-4-34-13C4-41 62-42 82-16Q93 7 61 16C13 43-11 17-48 7C-75 1-83 23-110 21Q-95 9-85 0L-106-19Z",
      ivory,
      ink,
      3,
    ) +
    path(
      "M-93-14Q-52 6-29-12L-14-21Q-24-6 3 0Q-50 8-74 6L-97 15 -81-1Z M12-31Q44-44 67-27L46-19Q49-5 13-12Z M62-18Q78-26 85-10L60 4 49-6Z",
      tomato,
    ) +
    path("M20-5Q-6-10-26 13Q6 15 20-5 M40 15Q9 14 5 40Q29 37 40 15Z", gold, ink, 2) +
    dot(65, -10, 6, ink) +
    dot(67, -12, 2, ivory) +
    pen("M51 4Q43 10 47 17M79 4Q98-2 92 16", ink, 2);
  return body;
}
function poker(index) {
  const c = index === 1 ? ink : tomato;
  const heart = path("M0-10C-25-48-59-10 0 29C59-10 25-48 0-10Z", c);
  const symbol = [
    heart,
    place(0, 0, heart, 1, 180) + path("M-3 2Q0 15-12 23H12Q0 15 3 2Z", c),
    path("M0-33 22 0 0 33 -22 0Z", c),
  ][index];
  return (
    rect(-53, -70, 106, 145, ivory, 9, ink, 3) +
    rect(-47, -63, 94, 132, "none", 6, c, 1) +
    place(0, 0, symbol, 1.27) +
    place(-32, -44, symbol, 0.35) +
    place(32, 46, symbol, 0.35, 180)
  );
}
function rice() {
  return (
    rect(0, 0, 900, 300, "#e38b46") +
    dot(432, 166, 143, "#ffdb88") +
    cloud(681, 76, 0.74, "#ffdc98") +
    cloud(229, 123, 0.87, "#f8bc65") +
    flock(583, 47, 0.75, "#783926") +
    ridge(236, 114, "#b65b35", 228, 900) +
    ridge(243, 89, "#673c35", 831, 900) +
    rect(0, 237, 900, 63, "#287776") +
    ripples(900, 239, 61, 61, 35, "#8eb390") +
    place(211, 199, fish(), 0.93, -27) +
    place(681, 162, fish(), "-1.12 1.12", 24) +
    repeat(3, (i) => place(393 + i * 52, i === 1 ? 129 : 151, poker(i), 1.23, -22 + i * 22)) +
    place(
      452,
      245,
      path("M-80-61 -56-45 -41-55 -20-28 0-67 21-28 40-55 53-45 80-61 59-3 -59-3Z", gold, ink, 4) +
        rect(-62, -9, 124, 16, "#b5412a", 7, ink, 4) +
        place(0, -24, star(17, ivory, 4, 0.49, ink, 2)),
      1,
      -5,
    ) +
    place(
      450,
      277,
      mirror(
        repeat(16, (i) => place(-450 + i * 13, 5, grass(i % 3 ? gold : tomato), 1.1, i * 2 - 30)),
      ),
    )
  );
}

function crane() {
  return (
    path(
      "M-77 142C26 140-11 9 38-42C42-46 55-59 91-46L160-37 92-22Q63-21 52-4T49 80Q50 142-3 176H-73Z",
      ink,
      ink,
      3,
    ) +
    path("M-79 144C30 139-13 18 38-42Q55-55 77-48L88-39Q34-34 29 26Q31 128-28 157Z", ivory) +
    path("M30-31Q47-68 84-48L94-39Q52-54 30-31Z", tomato) +
    path("M85-41 181-31 86-25Z", "#996333", ink, 2) +
    pen("M89-34 172-31", gold, 2) +
    dot(70, -35, 5, ivory) +
    dot(71, -35, 3, ink) +
    path("M-161 209Q-118 124-53 129Q-3 119 17 172Q40 207 12 238Z", ivory, ink, 3) +
    pen("M-107 162Q-61 129-24 153 M-115 178Q-73 145-38 164", sand, 4)
  );
}
function chessPiece(d, c) {
  return (
    dot(0, 6, 60, "#a36135", ink, 3) +
    dot(0, 0, 60, "#f9da99", ink, 3) +
    dot(0, 0, 52, ivory, c, 3) +
    dot(0, 0, 46, "none", c, 1) +
    pen(d, c, 6)
  );
}
function chess() {
  return (
    rect(0, 0, 900, 300, "#e8dfb2") +
    dot(339, 144, 102, "#df6844") +
    cloud(242, 139, 0.69, ivory) +
    cloud(637, 82, 0.58, ivory) +
    flock(501, 80, 0.72, pine) +
    ridge(300, 162, "#91b297", 237, 900) +
    ridge(300, 99, "#478578", 21, 900) +
    place(679, 188, pavilion("#593c26", "#244e42", "#ffdf96"), 0.62) +
    place(274, 103, crane(), 1.09) +
    place(564, 200, chessPiece("M-28-18H29 M-8-30 -25 5H26 M-31 18H30 M4-8V32", ink), 1, -8) +
    place(
      447,
      152,
      chessPiece(
        "M-17 10V-23L13-29 M-17-12H25 M12-12V10 M-31 10H31 M-11 20 -26 31 M11 20 25 31",
        tomato,
      ),
      1.15,
      13,
    ) +
    place(0, 320, spray(pine, 67), 1.21, -15) +
    place(901, 307, spray(pine, 75), "-1.34 1.21", 11) +
    place(746, 215, blossom, 1.3) +
    place(702, 237, blossom, 0.85)
  );
}

function tile(n) {
  const c = n === 0 ? pine : n === 1 ? tomato : "#1d6685";
  const symbol = dot(0, 0, 13, c) + dot(0, 0, 8, "none", ivory, 2) + dot(0, 0, 3, ivory);
  return (
    rect(-48, -62, 96, 142, pine, 10, ink, 3) +
    rect(-48, -69, 96, 134, ivory, 10, ink, 3) +
    rect(-42, -63, 84, 121, "none", 8, sand, 2) +
    [
      repeat(3, (i) =>
        repeat(2, (j) =>
          place(
            -23 + j * 46,
            -38 + 38 * i,
            rect(-5, -14, 10, 28, pine, 4) +
              pen("M-7 0H7", tomato, 3) +
              pen("M-2-10V-4", ivory, 1.8),
          ),
        ),
      ),
      place(0, 0, symbol, 2) +
        repeat(8, (i) => place(0, 0, place(0, 36, star(7, gold, 4, 0.5, ink, 1)), 1, i * 45)),
      place(-19, -34, symbol) + symbol + place(19, 34, symbol),
    ][n]
  );
}
function blossomTable() {
  return (
    rect(0, 0, 900, 300, "#518e86") +
    dot(449, 160, 128, "#ffd596") +
    cloud(279, 140, 0.95, "#b9d49a") +
    cloud(682, 169, 1.16, "#a4c492") +
    place(187, 120, fish(), 0.86, -34) +
    place(689, 202, fish(), "-1 1", 18) +
    path("M0 260Q127 212 232 242T498 244T900 243V300H0Z", "#1b5b55") +
    ripples(900, 265, 36, 62, 28, "#56998b") +
    repeat(3, (i) => place(354 + i * 89, i === 1 ? 135 : 169, tile(i), 1.14, -14 + i * 14)) +
    place(450, 300, mirror(place(-450, 0, spray(pine, 8), 0.89))) +
    place(276, 231, blossom, 1.4) +
    place(305, 265, blossom, 0.59) +
    place(698, 98, blossom, 1.2) +
    place(735, 124, blossom, 0.78) +
    place(735, 157, blossom, 0.39)
  );
}
function panda() {
  return (
    rect(0, 0, 900, 300, "#b6c982") +
    dot(461, 145, 130, "#ffe2aa") +
    ridge(300, 152, "#73a379", 77, 900) +
    ridge(300, 97, "#286450", 89, 900) +
    repeat(8, (i) =>
      place(
        i > 3 ? 611 + (i - 4) * 105 : i * 110,
        0,
        rect(-11, -60, 23, 401, i % 2 ? pine : "#468269") +
          repeat(4, (j) => rect(-13, j * 110 + 20, 27, 5, "#bad283")),
        1,
        i % 2 ? 12 : -12,
      ),
    ) +
    place(90, 47, spray(pine, 52), 1.32, 45) +
    place(767, 21, spray(pine, 2), "-1.1 1", -35) +
    place(450, -16, animal("panda", 5), 1.18) +
    place(291, 187, tile(0), 0.87, -17) +
    place(616, 214, tile(2), 0.94, 22) +
    place(15, 293, spray("#143e39", 23), 0.81, 4) +
    place(913, 301, spray("#143e39", 51), "-.8 .85", 11)
  );
}

export function prints() {
  const art = [fog, fuse, rice, chess, blossomTable, panda]
    .map((scene, i) => place((i % 2) * 900, Math.floor(i / 2) * 300, frame(scene(), i)))
    .join("\n");
  return svg(1800, 900, "雨港、工房、丰年、棋亭、锦鲤、竹林", art, "", "", 1.5);
}

export function avatars() {
  const figures = ["lynx", "fox", "cat", "panda", "badger"];
  const art = repeat(6, (i) => {
    const bg = ["#aa4039", "#1e5362", "#e19737", "#86b392", "#bc7241", "#65887c"][i];
    const body =
      i === 5 ? place(37, 96, crane(), 0.9) : place(80, 3, animal(figures[i], 5 - i * 2), 0.65);
    return place(
      i * 160,
      0,
      clip(`portrait${i}`, rect(0, 0, 160, 160, ink), rect(0, 0, 160, 160, bg) + body),
    );
  });
  return svg(960, 160, "六位桌友", art);
}

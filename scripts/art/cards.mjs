// SPDX-License-Identifier: AGPL-3.0-only
// 日、月、星、魔术师、牌背。识别标志放在左上角和正中，扇开手牌仍有完整角标。
import {
  dark,
  dot,
  gold,
  gradient,
  ink,
  ivory,
  mirror,
  oval,
  path,
  pattern,
  pen,
  place,
  rect,
  ref,
  repeat,
  star,
  svg,
} from "./draw.mjs";

const bronze = "#914824";
const sun =
  star(52, "#ed5833", 12, 0.67, bronze, 2) +
  dot(0, 0, 29, "#ffb433", bronze, 2) +
  dot(0, 0, 22, "#ffde54") +
  path("M-18-7Q-12-23 5-18Q-11-13-13-5Z", ivory);
const moon =
  path("M16-45C-12-12-4 24 45 15A47 47 0 1 1 16-45Z", "#266da3", ink, 2) +
  path("M-7-36Q-50 18 21 31Q-15 52-37 9Q-43-17-7-36Z", "#70dcdf") +
  place(25, -15, star(16, gold, 4, 0.45, bronze, 2));
const compass =
  star(52, "#169587", 8, 0.39, ink, 2) +
  star(43, "#92f9c7", 4, 0.32, ink, 2) +
  dot(0, 0, 12, gold, ink, 2) +
  dot(0, 0, 6, ivory);
const magician = place(
  0,
  4,
  oval(0, 25, 48, 14, "#382250", dark, 3) +
    path("M-34 23Q-26-31 18-49L37-43Q8-35 34 23Q0 32-34 23Z", "#7953b1", dark, 3) +
    path("M-29 8Q0 16 28 7L33 20Q0 28-32 21Z", gold, dark, 2) +
    place(1, -10, star(17, ivory, 5, 0.4)) +
    place(-38, -21, star(15, gold, 4, 0.35, bronze, 2)) +
    place(39, -10, star(10, gold, 4, 0.3, bronze, 2)),
  1,
  -12,
);
const rose =
  dot(0, 0, 46, "none", gold, 2) +
  dot(0, 0, 39, "none", gold, 1) +
  star(54, bronze, 8, 0.45, gold, 2) +
  star(51, gold, 4, 0.28) +
  star(29, "#203746", 4, 0.4) +
  dot(0, 0, 6, ivory);
export const emblems = [sun, moon, compass, magician, rose];

function card(i) {
  const back = i === 4;
  const edge = back ? gold : bronze;
  const color = back ? "#11293a" : "#fff2cd";
  const ring = back ? "#26485b" : "#ffdfa5";
  const icon = emblems[i];
  const side = mirror(
    pen("M-68-49V-27L-73-17M-68 49V27L-73 17", edge, 2) + place(-68, 0, star(8, edge, 4, 0.5)),
  );
  const corner = place(-56, -72, icon, 0.33);
  const decoration =
    mirror(pen("M-33-84H-14L-7-78M-28-77H-16M-29-70H-25", edge, 2)) +
    pen("M-66 82H-37L-44 73H-58V62M-53 77H-48M-53 59H-47", edge, 2) +
    place(0, -81, star(9, edge, 4, 0.48));
  const ends = decoration + corner + place(0, 0, decoration + corner, 1, 180);
  return (
    rect(-79, -95, 158, 190, ref(back ? "ocean" : "paper"), 14, dark, 2) +
    rect(-74, -90, 148, 180, back ? ref("weave") : "none", 11, edge, 2) +
    dot(0, 0, 60, ring, edge, 1.7) +
    dot(0, 0, 56, color, edge, 1) +
    side +
    ends +
    icon
  );
}
export function cards() {
  const defs =
    gradient("paper", ["#fffdf2", "#f4d294", "#ffefc4", "#ffe6af"]) +
    gradient("ocean", ["#184157", "#102235", "#265268"]) +
    pattern("weave", 18, 18, pen("M0 9 9 0 18 9 9 18Z", "#416271", 1) + dot(9, 9, 1.8, "#6e796e"));
  return svg(
    800,
    192,
    "雨港 · 太阳、月亮、星星、魔术师和牌背",
    repeat(5, (i) => `${place(80 + i * 160, 96, card(i))}\n`),
    defs,
    "none",
  );
}

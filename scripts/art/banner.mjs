// SPDX-License-Identifier: AGPL-3.0-only
// 独立绘制的标题描线，不从本机提取字体轮廓。

import { emblems } from "./cards.mjs";
import {
  dot,
  fade,
  gold,
  gradient,
  ink,
  ivory,
  mirror,
  pen,
  place,
  rect,
  ref,
  star,
  svg,
} from "./draw.mjs";
import { cloud, ridge, ripples, sailboat } from "./land.mjs";
import { animal } from "./portraits.mjs";

const glyphs = {
  O: "M0-34C-34-34-34 34 0 34S34-34 0-34Z",
  D: "M-20-33H-5Q23-33 23 0T-5 33H-20ZM-25-33H-14M-25 33H-14",
  Y: "M-25-33 0 4 24-33M0 4V33M-9 33H9",
  S: "M19-22Q9-39-10-32C-25-26-24-11-12-6L10 4C35 16 15 42-11 32Q-18 29-22 22",
  E: "M20-26V-33H-20V33H20V26M-19-1H11",
  I: "M-15-33H15M0-33V33M-15 33H15",
  A: "M-25 33 0-33 25 33M-16 11H16",
  G: "M19-23C6-43-25-35-25 0C-25 28-8 44 21 28V5H5",
  M: "M-25 33V-33L0 10 25-33V33",
};
function line(word, pitch, width, color) {
  return [...word]
    .map((c, i) => place((i - (word.length - 1) / 2) * pitch, 0, pen(glyphs[c], color, width)))
    .join("");
}
function title() {
  const row = line("ODYSSEIA", 74, 8, ivory);
  return (
    place(0, 0, place(1, 4, line("ODYSSEIA", 74, 11, "#10212e")) + row) +
    place(0, 85, line("GAMES", 95, 9, gold), 0.64) +
    mirror(pen("M-286 84H-182M-260 93H-194", gold, 2) + place(-169, 84, star(10, ivory)))
  );
}
function badge(index) {
  return (
    rect(-46, -59, 92, 126, ivory, 8, ink, 4) +
    rect(-40, -53, 80, 114, "none", 6, "#b9683b", 2) +
    place(0, 2, emblems[index], 0.72)
  );
}
export function banner() {
  const defs =
    gradient("haze", ["#122f39d4", "#122f39bb", "#122f3900"], "radial") +
    gradient("sky", ["#0f3142", "#206169", "#f0bd70"]) +
    gradient("water", ["#236767", "#113244"]);
  const art =
    rect(0, 0, 1280, 284, ref("sky")) +
    dot(203, 136, 115, gold) +
    dot(1101, 149, 116, gold) +
    fade(0.48, cloud(186, 139, 1.25, ivory) + cloud(1051, 164, 1.72, ivory)) +
    ridge(271, 126, "#478675", 192, 1280) +
    ridge(271, 74, "#22605a", 82, 1280) +
    rect(0, 267, 1280, 93, ref("water")) +
    ripples(1280, 268, 80, 100, 28, "#7da987") +
    place(
      640,
      150,
      rect(-453, -159, 906, 356, ref("haze")) +
        title() +
        place(0, -63, sailboat(ivory, ink), 0.53) +
        mirror(
          place(-222, -88, star(12, ivory)) +
            place(-163, -69, star(6, gold)) +
            place(-83, -104, star(7, ivory)) +
            place(-295, 148, star(12, gold)) +
            place(-140, 160, star(6, ivory)),
        ),
    ) +
    place(165, 30, animal("fox", -4), 1.06) +
    place(1100, 26, animal("cat", 5), 1.07) +
    place(76, 312, badge(0), 1.15, -17) +
    place(158, 316, badge(2), 1.21, 9) +
    place(1103, 325, badge(3), 1.19, -13) +
    place(1190, 315, badge(1), 1.14, 10) +
    rect(13, 13, 1254, 334, "none", 18, gold, 2);
  return svg(1280, 360, "Odysseia Games", art, defs);
}

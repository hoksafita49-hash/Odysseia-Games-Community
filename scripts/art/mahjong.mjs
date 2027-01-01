// SPDX-License-Identifier: AGPL-3.0-only
// 每格 800×400。中段让给由游戏绘制的中文题字，四边留黑给滤色与裁切。
import {
  clip,
  def,
  dot,
  fade,
  fmt,
  gold,
  gradient,
  ivory,
  layer,
  mirror,
  oval,
  path,
  pen,
  place,
  rect,
  ref,
  repeat,
  star,
  svg,
  use,
} from "./draw.mjs";
import { cloud } from "./land.mjs";

const colors = [
  "#6dbbef",
  "#49e2af",
  "#bf8bff",
  "#fb794b",
  "#fa4542",
  "#ffb739",
  "#ff8494",
  "#48f4b5",
  "#fb6746",
  "#8ceb73",
  "#6cbbff",
  "#56e4c7",
  "#66ace9",
  "#fc78ae",
  "#fe9248",
  "#ff5429",
];
const flame = (c) =>
  path(
    "M0 0Q-69-16-28-73Q-34-41-17-40Q-28-86 11-120Q-3-78 27-67Q52-45 40-24Q34-8 0 0Z",
    c,
    gold,
    2,
  ) + path("M0-7Q-31-22-8-48Q-8-29 10-68Q37-18 0-7Z", ivory);
function leaf(c) {
  return path("M0 0Q-45-23 0-82Q43-32 0 0Z", c, ivory, 1.6) + pen("M0-61Q-13-32 0-9", gold, 3);
}
const petal = (c) =>
  path("M0 0C-74-41-9-126 0-86C30-111 54-47 0 0Z", c, ivory, 3) +
  pen("M0-4 -14-46M0-8 6-58", gold, 2);
const flower = (c) =>
  repeat(5, (i) => place(0, 0, petal(c), 1, i * 72)) +
  dot(0, 0, 19, gold, ivory, 2) +
  repeat(8, (i) => place(0, 0, dot(0, -21, 4, ivory), 1, i * 45));
const lotus = (c) =>
  mirror(repeat(3, (i) => place(0, 0, leaf(c), 1.18 - i * 0.12, 25 + i * 31))) +
  leaf(c) +
  dot(0, -11, 10, gold, ivory, 2);
const coin = (c) =>
  dot(0, 0, 46, "#59412a", gold, 5) +
  dot(0, 0, 37, "none", c, 4) +
  rect(-10, -10, 20, 20, "#20141b", 1, ivory, 4) +
  repeat(8, (i) => place(0, 0, place(0, -25, star(5, ivory)), 1, i * 45));
const ripple = (c) =>
  path(
    "M-130 7Q-53 34-38-14C-15-92 70-78 61-23C47 25 4 5 14-17C21-33 41-19 29-13C61-25 2-53 4-12C3 13 51 17 98-4Q-21 75-130 7Z",
    c,
    ivory,
    2,
  ) + pen("M-87 30Q-10 57 92 12", gold, 2);
const arc = (n, r, from, to, node) =>
  repeat(n, (i) => {
    const a = from + ((to - from) * i) / (n - 1),
      t = (a * Math.PI) / 180;
    return place(fmt(Math.sin(t) * r), fmt(-Math.cos(t) * r * 0.55), node, 1, fmt(a));
  });
const bead = (c) => dot(0, 0, 10, c, ivory, 2) + dot(-2, -2, 3, ivory);
const charm = (c) => place(0, 0, star(35, c, 8, 0.52, gold, 3) + dot(0, 0, 10, ivory, gold, 4));
function motif(i, c) {
  switch (i) {
    case 0:
      return place(0, -62, lotus(c), 1.14) + mirror(place(206, -70, cloud(0, 0, 0.65, c)));
    case 1:
      return mirror(place(197, 78, ripple(c), 1.08, 7)) + place(0, -101, cloud(0, 0, 1, gold));
    case 2:
      return (
        arc(13, 274, -166, 166, place(0, 0, charm(c), 0.67)) +
        place(0, 116, star(41, gold, 8, 0.35))
      );
    case 3:
      return (
        mirror(place(176, -95, charm(c))) +
        place(0, -111, charm(c), 1.7) +
        arc(10, 236, 110, 250, bead(c))
      );
    case 4:
      return mirror(place(243, -41, flame(c), 0.88, 24) + place(189, 117, flame(c), 0.85, 80));
    case 5:
      return arc(18, 260, -170, 170, place(0, 0, coin(c), 0.39)) + place(0, -77, lotus(c), 0.88);
    case 6:
      return (
        mirror(place(208, 47, flower(c), 0.72) + place(246, -70, flower(c), 0.38)) +
        arc(7, 225, -51, 51, place(0, 0, bead(c), 1.38))
      );
    case 7:
      return mirror(
        arc(7, 250, 23, 156, place(0, 0, lotus(c), 0.49)) + place(42, 124, star(35, gold, 4, 0.33)),
      );
    case 8:
      return mirror(place(221, 46, flame(c), 1.18, 34)) + place(0, 100, lotus(gold), 0.66, 180);
    case 9:
      return (
        mirror(arc(6, 202, 52, 134, place(0, 0, leaf(c), 0.96, 22))) + place(0, -74, lotus(c), 0.72)
      );
    case 10:
      return mirror(
        place(241, 0, star(101, c, 6, 0.23, gold, 3)) +
          place(243, 0, star(63, ivory, 8, 0.48)) +
          place(236, -101, star(42, ivory, 4, 0.29)),
      );
    case 11:
      return (
        mirror(
          place(
            210,
            -112,
            pen("M0 0V110C0 223 112 199 94 114M94 114 75 158", gold, 11) +
              dot(0, -9, 13, c, ivory, 5),
          ),
        ) + place(0, 130, ripple(c), 0.73)
      );
    case 12:
      return (
        mirror(place(227, 74, ripple(c)) + place(172, 107, ripple(c), 0.78)) +
        place(0, -106, bead(gold), 4)
      );
    case 13:
      return (
        place(0, -86, flower(c), 0.86) +
        mirror(place(198, 44, flower(c), 0.73, -11) + place(266, -50, flower(c), 0.41))
      );
    case 14:
      return (
        mirror(place(224, 49, flame(c), 1.4, 24) + place(292, -2, star(52, ivory, 8, 0.34))) +
        place(0, -106, star(63, c, 6, 0.47, ivory, 4))
      );
    default:
      return (
        mirror(
          place(226, -54, star(83, c, 9, 0.36, gold, 2)) + place(189, 81, star(76, gold, 10, 0.44)),
        ) + place(0, -60, flame(c), 0.93)
      );
  }
}
export function atlas(group) {
  let defs =
    '<filter id="aura" x="-25%" y="-25%" width="150%" height="150%"><feGaussianBlur stdDeviation="7"/></filter>';
  const body = repeat(4, (j) => {
    const i = 4 * group + j,
      c = colors[i],
      id = `ornament${i}`;
    defs += gradient(`glow${i}`, [`${c}77`, `${c}29`, `${c}00`], "radial");
    const border =
      fade(0.68, oval(0, 0, 277, 114, "none", c, 3) + oval(0, 0, 282, 122, "none", gold, 1.7)) +
      mirror(place(311, 0, star(21, ivory)) + place(346, 0, star(11, gold)));
    defs += def(id, border + motif(i, c));
    const glow = rect(-384, -190, 768, 380, ref(`glow${i}`));
    const tile = glow + layer(use(id), 'filter="url(#aura)"') + use(id);
    return place(
      400 + (j % 2) * 800,
      200 + Math.floor(j / 2) * 400,
      clip(`cell${j}`, rect(-384, -187, 768, 374, ivory), tile),
    );
  });
  return svg(1600, 800, `麻将光绘 ${group}`, rect(0, 0, 1600, 800, "#000") + body, defs);
}

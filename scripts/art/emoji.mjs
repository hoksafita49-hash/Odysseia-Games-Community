// SPDX-License-Identifier: AGPL-3.0-only
// 「航海小狐」表情顺序对应 roomEmojiNames。保留眉眼和爪尖轮廓，缩到 36 像素也能分辨。
import { dot, ink, ivory, mirror, oval, path, pen, place, star, svg } from "./draw.mjs";

const coat = "#ed7935",
  rose = "#e95158",
  sky = "#65d9f6";
const stroke = (d, w = 2.8) => pen(d, ink, w);
const spot = (x, y, size = 2.4) => dot(x, y, size, ink);
const shape = (d, c) => path(d, c, ink, 2.2);
const spark = (x, y) => place(x, y, star(7, "#ffe374", 4, 0.38, ink, 1.7));
const pair = (body) => place(32, 0, mirror(body));
const paw = (x, y, deg = 0) =>
  place(x, y, oval(0, 0, 6, 8, ivory, ink, 2) + stroke("M-2 -3v2M2 -3v2", 1.35), 1, deg);
const ears = pair(shape("M8 18Q24 0 25 9L24 29Z", coat) + path("M14 18 22 11 21 22Z", ink));
const eyes = pair(spot(10, 30, 2.8));
const shut = pair(stroke("M6 31q4-8 9 0"));
const down = pair(stroke("M5 29q5 7 11-1"));
const flat = pair(stroke("M6 30h9"));
const smile = stroke("M25 39q7 8 14 0", 2.3);
const mouth = shape("M23 38Q32 40 41 38 32 56 23 38Z", rose);
const worry = stroke("M26 43q6-6 12 0", 2.2);
const cheek = pair(oval(16, 36, 4, 2.5, "#ff9280"));
const shine = pair(dot(10, 30, 5, ink) + dot(8, 28, 1.9, "white") + dot(12, 32, 1.2, "white"));
const fox =
  shape("M9 28Q12 13 32 13T55 28L61 35 56 36 59 41Q48 53 32 54 16 53 5 41L8 36 3 35Z", coat) +
  path("M7 37Q16 29 32 36Q49 29 57 37L54 37 57 41Q32 65 7 41L10 37Z", ivory) +
  path("M28 34Q32 32 36 34 32 40 28 34Z", ink) +
  pair(path("M6 22Q10 18 14 22Q10 24 6 22Z", ivory));
const tears = pair(shape("M8 33H13L16 51Q11 56 5 51Z", sky) + pen("M10 36 9 47", ivory, 1.6));
const wave = place(
  49,
  44,
  shape("M-6 7Q-11-6-8-7L-5-5Q-5-16-1-13L1-7Q3-16 6-11L6-5Q11-11 11-5L9 4Q4 13-6 7Z", ivory),
  1,
  23,
);
const poses = [
  ["开心", shut + cheek + smile + spark(8, 16)],
  ["大笑", pair(stroke("M14 25 6 30 14 32")) + mouth + cheek + spark(54, 9)],
  ["大哭", down + shape("M24 45Q32 31 40 45Z", rose) + tears],
  [
    "震惊",
    pair(dot(10, 28, 6, "white", ink, 1.5) + spot(10, 28, 2)) +
      oval(32, 43, 4, 5, ink) +
      stroke("M29 3l2 6m6-6-1 5"),
  ],
  ["无语", flat + stroke("M26 41H38") + spot(26, 7, 1.7) + spot(32, 7, 1.7) + spot(38, 7, 1.7)],
  [
    "生气",
    eyes +
      pair(stroke("M5 27 15 23")) +
      worry +
      pen("M42 11q3 2 6 0q-1 4 1 6m-8-2q4 1 5 5", rose, 3),
  ],
  ["偷笑", shut + smile + cheek + paw(34, 44, -35) + spark(53, 33)],
  ["鼓掌", eyes + mouth + paw(35, 48, 33) + paw(46, 50, 51) + stroke("M51 34l4-4m0 9 5-1", 2.4)],
  [
    "自闭",
    down +
      worry +
      pair(stroke("M7 17v6M12 16v5M17 15v4", 1.6)) +
      pair(oval(12, 51, 8, 4, ivory, ink, 2)),
  ],
  [
    "疑惑",
    eyes +
      stroke("M27 43q3-3 9-3") +
      pen("M40 12q1-7 7-7 10 1 5 9l-5 4v2", ivory, 7) +
      stroke("M40 12q1-7 7-7 10 1 5 9l-5 4v2", 4) +
      dot(47, 26, 3.9, ivory) +
      spot(47, 26, 2.3),
    -8,
  ],
  [
    "打瞌睡",
    down +
      oval(32, 42, 4, 3, ink) +
      shape("M35 42q9-16 17-5 3 12-17 5Z", sky) +
      stroke("M43 7h9l-9 10h10", 2.5),
  ],
  ["求饶", shine + worry + paw(29, 49, 10) + paw(36, 49, -10)],
  [
    "叉腰",
    pair(stroke("M6 31 14 27")) +
      smile +
      pair(shape("M13 49Q27 35 29 49L22 57 17 54 20 49Z", ivory)),
  ],
  [
    "害羞",
    down +
      cheek +
      smile +
      pair(pen("M13 35l-1 3m5-3-1 3m5-3-1 3", rose, 1.5)) +
      paw(14, 46, -27) +
      paw(50, 46, 27),
  ],
  [
    "比耶",
    spot(21, 30, 3) +
      stroke("M46 26 39 30 46 32") +
      mouth +
      shape("M45 45Q36 31 43 33L50 40Q53 25 57 32L55 41Q63 50 52 56Q40 54 45 45Z", ivory) +
      spark(9, 19),
  ],
  ["拜拜", shut + mouth + wave + stroke("M55 25q6 1 7 6M55 20q4 1 6 3", 2)],
];
export const emojis = poses.map(([name, expression, tilt]) =>
  svg(64, 64, name, place(32, 32, place(-32, -32, ears + fox + expression), 1, tilt)),
);

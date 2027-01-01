// SPDX-License-Identifier: AGPL-3.0-only
// 以鼻梁为中线，三位港口牌客的耳廓、眼形、斑纹与外套分别绘制。另有封面专用的猫和熊猫。
import {
  dark,
  dot,
  gold,
  ink,
  ivory,
  mirror,
  oval,
  path,
  pen,
  place,
  rect,
  star,
  svg,
} from "./draw.mjs";

const skins = {
  fox: ["#ec7432", "#ac3429", "#ffac45", "#225961", "#0c3140", "#55d9bd"],
  lynx: ["#d69a56", "#843f33", "#ffdc8b", "#8f3833", "#4b1e2b", "#97e6e4"],
  badger: ["#617989", "#26364d", "#ffddad", "#503654", "#2b253b", "#ffb844"],
  cat: ["#31465a", "#112235", "#617d82", "#ab492b", "#52212e", "#82e8bf"],
  panda: ["#fff1ce", "#dfc18d", "#fffbd9", "#bb4129", "#7b2c23", "#d89944"],
};

function coat(c, shadow, animal) {
  const lapel =
    path("M0 318 -136 318Q-132 236-96 222L-62 202 -72 179 -24 206 0 220Z", c, dark, 5) +
    path("M-136 318Q-120 276-97 269L-95 255 -77 285 -25 318Z", shadow) +
    path("M-12 316 -87 261 -77 244 -100 232 -71 203 -32 227Z", shadow, dark, 3) +
    pen("M-18 308 -81 259 -70 242 -91 231 -70 210 M-124 278Q-117 250-101 244", gold, 3) +
    dot(-101, 287, 7, gold, dark, 2) +
    dot(-101, 287, 3, shadow) +
    pen("M-127 313 -110 301 -96 314 -79 303 -66 316", gold, 2);
  const bib =
    path("M-66 198Q0 181 62 202L27 288 0 316 -39 274Z", ivory, dark, 3) +
    pen("M-27 235 0 295 31 233 M-22 228 0 275 21 231", "#d09363", 3);
  const scarf = animal === "panda" ? "#2d8874" : animal === "lynx" ? "#183849" : "#bc3932";
  return (
    mirror(lapel) +
    bib +
    mirror(
      path("M-8 248Q-67 218-54 251L-42 278Q-34 283-8 263Z", scarf, dark, 3) +
        pen("M-18 256 -41 245M-39 270 -18 260", gold, 2),
    ) +
    place(0, 254, star(17, gold, 4, 0.68, dark, 3)) +
    dot(0, 254, 6, ivory)
  );
}
function ears(animal, main, shade, accent) {
  if (animal === "badger" || animal === "panda")
    return mirror(
      dot(-73, 83, 37, ink, dark, 5) +
        dot(-73, 83, 22, animal === "badger" ? shade : "#774044") +
        pen("M-99 85Q-102 50-69 55", animal === "panda" ? "#466064" : accent, 4),
    );
  const tuft = animal === "lynx" ? path("M-104 76 -118 5 -98 37 -92 11 -86 62Z", dark) : "";
  return mirror(
    tuft +
      path("M-99 119Q-115 60-103 22Q-72 23-24 72Z", main, dark, 5) +
      path("M-95 102Q-105 63-98 34Q-68 43-45 75Z", shade) +
      path("M-91 93 -94 49 -55 75 -71 79 -71 70Z", "#7a3539") +
      path("M-91 97 -87 71 -80 83 -78 68 -69 81 -66 71 -56 86Z", ivory) +
      pen("M-101 54 -98 29 -83 36", accent, 3),
  );
}
function face(animal, main, shade, accent) {
  const pale = ivory;
  const rounded = animal === "panda" || animal === "cat";
  const base = rounded
    ? "M-99 144Q-100 61-5 60Q100 52 99 149Q104 219 0 228Q-107 221-99 144Z"
    : "M-86 114Q-67 52 0 59Q65 54 86 114L109 137 100 141 122 166 106 166 112 185Q94 187 82 199L87 206 72 205Q37 214 0 237Q-28 219-75 206L-88 207 -81 200 -111 185 -106 173 -119 173 -104 149 -112 146Z";
  let art =
    path(base, main, dark, 5) +
    mirror(
      path(
        rounded
          ? "M-88 116Q-105 195-4 222Q-125 210-88 116Z"
          : "M-96 132 -89 164 -108 159 -89 182 -96 181 -76 197 -62 192 -36 213 -11 195Z",
        shade,
      ) + pen("M-78 100Q-48 60-9 65 M-68 96Q-50 79-41 79", accent, 3),
    );
  if (animal === "badger")
    art += mirror(
      path(
        "M0 61Q-27 62-57 83L-27 102 -11 149 -21 165 -70 179 -95 165 -68 195 -41 201 0 230Z",
        pale,
      ) + path("M-85 107Q-43 89-18 151L-37 165 -65 160 -92 143Z", dark),
    );
  if (animal === "panda")
    art += mirror(
      place(-44, 139, oval(0, 0, 28, 39, ink) + pen("M-21 0Q-21-19-13-23", "#425266", 4), 1, 40),
    );
  if (animal === "fox" || animal === "lynx")
    art += mirror(
      path("M-104 150Q-47 147-15 176L-2 186 0 232Q-52 207-74 202L-68 195 -101 183 -88 180Z", pale) +
        path(
          "M-95 172 -47 184 -71 179 -42 192 -63 190 -20 211 -53 205 -81 191 -71 190Z",
          "#e8ba85",
        ),
    );
  if (animal === "cat")
    art += mirror(
      path("M0 129Q-19 171-71 169Q-57 207 0 221Z", pale) +
        path("M-97 154 -67 154 -89 164Z", accent),
    );
  if (animal === "cat" || animal === "lynx")
    art += mirror(
      path("M-58 77 -23 101 -40 73Z M-85 112 -65 121 -78 98Z M-17 65 0 103 0 65Z", shade),
    );
  if (animal === "lynx")
    art += mirror(
      dot(-77, 156, 5, shade) +
        dot(-63, 159, 4, shade) +
        dot(-82, 169, 3, shade) +
        path("M-38 87 -53 94 -66 83 -53 97Z", ink),
    );
  if (animal === "fox")
    art += mirror(
      path("M0 78Q-1 102-18 91Q-3 106 0 128Z", accent) +
        path("M-35 78 -52 93 -41 91 -45 102Z", shade),
    );
  return art;
}
function eye(animal, color) {
  const round = animal === "cat" || animal === "panda";
  const line = round
    ? "M-25 1Q-16-21 0-19Q23-17 21 6Q10 29-14 17Z"
    : "M-33-13Q2-11 22 10Q-13 28-25-4Z";
  const ball =
    path(line, ivory, dark, 4) +
    dot(0, round ? 0 : 4, round ? 16 : 12, color, dark, 2.2) +
    oval(0, round ? 0 : 3, round ? 11 : 7, round ? 14 : 11, dark) +
    dot(3, -2, round ? 4 : 3, ivory) +
    dot(-5, 8, 1.7, ivory) +
    (round
      ? pen("M-28-9Q0-42 23-6", dark, 3)
      : path("M-35-16Q-5-14 22 9Q-6-5-30-8Z", dark, dark, 2));
  return mirror(
    place(-43, 137, ball, 1, animal === "badger" ? -9 : 0) +
      (round ? "" : path("M-69 104Q-41 99-24 121Q-45 111-62 114Z", ivory)) +
      (animal === "lynx" ? pen("M-77 129 -55 145 -50 155", dark, 2.7) : ""),
  );
}
export function animal(kind, tilt = 0) {
  const [main, shade, accent, c, s, iris] = skins[kind];
  const snout =
    mirror(
      oval(-13, 185, 21, 16, ivory) +
        pen("M0 185Q-4 200-19 192", dark, 3) +
        dot(-23, 179, 2, shade) +
        dot(-29, 184, 1.7, shade) +
        dot(-21, 187, 1.4, shade) +
        (kind === "panda"
          ? ""
          : pen("M-47 174Q-73 162-102 166 M-52 179Q-87 171-115 181 M-49 184 -91 195", dark, 1.7)),
    ) +
    (kind === "fox" || kind === "badger" ? pen("M0 196V229", ivory, 2) : "") +
    path("M-15 174Q-15 167 0 167T15 174Q0 195-15 174Z", dark) +
    pen("M-10 172Q-5 169 1 170", ivory, 2.2) +
    pen("M-6 204Q0 208 8 203", shade, 2.2);
  let head =
    ears(kind, main, shade, accent) + face(kind, main, shade, accent) + eye(kind, iris) + snout;
  if (kind === "badger")
    head +=
      dot(42, 140, 29, "none", gold, 3) +
      pen("M69 145Q103 168 90 222", gold, 2) +
      path("M-70 80 -64 35Q0 6 62 35L70 80Z", s, dark, 5) +
      path("M-67 57Q0 32 67 57L70 73Q0 53-70 73Z", c) +
      oval(0, 74, 97, 13, s, dark, 4) +
      pen("M-72 69Q0 57 72 69", gold, 2) +
      place(40, 51, star(15, gold, 6, 0.6));
  if (kind === "lynx")
    head +=
      path("M-72 84Q-91 44-12 36T77 64L61 85Q6 66-72 84Z", c, dark, 4) +
      path("M-72 76Q-4 59 68 76L55 91Q-8 116-72 76Z", s, dark, 4) +
      pen("M-70 77Q-17 94 62 80", gold, 3) +
      place(-7, 57, star(20, gold, 8, 0.55, dark, 3)) +
      dot(-7, 57, 5, c);
  if (kind === "cat")
    head +=
      mirror(
        dot(-32, 85, 24, ink, "#efb152", 6) +
          dot(-32, 85, 17, "#2b7284", dark, 3) +
          pen("M-44 88 -30 74M-35 94 -24 81", "#bafeeb", 4),
      ) + rect(-8, 83, 16, 6, gold, 3);
  if (kind === "fox")
    head += dot(-100, 120, 8, "none", gold, 3) + place(-100, 135, star(9, gold, 4, 0.47, dark, 1));
  return coat(c, s, kind) + place(0, 147, place(0, -147, head), 1, tilt);
}

export function portraits() {
  const people = ["fox", "lynx", "badger"];
  return svg(
    900,
    320,
    "港口牌客 · 赤狐领航员、猞猁船长与獾先生",
    people.map((kind, i) => place(150 + i * 300, 0, animal(kind, [-6, 2, 5][i]))).join("\n"),
    "",
    "none",
  );
}

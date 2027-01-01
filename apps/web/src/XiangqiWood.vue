<script setup lang="ts">
// 原创木雕矢量母版。笔画、河界、木纹均在本文件生成，无外部字体或图片。
defineProps<{ prefix: string }>();

// 每字 64 方，分别雕刻阴影、颜料与刀口反光。键仅用于选择图形。
const glyphs = {
  车: "M8 13Q30 14 56 10M16 23L48 20L47 41L16 43ZM17 33L46 30M5 52L59 48M32 4V60",
  马: "M16 9L51 6M14 9L12 38L55 35Q54 53 49 59L41 55M16 19L47 16M15 28L47 25M31 9L30 35M11 45L5 55M21 45L24 53M32 44L35 51M42 43L45 48",
  炮: "M15 7Q17 40 4 56M5 21L7 31M24 17L17 27M16 38L24 47M37 5Q34 15 25 24M34 14L56 12Q56 34 51 40L46 37M31 25L44 23L43 33L31 34M30 24V49Q30 57 42 56L53 55Q58 54 59 46",
  仕: "M22 6Q15 22 4 31M15 22L14 57M23 30L59 26M41 7L40 51M25 54L56 51",
  士: "M5 29L59 25M32 7V52M12 55L53 52",
  兵: "M45 6Q33 11 16 13L15 40M17 26L51 22M39 25L38 39M5 42L58 38M22 48Q17 55 8 59M40 47Q49 50 55 57",
  卒: "M27 5L34 11M10 18L55 14M21 23Q17 32 8 37M19 28L26 34M45 22L36 34M43 27L54 34M5 45L58 41M32 36V59",
  相: "M5 23L26 19M17 6L16 58M15 24Q11 37 3 44M18 30L25 37M32 15L54 11L53 53L32 55ZM33 28L52 25M33 41L52 38",
  象: "M24 5L9 19M22 10L43 7L34 18M14 21L52 17L51 27L14 30ZM33 20L32 28M29 30Q22 36 7 39M28 32Q40 44 32 60L24 56M30 39L10 49M32 47L10 59M50 32L37 41Q46 51 59 55",
  帅: "M15 8L10 16L22 14L21 27L9 28V16M9 28L7 52M9 38L22 36L21 47L8 49M31 45V20L56 17L55 44L49 41M43 5L42 59",
  将: "M8 11V28L20 26M20 5L19 59M7 40L19 38M11 40Q11 52 5 57M33 9L26 19M31 13L53 7Q46 22 27 27M33 20L36 23M25 37L59 33M48 25V56L41 53M31 43L36 49",
};
// 楚河漢界。左、右分列，中间留出行棋通道。
const river = [
  "M5 11L28 9M17 3L16 27M16 13L4 25M17 14L25 21M34 9L58 7M45 3V25M44 10L33 24M46 11L59 22M11 34L53 30L49 37M32 34L31 54M32 45L46 43M19 41L7 60M17 46Q28 59 59 56",
  "M9 8L18 14M4 25L14 30M6 53L18 38M23 13L60 9M51 11V57L41 54M26 26L40 24L39 40L26 42Z",
  "M5 8L13 14M3 26L11 30M6 53L16 38M20 11L58 8M29 4L30 16M48 3L46 15M25 22L53 20L52 30L25 31ZM23 40L55 38M18 48L60 46M39 21Q42 53 19 60M40 47L57 59",
  "M14 9L50 6L49 29L14 31ZM16 20L48 17M32 8V29M30 31Q21 41 4 45M33 31Q45 41 60 42M24 42Q25 53 15 60M41 41V59",
];

// 多股起伏不同的细纤维沿木材长边排列。固定几何，计时更新不参与生成。
function fibers(count: number, width: number) {
  return Array.from({ length: count }, (_, i) => {
    const x = Math.round((i * width) / count + 2 * Math.sin(i * 137));
    const drift = Math.round(Math.cos(i / 7) * 11);
    return `M${x} 0q${drift} 120 0 240t0 240t0 240t0 240t0 240`;
  }).join("");
}
const fine = fibers(206, 980);
const coarse = fibers(55, 980);
const marks = [
  [1, 2],
  [7, 2],
  [1, 7],
  [7, 7],
  ...[3, 6].flatMap((y) => [0, 2, 4, 6, 8].map((x) => [x, y])),
];
</script>
<template>
<svg class="xv-carving" viewBox="0 0 940 1040" aria-hidden="true" focusable="false">
<defs>
  <linearGradient :id="`${prefix}maple`" x2=".4" y2="1">
    <stop stop-color="#f4c485"/><stop offset=".21" stop-color="#ffe1a8"/>
    <stop offset=".64" stop-color="#f4cc91"/><stop offset="1" stop-color="#eab774"/>
  </linearGradient>
  <linearGradient :id="`${prefix}lip`" x2=".18" y2="1">
    <stop stop-color="#fff1b9"/><stop offset=".21" stop-color="#edb46d"/>
    <stop offset=".75" stop-color="#c38143"/><stop offset="1" stop-color="#935229"/>
  </linearGradient>
  <radialGradient :id="`${prefix}crown`" cx=".32" cy=".23" r=".79">
    <stop stop-color="#fff1c9"/><stop offset=".43" stop-color="#ffe0a6"/>
    <stop offset=".85" stop-color="#f8c780"/><stop offset="1" stop-color="#d78e48"/>
  </radialGradient>
  <linearGradient :id="`${prefix}wall`">
    <stop stop-color="#7b401d"/><stop offset=".15" stop-color="#c17938"/><stop offset=".35" stop-color="#eaa052"/>
    <stop offset=".7" stop-color="#a85724"/><stop offset="1" stop-color="#632e16"/>
  </linearGradient>
  <pattern :id="`${prefix}grain`" width="980" height="1160" patternUnits="userSpaceOnUse">
    <path :d="fine" fill="none" stroke="#893e15" opacity=".075" stroke-width="1.3"/>
    <path :d="coarse" fill="none" stroke="#fff7ce" opacity=".11" stroke-width="4"/>
    <path :d="fine" fill="none" stroke="#fff4cf" opacity=".13" stroke-width="1.6" transform="translate(2,0)"/>
    <g fill="none" stroke="#964710" stroke-width="1.5" opacity=".08">
      <path v-for="n in 7" :key="n" d="M156 60C155 247 205 279 181 375S159 463 167 586M769 397C780 608 737 692 772 791S787 899 784 1022" :transform="`translate(${n*5},0)`"/>
    </g>
  </pattern>
  <g :id="`${prefix}disc`">
    <circle cx="50" cy="53" r="45" :fill="`url(#${prefix}wall)`"/>
    <circle cx="50" cy="47" r="45" :fill="`url(#${prefix}lip)`" stroke="#8d5026" stroke-width="1.3"/>
    <circle cx="50" cy="46" r="42" :fill="`url(#${prefix}crown)`"/>
    <circle cx="50" cy="46" r="41" :fill="`url(#${prefix}grain)`" opacity=".86" transform="rotate(68 50 46)"/>
    <path d="M9 42A41 41 0 0 1 80 18" fill="none" stroke="#fff8cb" stroke-width="2" opacity=".86"/>
    <circle cx="50" cy="47" r="37" fill="none" stroke="#fff3ba" stroke-width="3"/>
    <circle cx="50" cy="46" r="37" fill="none" stroke="currentColor" stroke-width="1.9"/>
    <circle cx="50" cy="46" r="34.2" fill="none" stroke="currentColor" opacity=".76" stroke-width=".8"/>
  </g>
  <g v-for="(d,k) in glyphs" :id="prefix+k" :key="k">
    <use :href="`#${prefix}disc`"/>
    <g transform="translate(22 19) scale(.88 .85) skewX(-1)" stroke-linecap="round" stroke-linejoin="round" fill="none">
      <path :d="d" transform="translate(0,1.5)" stroke="#fff1ba" stroke-width="5.9"/>
      <path :d="d" stroke="currentColor" stroke-width="5.3"/>
      <path :d="d" transform="translate(0,-1)" stroke="#200f06" stroke-width="2.5" opacity=".25"/>
    </g>
  </g>
  <g :id="`${prefix}lines`" fill="none">
    <path v-for="i in 10" :key="i" :d="`M70 ${100*i-30}h800`"/>
    <path v-for="i in 9" :key="`v${i}`" :d="`M${100*i-30} 70v400m0 100v400`"/>
    <path d="M70 470v100M870 470v100M370 70l200 200M570 70L370 270M370 970l200 -200M570 970L370 770"/>
    <g v-for="([x,y],i) in marks" :key="`m${i}`" :transform="`translate(${70+Number(x)*100} ${70+Number(y)*100})`">
      <path v-if="x!==0" d="M-21 -7H-7V-21M-21 7H-7V21"/>
      <path v-if="x!==8" d="M21 -7H7V-21M21 7H7V21"/>
    </g>
    <rect x="62" y="62" width="816" height="916" stroke-width="4"/>
  </g>
</defs>
<rect width="940" height="1040" rx="14" :fill="`url(#${prefix}lip)`"/>
<rect x="9" y="9" width="922" height="1022" rx="7" :fill="`url(#${prefix}maple)`" stroke="#bf8046" stroke-width="2"/>
<rect x="6" y="6" width="928" height="1028" rx="8" :fill="`url(#${prefix}grain)`"/>
<use :href="`#${prefix}lines`" transform="translate(0,1.7)" stroke="#ffeac0" stroke-width="2.6"/>
<use :href="`#${prefix}lines`" stroke="#79401f" opacity=".83" stroke-width="2.35"/>
<g stroke="#783c1a" stroke-linecap="round" stroke-linejoin="round" fill="none" opacity=".84">
  <path v-for="(d,i) in river" :key="i" :transform="`translate(${[184,280,600,696][i]} 489) skewX(-8)`" :d="d" stroke-width="5.3"/>
  <path d="M383 520h65m44 0h65M456 520l14 -9 14 9 -14 9z" stroke-width="2"/>
  <path d="M464 520l6 -4 6 4 -6 4z" fill="#783c1a"/>
</g>
</svg>
</template>

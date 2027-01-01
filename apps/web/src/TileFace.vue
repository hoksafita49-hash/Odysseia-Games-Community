<script lang="ts">
// 保留原孔位编号。八筒、八条单独使用第四行。
const layouts = [
  [4],
  [1, 7],
  [0, 4, 8],
  [0, 2, 6, 8],
  [0, 2, 4, 6, 8],
  [0, 2, 3, 5, 6, 8],
  [0, 1, 2, 3, 5, 6, 8],
  [0, 2, 3, 5, 6, 8, 9, 11],
  [0, 1, 2, 3, 4, 5, 6, 7, 8],
];

function position(i: number, n: number) {
  const x = 24 + ((i % 3) - 1) * (n >= 7 || n === 3 ? 13.5 : 10);
  const row = Math.floor(i / 3);
  const y = n === 8 ? 10.5 + row * 15 : 33 + (row - 1) * (n === 2 || n === 4 ? 13 : 19);
  const scale = n === 8 ? 0.87 : n === 2 || n === 4 ? 1.4 : n === 3 ? 1.24 : 1;
  return `translate(${x} ${y}) scale(${scale})`;
}

const jade = "#075939";
const red = "#ac1725";
const blue = "#12375a";

function ink(i: number, n: number, bamboo: boolean) {
  if (n === 3 || n === 5) return i === 4 ? red : i < 4 ? jade : blue;
  if (n === 6) return i < 3 ? jade : red;
  if (n === 7) return i < 3 ? red : jade;
  if (n === 9) return i < 3 ? blue : i < 6 ? red : jade;
  return bamboo || n === 2 || n === 4 ? jade : blue;
}
</script>

<script setup lang="ts">
import { computed } from "vue";
import { tileName } from "./table-views.js";

const props = defineProps<{ face: number }>();
const rank = computed(() => (props.face % 9) + 1);
const suit = computed(() =>
  props.face < 9 ? "wan" : props.face < 18 ? "dot" : props.face < 27 ? "bamboo" : "honor",
);
</script>

<template>
  <span v-if="Number.isInteger(face) && face >= 0 && face < 34" class="tile mj-ivory">
    <svg viewBox="0 0 48 66" role="img" :aria-label="tileName(face)" focusable="false">
      <title>{{ tileName(face) }}</title>
      <g v-if="suit === 'wan'">
        <text x="24" y="27" font-size="30" fill="#121517">{{ '一二三四五六七八九'[face] }}</text>
        <text x="24" y="58.5" font-size="32" :fill="red">萬</text>
      </g>

      <!-- 一筒的外环、莲瓣和朱芯属于同一枚筒纹。 -->
      <g v-else-if="face === 9" class="mj-mark-dot" transform="translate(24 33)">
        <circle r="18.4" :stroke="jade" stroke-width="3.2" fill="#fff9e8"/>
        <path class="mj-fine" d="M0-15.5a15.5 15.5 0 1 1 0 31a15.5 15.5 0 1 1 0-31"
          stroke="#b48b41" stroke-width="1.5" stroke-dasharray="2 1.04" fill="none"/>
        <path v-for="i in 8" :key="i" :transform="`rotate(${i * 45})`"
          d="M0-14.6Q7.9-10.7 0-5Q-7.9-10.7 0-14.6Z" :fill="i % 2 ? blue : jade"/>
        <path d="M0-5a5 5 0 1 1 0 10a5 5 0 1 1 0-10M0-1.5a1.5 1.5 0 1 0 0 3a1.5 1.5 0 1 0 0-3"
          :fill="red" fill-rule="evenodd"/>
      </g>

      <!-- 幺鸡以一只完整的鸟替代竹条，尾翎、冠羽和羽翼共用一个计数标记。 -->
      <g v-else-if="face === 18" class="mj-mark-bird">
        <path fill="#0b503b" d="M17 36Q14 48 4 61Q16 57 23 46L14 62Q29 56 30 37Z"/>
        <path class="mj-fine" fill="#39af88" d="M10 56L18 43L21 42ZM20 57L26 42L28 43Z"/>
        <path :fill="red" d="M22 16Q11 13 9 5Q16 9 21 9Q17 5 18 3Q25 5 29 13Z"/>
        <path fill="#bd7325" d="M34 15L46 21L33 22Z"/>
        <path fill="#086046" d="M5 44Q15 36 17 23C18 6 35 6 37 18Q37 22 32 26C46 42 24 52 12 43Z"/>
        <path fill="#fff3ce" d="M23 17Q29 11 36 17Q30 15 26 21ZM27 27Q31 25 33 23L32 28Q35 31 35 35Z"/>
        <path fill="#b51f26" d="M28 28Q42 34 32 43Q25 48 20 45Q29 39 28 28Z"/>
        <path :fill="blue" stroke="#fff1cb" stroke-width="1.5"
          d="M5 43Q15 23 25 25Q27 42 5 43Z"/>
        <path fill="#40be99" d="M9 40L21 29L18 35L23 33Q19 39 9 40Z"/>
        <path fill="#111e25" stroke="#fff6d7" stroke-width="1.5"
          d="M30 16a2.7 2.7 0 1 1 0 5.4a2.7 2.7 0 1 1 0-5.4"/>
        <path d="M30 45L29 50L34 51M23 46L22 51L26 52" stroke="#955423"
          stroke-width="1.8" fill="none" stroke-linecap="round"/>
      </g>

      <g v-else-if="face < 27">
        <g v-for="i in layouts[rank - 1]" :key="i" :class="`mj-mark-${suit}`"
          :transform="position(i, rank)" :color="ink(i, rank, suit === 'bamboo')">
          <template v-if="suit === 'dot'">
            <circle r="5.15" stroke="currentColor" stroke-width="2.3" fill="#fffbea"/>
            <path fill="currentColor" d="M0-2.65a2.65 2.65 0 1 1 0 5.3a2.65 2.65 0 1 1 0-5.3"/>
            <path class="mj-fine" d="M-4.4-2.5Q-2-6.1 1.5-4.8" stroke="#ffffff73"
              stroke-linecap="round" stroke-width=".8" fill="none"/>
          </template>
          <g v-else fill="currentColor">
            <path d="M-3.8-6.3Q0-9.8 3.8-6.3L3-2L4.2 0L3 2L3.8 6.3Q0 9.8-3.8 6.3L-3 2L-4.2 0L-3-2Z"/>
            <path stroke="#fff7df" d="M-.6-5.5V-2M-.6 2V5.5M-2.1 0H2.1"
              stroke-width="1.45" stroke-linecap="round"/>
            <path class="mj-fine" stroke="#ffffff75" stroke-width=".7" d="M-2.4-5.5L-2-2M-2 2L-2.4 5.5"/>
          </g>
        </g>
      </g>

      <g v-else-if="face === 33" fill="none" :stroke="blue" stroke-linejoin="round">
        <rect x="7" y="9" width="34" height="48" rx="3" stroke-width="3.5"/>
        <rect x="11.5" y="13.5" width="25" height="39" rx="1" stroke-width="1.6"/>
        <path d="M8 23L21 10M27 10L40 23M8 43L21 56M27 56L40 43" stroke-width="2"/>
        <path class="mj-fine" d="M8 28L13 33L8 38M40 28L35 33L40 38" stroke-width="1.8"/>
      </g>
      <text v-else x="24" y="47" font-size="40" :fill="face === 31 ? red : face === 32 ? jade : '#131c24'">{{ '東南西北中發'[face - 27] }}</text>
    </svg>
  </span>
</template>

<style scoped>
span.tile.mj-ivory {
  --depth: var(--mj-drop, 2px);
  box-sizing: border-box;
  display: block;
  aspect-ratio: 48 / 66;
  border: 1px solid;
  border-color: #fffef8 #dbceaf #bbab8b #f4ecd7;
  border-radius: 11% / 8%;
  background:
    radial-gradient(ellipse at 18% 0, #fff 0%, transparent 56%),
    linear-gradient(145deg, #fffef5 4%, #fff9ee 50%, #f1e7d5);
  box-shadow:
    inset 0 1px 0 #fff,
    inset 1px 0 1px #ffffffb8,
    inset -1px -1px 1px #b6a58562,
    0 calc(var(--depth) * 0.68) #e4d9bb,
    0 var(--depth) #b7a481,
    0 calc(var(--depth) * 1.32) #279a77,
    0 calc(var(--depth) * 1.86) #0b7458,
    0 calc(var(--depth) * 2) #004838,
    1px calc(var(--depth) * 2.5) var(--depth) #00251eb3;
}

.tile.mj-ivory svg {
  display: block;
  width: 100%;
  height: 100%;
  text-anchor: middle;
  font-family: "Kaiti SC", "STKaiti", "KaiTi", "Songti SC", SimSun, serif;
  font-weight: 700;
}

.tile text {
  text-shadow: 0 0.8px 0 #ffffffdc;
}

/* 河牌、副露及记牌器在小尺寸下优先保留孔间留白。 */
:where(.mj-river-grid, .mj-melds, .mj-count) span.tile.mj-ivory {
  border-color: #fffdf0 #e4d9c4 #bcaf95 #f9f1db;
  box-shadow:
    0 1px #d2c2a0,
    0 2px #0a7056,
    0 3px 1px #002a2073;
}

:where(.mj-river-grid, .mj-melds, .mj-count) .mj-fine {
  display: none;
}
</style>

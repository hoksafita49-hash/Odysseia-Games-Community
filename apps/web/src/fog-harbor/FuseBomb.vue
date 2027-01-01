<script setup lang="ts">
import { computed, useId } from "vue";
import { colors, type Player, wires } from "./projection.js";

const props = defineProps<{ player: Player; splash: boolean }>();
// 公开余数不代表颜色或线位。仅本人可见断口，其他人看计数窗。
const cut = computed(() => props.player.cut ?? []);
const showCount = computed(() => (props.player.remainingFuses ?? 3) < 3);
const label = computed(() => {
  const p = props.player;
  if (p.remainingFuses !== undefined) return `剩余 ${p.remainingFuses} 根引线`;
  return p.cut.length ? `已剪${p.cut.map((w) => colors[w]).join("、")}线` : "三根引线完好";
});
const id = useId();
const paint = (name: string) => `url(#${id}-${name})`;
const coat = [
  ["#770e23", "#ff3e35", "#ffb38e"],
  ["#a94b00", "#ffbf11", "#fff9af"],
  ["#092575", "#2487fc", "#9df7ff"],
] as const;
</script>
<template>
  <svg class="fh-bomb" viewBox="0 0 300 186" role="img"
    :aria-label="label">
    <title>三线彩漆弹</title>
    <defs>
      <linearGradient :id="`${id}-tube`" x2="0" y2="1">
        <stop stop-color="#ffcf90"/><stop offset=".05" stop-color="#ff6d47"/>
        <stop offset=".18" stop-color="#fe3523"/><stop offset=".42" stop-color="#ce241c"/>
        <stop offset=".77" stop-color="#72121d"/><stop offset=".94" stop-color="#3e0d16"/>
        <stop offset="1" stop-color="#d34021"/>
      </linearGradient>
      <linearGradient :id="`${id}-strap`" x2="0" y2="1">
        <stop stop-color="#cca691"/><stop offset=".09" stop-color="#534250"/>
        <stop offset=".35" stop-color="#39283a"/><stop offset=".42" stop-color="#755876"/>
        <stop offset=".68" stop-color="#312844"/><stop offset="1" stop-color="#130f1e"/>
      </linearGradient>
      <linearGradient :id="`${id}-gold`" x2=".12" y2="1">
        <stop stop-color="#fffdd0"/><stop offset=".17" stop-color="#ffbd37"/>
        <stop offset=".44" stop-color="#9f490d"/><stop offset=".65" stop-color="#f7940e"/>
        <stop offset="1" stop-color="#542206"/>
      </linearGradient>
      <radialGradient :id="`${id}-lit`" cx=".42" cy=".34" r=".65">
        <stop stop-color="white"/><stop offset=".27" stop-color="#afffda"/>
        <stop offset=".6" stop-color="#10f087"/><stop offset="1" stop-color="#027247"/>
      </radialGradient>
      <radialGradient :id="`${id}-shadow`">
        <stop stop-color="#001019"/><stop offset="1" stop-color="#001019" stop-opacity="0"/>
      </radialGradient>
      <linearGradient v-for="n in wires" :id="`${id}-${n}`" :key="n" x2=".22" y2=".9">
        <stop :stop-color="coat[n][2]"/><stop offset=".25" :stop-color="coat[n][1]"/>
        <stop offset=".66" :stop-color="coat[n][1]"/><stop offset="1" :stop-color="coat[n][0]"/>
      </linearGradient>
    </defs>
    <ellipse cx="150" cy="161" rx="150" ry="25" :fill="paint('shadow')"/>
    <g stroke="#2d1018" stroke-width="3">
      <g v-for="(x,i) in [38,27,16]" :key="x" :transform="`translate(${x} ${55+i*34})`">
        <rect :width="300-2*x" height="45" rx="17" :fill="paint('tube')"/>
        <ellipse cx="13" cy="22" rx="10" ry="20" fill="#89151c" stroke="#ff8550"/>
        <path d="M4 15Q8 -1 20 2H44" stroke="#fff3bb" fill="none" stroke-width="2"/>
      </g>
      <path v-for="n in [0,1]" :key="n" :transform="n?'translate(300 0) scale(-1 1)':undefined"
        d="M59 54H89Q66 98 75 169H45Q34 117 59 54Z" :fill="paint('strap')"/>
      <g v-for="w in wires" :key="w" :transform="`translate(${56+64*w} ${w===1?0:6})`">
        <g v-for="side in [0,60]" :key="side" :transform="`translate(${side} 0)`">
          <rect x="-9" y="48" width="18" height="16" rx="4" :fill="paint('gold')"/>
        </g>
        <g stroke-linecap="round" fill="none" :opacity="showCount ? .5 : 1" :class="{'fh-wire-cut':cut.includes(w)}">
          <path v-for="width in [20,14,4]" :key="width"
            :d="cut.includes(w)?'M0 50Q0 23 14 19M47 23Q60 26 60 50':'M0 50C0 0 60 0 60 50'"
            :stroke-width="width" :stroke="width===20?'#311521':width===14?paint(String(w)):coat[w][2]"
            :transform="width===4?'translate(-2 -3)':undefined" :opacity="width === 4 ? 0.62 : 1"/>
        </g>
      </g>
      <path d="M79 78H221L231 88V143L221 153H79L69 143V88Z" fill="#30161a"/>
      <path d="M79 73H221L231 83V138L221 148H79L69 138V83Z" :fill="paint('gold')"/>
      <rect x="77" y="81" width="146" height="59" rx="12" fill="#513630"/>
      <path d="M82 85H218" stroke="#ffcf66" stroke-width="2"/>
      <text v-if="showCount" x="150" y="127" fill="#afffda" stroke="none" text-anchor="middle" font-size="46" font-weight="bold">余 {{player.remainingFuses}}</text>
      <g v-for="w in showCount ? [] : wires" :key="w" :transform="`translate(${108+42*w} 110)`">
        <circle r="20" fill="#161d23" stroke="#996043"/>
        <circle r="15" :fill="cut.includes(w)?'#34262f':paint('lit')" stroke="#0f281e"/>
        <path v-if="cut.includes(w)" d="M-6 -6L6 6M-6 6L6 -6" stroke="#d9a484" stroke-linecap="round"/>
        <ellipse v-else cy="-7" cx="-3" rx="7" ry="4" fill="#fbfffb" stroke="none"/>
      </g>
      <path d="M82 90h1m134 0h1M82 132h1m134 0h1" stroke="#ffc863" stroke-width="6" stroke-linecap="round"/>
    </g>
    <g v-if="splash" class="fh-paint" fill="#f44b91">
      <path d="M103 79L42 29Q120 79 135 49L152 8Q163 68 183 59L251 21Q184 97 218 96L288 86Q217 117 213 132L230 170Q186 143 171 152L154 181L130 148L64 178Q123 126 73 119L4 97Q109 112 103 79Z"/>
      <circle cx="39" cy="58" r="10"/><circle cx="59" cy="135" r="13"/><circle cx="241" cy="57" r="12"/>
      <path d="M109 99Q144 59 187 89M132 114l-5 5m44 -5l5 5" fill="none" stroke="#ffb5cb" stroke-width="9" stroke-linecap="round"/>
    </g>
  </svg>
</template>

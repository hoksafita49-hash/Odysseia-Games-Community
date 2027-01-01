<script setup lang="ts">
import { computed, useId } from "vue";
import PokerCrown from "./PokerCrown.vue";
import { rank } from "./table-views.js";

// 每张牌只接收该位置获准显示的实体，背面不挂载正面。
const props = defineProps<{ card: number | null }>();
const glyph = useId();
const suits = [
  "M50 3C43 17 7 35 7 58C7 81 34 88 46 69Q46 85 31 96H69Q54 85 54 69C66 88 93 81 93 58C93 35 57 17 50 3Z",
  "M50 95C40 81 5 58 5 32C5 5 37 1 50 24C63 1 95 5 95 32C95 58 60 81 50 95Z",
  "M50 4C26 4 22 29 34 43C2 33 -5 79 23 82Q36 84 46 70Q45 86 31 96H69Q55 86 54 70Q64 84 77 82C105 79 98 33 66 43C78 29 74 4 50 4Z",
  "M50 2Q68 29 90 50Q68 71 50 98Q32 71 10 50Q32 29 50 2Z",
];
const face = computed(() => {
  const c = props.card;
  if (c === null) return null;
  return {
    point: rank(c),
    red: c === 53 || (c < 52 && c % 2 === 1),
    joker: c >= 52,
    suit: suits[c % 4],
  };
});
</script>

<template>
  <div class="dv-paper" :class="{ 'dv-red': face?.red, 'dv-royal': face?.joker, 'dv-back': !face }" aria-hidden="true">
    <svg aria-hidden="true" v-if="!face" viewBox="0 0 100 144" preserveAspectRatio="none" fill="none" stroke="#f7d585" stroke-width="2">
      <defs>
        <pattern :id="glyph" width="18" height="18" patternUnits="userSpaceOnUse">
          <path d="m0 9 9-9 9 9-9 9Z" stroke="#779ab538"/>
        </pattern>
      </defs>
      <rect width="100" height="144" :fill="'url(#'+glyph+')'"/>
      <path d="M8 19Q19 19 19 8H81Q81 19 92 19V125Q81 125 81 136H19Q19 125 8 125Z"/>
      <path d="M50 23Q53 30 61 30Q78 31 79 47Q90 61 82 79Q84 107 62 110L50 121 38 110Q16 107 18 79Q10 61 21 47Q22 31 39 30Q47 30 50 23Z"/>
      <circle cx="60" cy="58" r="12" fill="#f5ce7b"/>
      <path d="M20 84Q40 88 54 75Q77 55 82 86L76 88Q71 68 55 86Q38 100 20 84Z" fill="#b98939"/>
      <path d="M25 78H46M28 75V57L35 48 42 57V77M23 57Q34 59 35 44Q36 59 47 57M26 65H44M33 96Q53 93 70 99M43 103H58"/>
    </svg>
    <template v-else-if="face.joker">
      <svg aria-hidden="true" class="dv-tide" viewBox="0 0 100 144" preserveAspectRatio="none" fill="none" stroke="currentColor">
        <path d="M2 137Q-10 104 27 104C4 84 26 78 49 104Q71 69 91 101Q103 103 102 145H0Z" fill="currentColor" opacity=".24"/>
        <path v-for="n in 5" :key="n" :transform="'translate(0 '+n*4+')'"
          d="M-7 115Q11 88 36 112Q48 90 69 99Q83 85 106 98M-6 120Q19 103 42 121C48 101 71 102 76 114Q87 96 108 106"/>
        <path d="M5 23Q5 5 23 5H75Q95 5 95 24M6 68V126Q6 138 18 138H80Q94 138 94 124V30"/>
      </svg>
      <div class="dv-index top">
        <strong>{{ face.point }}</strong>
        <PokerCrown :silver="!face.red"/>
      </div>
      <svg aria-hidden="true" class="dv-emblem" viewBox="0 0 80 46" fill="none" stroke="currentColor">
        <path d="M2 26Q24 34 40 3Q56 34 78 26Q54 38 40 24Q26 38 2 26Z" fill="currentColor"/>
        <path d="M18 38 40 32 62 38 40 43Z"/>
      </svg>
    </template>
    <template v-else>
      <svg aria-hidden="true" class="dv-index top" viewBox="0 0 56 112" fill="currentColor">
        <text x="28" y="50" text-anchor="middle" :textLength="face.point === '10' ? 54 : 44"
          lengthAdjust="spacingAndGlyphs" font-size="64" font-weight="900">{{ face.point }}</text>
        <path :d="face.suit" transform="translate(3 59) scale(.5)"/>
      </svg>
      <svg aria-hidden="true" class="dv-emblem" viewBox="0 0 100 100" fill="currentColor">
        <path :d="face.suit"/>
      </svg>
    </template>
  </div>
</template>

<style scoped>
.dv-paper {
  position: relative;
  display: block;
  overflow: hidden;
  width: 100%;
  height: 100%;
  box-sizing: border-box;
  border-radius: 12% / 8%;
  color: #0c243e;
  font-family: "Georgia", "Times New Roman", serif;
  background: repeating-linear-gradient(135deg,transparent 0 3px,#b3a78709 3px 4px),
    linear-gradient(118deg,#fff 6%,#fffcf7 37%,#ede6dc 100%);
  box-shadow: inset 0 0 0 1px #a18d795e,inset 0 0 0 2px #ffffffa8,0 1px #c9b69d,-2px 1px 4px #25190238,0 5px 7px #061c2266;
  pointer-events: none;
}
.dv-red { color: #d60721; }
.dv-paper.dv-back, .dv-paper.dv-royal {
  color: #d1e4ff;
  background: radial-gradient(ellipse at 40% 85%, #4e78ad,transparent 52%),
    linear-gradient(140deg,#315084,#0c2143 66%,#1c3253);
  box-shadow: inset 0 0 0 1px #fff3c4, inset 0 0 0 3px #b89d62, -2px 2px 6px #0016268a;
}
.dv-paper.dv-back {
  outline: none;
  border: 0;
  border-radius: 8%;
}
.dv-back > svg, .dv-tide { width:100%;height:100%;display:block; }
.dv-paper.dv-royal {
  box-shadow: inset 0 0 0 1px white,inset 0 0 0 2px #9aaec8,-3px 2px 6px #00162685;
}
.dv-royal.dv-red {
  color:#ffdf83;
  background: radial-gradient(ellipse at 42% 85%,#d45217,transparent 50%),
    linear-gradient(140deg,#b3111a,#690516 68%,#b62513);
  box-shadow: inset 0 0 0 1px #ffffbb,inset 0 0 0 3px #f8b648,-3px 2px 6px #00162685;
}
.dv-tide { opacity:.75; }
.dv-paper .dv-index {
  position:absolute;
  top:4%;
  left:var(--pip-left,8%);
  width:var(--pip,46%);
  height:auto;
  max-height:88%;
}
.dv-paper .dv-emblem {
  position:absolute;
  width:42%;
  height:auto;
  bottom:9%;
  right:9%;
}
.dv-paper.dv-royal .dv-index {
  container-type:inline-size;
  display:flex;
  align-items:center;
  flex-direction:column;
  justify-content:flex-start;
  left:0;
  width:var(--crown-width,100%);
  top:6%;
  height:85%;
}
.dv-royal strong {
  font:900 39cqi/1.03 "STKaiti","KaiTi",serif;
  width:1.05em;
  word-break: break-all;
  text-shadow:0 1px 2px #190a03;
}
.dv-royal .dv-crown { width:85%; height:38%; flex:none; }
.dv-royal .dv-emblem { width:48%;right:26%;bottom:5%; }
</style>

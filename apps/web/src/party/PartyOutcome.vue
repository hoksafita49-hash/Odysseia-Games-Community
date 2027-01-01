<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import FuseGlyph from "../FuseGlyph.vue";
import { faces, type PublicReveal } from "../fog-harbor/projection.js";
import { fuseCards } from "../fuse-view.js";
import { motionKey, readFlag } from "../table-visual.js";

const props = defineProps<{
  game: "fog" | "fuse";
  winner: number | null;
  self: number;
  winnerName: string;
  paint: number | null;
  reveal?: PublicReveal;
  animate: boolean;
}>();

const winnerText = computed(() =>
  props.winner === null ? "本局无胜者" : props.winnerName.trim() || `${props.winner + 1} 号位`,
);
const hit = computed(() => (props.game === "fog" ? props.paint : null));
// 沿用雾港的相对座次。本人在近侧，对面三位从左往右依次排开。
const place = computed(() => (hit.value === null ? null : (hit.value - props.self + 4) % 4));
const splash = ref<SVGSVGElement>();
const tools = ["peek", "defuse"] as const;

// 只消费父层确认的现场切页。静态终帧、重绘及偏好改变都不触发补播。
onMounted(() => {
  if (
    !props.animate ||
    !splash.value ||
    document.hidden ||
    readFlag(motionKey) ||
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  )
    return;
  splash.value.animate?.(
    [
      { opacity: 0, transform: "scale(.12) rotate(-19deg)" },
      { opacity: 1, transform: "scale(1.13) rotate(4deg)", offset: 0.2 },
      { opacity: 1, transform: "scale(.96)", offset: 0.58 },
      { opacity: 0, transform: "translateY(10%) scale(.92)" },
    ],
    { duration: 780, easing: "ease-out" },
  );
});
</script>

<template>
  <div class="party-outcome" :class="game" role="status" aria-atomic="true">
    <div class="caption-line">
      <div class="victor">
        <span v-if="winner !== null">胜者</span>
        <bdi :title="winnerText">{{ winnerText }}</bdi>
      </div>
      <small v-if="hit !== null">{{ hit + 1 }} 号位剪中触发线</small>
    </div>
    <div v-if="game==='fog'" class="cast" aria-hidden="true">
      <svg v-if="animate && place !== null" ref="splash" class="splash" viewBox="0 0 140 110" aria-hidden="true"
        :style="{left: place === 0 ? '50%' : `${((place - 0.5) / 3) * 100}%`, top: place === 0 ? '89%' : '45%'}">
        <path fill="#ff498b" stroke="#8b154f" stroke-width="2" d="M53 25Q68 53 79 11Q87 -5 89 22Q84 48 118 31Q137 26 117 44Q88 60 124 72Q134 81 109 80Q89 73 91 96Q87 113 75 91Q67 67 46 94Q30 108 37 84Q48 64 17 68Q1 63 23 54Q51 51 27 28Q15 9 53 25Z"/>
        <g fill="#ffc64e"><circle cx="12" cy="40" r="6"/><circle cx="107" cy="14" r="7"/><circle cx="130" cy="58" r="5"/></g>
        <path d="M48 50q14-15 31-6m8 6 3 3" fill="none" stroke="#ffbfd4" stroke-width="7" stroke-linecap="round"/>
      </svg>
    </div>
    <div v-else class="tool-pair" aria-hidden="true">
      <i v-for="kind in tools" :key="kind" :style="{ '--tint':fuseCards[kind][2], '--ink':fuseCards[kind][3] }">
        <FuseGlyph :kind="kind" />
      </i>
    </div>
  </div>
  <p v-if="game === 'fog' && reveal" class="final-reveal">
    <span>{{reveal.challenger+1}} 号位质疑 {{reveal.seat+1}} 号位 · 主题{{faces[reveal.target]}}</span>
    <strong>{{reveal.cards.map(rank=>faces[rank]).join("、")}}</strong>
    <span>{{reveal.penalized+1}} 号位受罚</span>
  </p>
</template>

<style scoped>
.final-reveal {
  margin: 0;
  display: flex;
  align-items: baseline;
  justify-content: center;
  flex-wrap: wrap;
  gap: 0.25rem 0.75rem;
  font-size: 0.875rem;
}
.party-outcome {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  overflow: hidden;
  border-radius: 16px;
  height: clamp(76px, min(14dvh, 22vw), 114px);
  padding-inline: clamp(14px, 4vw, 24px) 10px;
  text-align: left;
  color: #fff8df;
  background: radial-gradient(ellipse at 78% 105%, #867dff, #4936ac 54%, #301877);
}
.party-outcome.fog {
  background: linear-gradient(90deg, #071a2def 18%, #071a2db8 48%, transparent 85%),
    #102540 url("../fog-harbor/harbor.svg") center / cover;
}
.caption-line, .victor, bdi {
  min-width: 0;
}
.victor {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  font-size: clamp(1rem, 4vw, 1.45rem);
  font-weight: 750;
  line-height: 1.25;
}
.victor span {
  flex: none;
  font-size: 0.8125rem;
  color: #ffda82;
}
bdi {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
small {
  display: block;
  margin-top: 5px;
  color: #ffe4ca;
}
.cast {
  position: relative;
  flex: none;
  width: 44%;
  aspect-ratio: 900 / 320;
  background: url("../fog-harbor/portraits.svg") center / 100% 100% no-repeat;
  align-self: flex-end;
}
.splash {
  position: absolute;
  width: 49%;
  translate: -50% -50%;
  opacity: 0;
  pointer-events: none;
}
.tool-pair {
  height: 76%;
  display: flex;
  justify-content: center;
  flex: 0 0 40%;
}
.tool-pair i {
  display: grid;
  place-items: center;
  height: 100%;
  aspect-ratio: 3 / 4;
  border-radius: 13%;
  background: #fff7ef;
  box-shadow: inset 0 0 0 2px var(--tint), 0 3px 6px #18095366;
  transform: rotate(-13deg);
}
.tool-pair i + i {
  margin-left: -10%;
  transform: rotate(11deg);
}
.tool-pair svg {
  width: 90%;
}
@media (prefers-reduced-motion: reduce) {
  .splash {
    display: none;
  }
}
@media (max-height: 510px) {
  .party-outcome {
    height: clamp(42px, 13dvh, 56px);
    border-radius: 10px;
  }
  .victor {
    font-size: 1rem;
  }
  small {
    margin: 0;
    font-size: 0.75rem;
    line-height: 1.25;
  }
  .cast {
    width: min(40%, 36dvh, 154px);
  }
}
</style>

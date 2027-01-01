<script setup lang="ts">
import { computed, ref, useId, watch } from "vue";
import { avatar } from "./gateway.js";
import { seatClock, useTablePopup } from "./table-visual.js";

const props = defineProps<{
  player?: { name: string; avatar?: string; offline?: boolean } | undefined;
  seat: number;
  label?: string | undefined;
  active?: boolean | undefined;
  seconds?: number | null | undefined;
  duration?: number | undefined;
}>();
const { open, close } = useTablePopup();
const id = useId();
const position = computed(() => `${props.seat + 1} 号位`);
const name = computed(() => props.player?.name.trim() || position.value);
const initial = computed(() => Array.from(name.value)[0]);
const src = computed(() => avatar(props.player?.avatar ?? null));
const failed = ref(false);
const clock = computed(() => (props.active ? seatClock(props.seconds, props.duration) : null));
const description = computed(() =>
  [
    "查看座位资料",
    position.value,
    name.value !== position.value && name.value,
    props.label,
    props.player?.offline && "离线",
    props.active && "行动中",
    clock.value?.text,
  ]
    .filter(Boolean)
    .join("，"),
);
watch([src, name, () => props.seat, () => props.player?.offline], () => {
  failed.value = false;
  close();
});

import "./table-visual.css";
</script>

<template>
<div class="v-seat" :class="{ 'v-active': active, 'v-offline': player?.offline }">
  <button ref="trigger" class="v-seat-button" type="button" aria-haspopup="dialog"
    :aria-expanded="open" :aria-controls="open ? id : undefined"
    :aria-label="description"
    @pointerdown.stop @pointerup.stop @dblclick.stop @keydown.stop @keyup.stop @click.stop="open = !open" @keydown.esc.prevent="close(true)">
    <span class="v-avatar" aria-hidden="true">
      <img v-if="src && !failed" :key="src" :src="src" alt="" referrerpolicy="no-referrer"
        draggable="false" @error="failed = true"/>
      <span v-else>{{ initial }}</span>
      <svg aria-hidden="true" v-if="active" class="v-ring" viewBox="0 0 48 48" fill="none">
        <circle cx="24" cy="24" r="22" stroke="#153b33"/>
        <circle cx="24" cy="24" r="22" pathLength="100" stroke="currentColor"
          :stroke-dasharray="clock?.percent != null ? `${clock.percent} 100` : undefined"/>
      </svg>
    </span>
    <span class="v-seat-copy">
      <bdi class="v-name">{{ name }}</bdi>
      <span class="v-caption">
        <span v-if="player?.offline" class="v-away">离线</span>
        <span v-if="label" class="v-role">{{ label }}</span>
        <strong v-if="active" class="v-clock">{{ clock?.text ?? '行动中' }}</strong>
      </span>
    </span>
  </button>
  <Teleport v-if="open" to="body">
    <div :id="id" ref="panel" class="v-profile" role="dialog" aria-label="座位资料"
      @keydown.esc.prevent.stop="close(true)" @pointerdown.stop @pointerup.stop @click.stop>
      <button type="button" class="v-close" aria-label="关闭资料" @click="close(true)">×</button>
      <span class="v-profile-id">{{ position }}<template v-if="label"> · {{ label }}</template></span>
      <bdi>{{ name }}</bdi>
      <span v-if="player?.offline">离线</span>
      <span v-if="active">行动中<template v-if="clock"> · {{ clock.text }}</template></span>
    </div>
  </Teleport>
</div>
</template>

<style scoped>
/* 头像尺寸、座位朝向和倒计时定位仍由牌桌决定。 */
:is(.dv-root, .m-table) .v-seat .v-seat-button {
  --rim: #ddbc78a6;
  color: #fffbee;
  background: linear-gradient(180deg, #12584fee, #073832f7 52%, #062f2bfa);
  box-shadow:
    inset 0 0 0 1px var(--rim),
    inset 0 2px #ffefb728,
    0 2px 4px #001e2047;
}
:is(.dv-root, .m-table) .v-seat .v-avatar {
  isolation: isolate;
  color: #16443c;
  background: linear-gradient(145deg, #fff9e2, #e9cd96);
  box-shadow: inset 0 0 0 1px #89602e, 0 2px 4px #001a1999;
}
:is(.dv-root, .m-table) .v-avatar::after {
  content: "";
  position: absolute;
  inset: -1px;
  border: 2px solid #e2af5e;
  border-block-color: #ffedb6 #be813a;
  border-radius: 50%;
  box-shadow: inset 0 0 0 1px #4a321861, 0 0 0 1px #563a1a88;
  pointer-events: none;
}
:is(.dv-root, .m-table) .v-seat .v-ring {
  z-index: 1;
  color: #fff3ac;
  stroke-linecap: round;
}
:is(.dv-root, .m-table) .v-seat .v-name {
  font-weight: 700;
  text-shadow: 0 1px 2px #001911;
}
:is(.dv-root, .m-table) .v-seat .v-role {
  color: #ffe09d;
  font-weight: 600;
}
:is(.dv-root, .m-table) .v-seat .v-clock {
  border-radius: 999px;
  background: #ffe5a1;
  color: #07382f;
  font-variant-numeric: tabular-nums;
  font-weight: 800;
}
:is(.dv-root, .m-table) .v-active .v-seat-button {
  --rim: #ffe096;
  background: linear-gradient(#157263, #064238);
}
:is(.dv-root, .m-table) .v-offline .v-seat-button {
  --rim: #cebda190;
  background: #243c39;
}
:is(.dv-root, .m-table) .v-offline .v-avatar > :not(.v-ring) {
  filter: grayscale(0.85);
}
:is(.dv-root, .m-table) .v-seat .v-away {
  color: #ffccc0;
}
@media (hover: hover) {
  :is(.dv-root, .m-table) .v-seat-button:enabled:hover {
    --rim: #fff2b3;
  }
}
:is(.dv-root, .m-table) .v-seat-button:active {
  background: #052e2a;
}
:is(.dv-root, .m-table) .v-seat-button:focus-visible {
  outline: 3px solid #ffec9b;
  outline-offset: 2px;
  box-shadow: 0 0 0 6px #06312b;
}
</style>

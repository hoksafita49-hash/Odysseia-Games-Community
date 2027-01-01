<script setup lang="ts">
import { inject, nextTick, onMounted, onUnmounted, ref, useId, watch } from "vue";
import { useSound } from "./sound.js";
import {
  motionKey,
  readFlag,
  type ToolOptions,
  tableSoundKey,
  useTableCounter,
  useTablePopup,
  writeFlag,
} from "./table-visual.js";

const props = defineProps<ToolOptions>();
const { trigger: settingsButton, open, close } = useTablePopup();
const { available, enabled, expanded, saved, toggle, fold, sync } = useTableCounter(props);
const sound =
  inject<ReturnType<typeof useSound> | null>(tableSoundKey, null) ??
  (typeof window === "undefined" ? null : useSound());
const reduced = ref(readFlag(motionKey));
const motionSaved = ref(true);
const shortcut = ref<HTMLButtonElement>();
const settingsId = useId();
const counterId = useId();

function toggleSound() {
  sound?.toggle();
  // 同页的旧入口也使用 useSound，浏览器本身只通知其他文档。通知不附带偏好内容。
  if (sound?.saved.value) {
    window.dispatchEvent(new StorageEvent("storage", { key: "odysseia.d.audio.v1" }));
  }
}
function toggleMotion() {
  reduced.value = !reduced.value;
  motionSaved.value = writeFlag(motionKey, reduced.value);
}
function toggleCounter() {
  toggle();
  close();
  void nextTick().then(() => {
    const target =
      shortcut.value && !shortcut.value.disabled ? shortcut.value : settingsButton.value;
    target?.focus({ preventScroll: true });
  });
}
function storage(event: StorageEvent) {
  if (event.key === motionKey || event.key === null) reduced.value = readFlag(motionKey);
  sync(event.key);
}
function suspend() {
  if (expanded.value) fold();
  close();
}
watch(
  [
    () => props.preferenceKey,
    () => props.gameId,
    () => props.game,
    () => props.player,
    () => props.seat,
    () => props.urgent,
  ],
  () => close(),
);
onMounted(() => {
  window.addEventListener("storage", storage);
  window.addEventListener("pagehide", suspend);
});
onUnmounted(() => {
  window.removeEventListener("storage", storage);
  window.removeEventListener("pagehide", suspend);
});

import "./table-visual.css";
</script>

<template>
<fieldset aria-label="牌桌工具" class="v-tools" :data-reduced="reduced" @pointerdown.stop @pointerup.stop @click.stop
  @dblclick.stop @keydown.stop @keyup.stop @keydown.esc.prevent="close(true)">
  <button v-if="available && enabled" ref="shortcut" class="v-control v-shortcut" type="button"
    :aria-expanded="expanded" :aria-controls="expanded ? counterId : undefined"
    :disabled="urgent" :aria-label="expanded ? '收起记牌器' : '展开记牌器'" @click="fold">
    <svg aria-hidden="true" viewBox="0 0 24 24">
      <rect x="3" y="4" width="18" height="16" rx="3"/>
      <path d="M7 15v-3m5 3V8m5 7v-5"/>
    </svg>
    <span>{{ expanded ? '收起' : '记牌' }}</span>
  </button>
  <button ref="trigger" type="button" class="v-control" aria-label="对局设置"
    :aria-expanded="open" :aria-controls="open ? settingsId : undefined" @click="open = !open">
    <svg v-if="props.game !== 'X1'" aria-hidden="true" viewBox="0 0 24 24">
      <path d="M10 2h4l.5 2.6 2.2 1.2 2.5-.9 2 3.5-2 1.8v3.6l2 1.8-2 3.5-2.5-.9-2.2 1.2L14 22h-4l-.5-2.6-2.2-1.2-2.5.9-2-3.5 2-1.8v-3.6l-2-1.8 2-3.5 2.5.9 2.2-1.2Z"/>
      <circle cx="12" cy="12" r="3.5"/>
    </svg>
    <svg v-else aria-hidden="true" viewBox="0 0 24 24">
      <path d="M3 7h4m4 0h10M3 17h10m4 0h4"/>
      <circle cx="9" cy="7" r="2.5"/><circle cx="15" cy="17" r="2.5"/>
    </svg>
  </button>
  <section v-if="open" :id="settingsId" ref="panel" class="v-settings" aria-label="对局设置">
    <button type="button" role="switch" :aria-checked="sound?.muted.value ?? false"
      @click="toggleSound">
      <svg v-if="props.game !== 'X1'" aria-hidden="true" viewBox="0 0 24 24">
        <path d="M3 9h4l5-4v14l-5-4H3ZM16 9l5 6m0-6-5 6"/>
      </svg>
      静音
    </button>
    <button type="button" role="switch" :aria-checked="reduced" @click="toggleMotion">
      <svg v-if="props.game !== 'X1'" aria-hidden="true" viewBox="0 0 24 24">
        <path d="M3 7h5M2 12h4M3 17h5M14 10v4m3-4v4"/><circle cx="15.5" cy="12" r="6.5"/>
      </svg>
      减少动态效果
    </button>
    <button v-if="available" type="button" role="switch" :aria-checked="enabled"
      @click="toggleCounter">
      <svg v-if="props.game !== 'X1'" aria-hidden="true" viewBox="0 0 24 24">
        <rect x="3" y="4" width="18" height="16" rx="3"/><path d="M7 15v-3m5 3V8m5 7v-5"/>
      </svg>
      记牌器
    </button>
    <p v-if="!motionSaved || sound?.saved.value === false || (available && !saved)">部分偏好仅本次有效</p>
  </section>
  <section v-if="available && enabled && expanded && !urgent" :id="counterId"
    class="v-counter" aria-label="记牌器">
    <slot />
  </section>
</fieldset>
</template>

<style scoped>
/* 不参与牌桌布局，保留工具区和记牌器各自的定位与点击边界。 */
:is(.dv-root, .m-table) .v-tools .v-control {
  min-width: 44px;
  min-height: 44px;
  color: #ffe9b7;
  border: 1px solid #e3bd7c;
  background: linear-gradient(160deg, #17665c, #053632 70%);
  box-shadow:
    inset 0 1px 0 #fff1c733,
    inset 0 0 0 3px #032b2961,
    0 2px 4px #011c1e52;
}
:is(.dv-root, .m-table) .v-control > svg {
  pointer-events: none;
  stroke-linejoin: round;
}
:is(.dv-root, .m-table) .v-control[aria-expanded="true"] {
  background: #ffe2a2;
  color: #073d35;
  border-color: #fff3c6;
  box-shadow: inset 0 0 0 2px #b67e3b70;
}
:is(.dv-root, .m-table) .v-tools .v-shortcut {
  border-radius: 13px;
  font-weight: 700;
}
:is(.dv-root, .m-table) .v-tools .v-settings {
  color: #fff8e4;
  background: #073c35;
  border-color: #d3ad6d;
  box-shadow: 0 5px 14px #0019165c, inset 0 0 0 3px #052b27;
}
:is(.dv-root, .m-table) .v-settings button[role="switch"] {
  display: grid;
  grid-template-columns: 18px 1fr 36px;
  gap: 7px;
  padding-inline: 8px;
  text-align: start;
}
:is(.dv-root, .m-table) .v-settings svg {
  width: 18px;
  height: 18px;
  color: #ffdc92;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linejoin: round;
  stroke-linecap: round;
  fill: none;
  pointer-events: none;
}
:is(.dv-root, .m-table) .v-settings [role="switch"]::after {
  box-shadow: inset 0 0 0 1px #e7d8ae80;
  background: radial-gradient(circle at 11px center, #fff9ec 7px, transparent 8px) #345a56;
}
:is(.dv-root, .m-table) .v-settings [aria-checked="true"]::after {
  background: radial-gradient(circle at 25px center, #073d36 7px, transparent 8px) #ffdf95;
}
:is(.dv-root, .m-table) .v-settings p {
  color: #ffdbad;
}
:is(.dv-root, .m-table) .v-tools .v-counter {
  background: #063630fa;
  color: #fff9e9;
  box-shadow: inset 0 0 0 1px #d3ad6d, 0 2px 4px #011c1e52;
}
@media (hover: hover) {
  :is(.dv-root, .m-table) .v-tools .v-control:enabled:hover {
    border-color: #fff2b3;
    box-shadow: inset 0 0 0 1px #ffde91;
  }
  :is(.dv-root, .m-table) .v-settings button:hover {
    background: #15584d;
  }
}
:is(.dv-root, .m-table) .v-tools .v-control:enabled:active,
:is(.dv-root, .m-table) .v-settings button:active {
  color: #ffecbf;
  background: #052e29;
}
:is(.dv-root, .m-table) .v-tools button:focus-visible {
  outline: 3px solid #ffec9b;
  outline-offset: 1px;
  box-shadow: 0 0 0 5px #06312b;
}
</style>

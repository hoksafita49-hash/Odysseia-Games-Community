<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from "vue";
import FuseWorkshop from "../FuseWorkshop.vue";
import FogTable from "../fog-harbor/FogTable.vue";
import type { Seat } from "../fog-harbor/projection.js";
import type { FogDelivery } from "../fog-harbor/table.js";
import { tableSoundKey } from "../table-visual.js";
import { fuseTone } from "./cues.js";
import { type PartyFrame, type PartyIntent, validPartyFrame } from "./frame.js";

const props = defineProps<{
  frame: PartyFrame;
  roomId: string;
  gameId: string;
  self: number | null;
  blocked: boolean;
}>();
const emit = defineEmits<{
  submit: [intent: PartyIntent, reject: () => void];
  select: [];
}>();

// 只有换房、换局、换席或重订阅才重建牌桌。转屏、名单刷新、校时都保留原实例。
const scope = computed(() =>
  JSON.stringify([props.roomId, props.gameId, props.frame.game, props.frame.epoch, props.self]),
);
const frame = computed(() => {
  const { frame: f, roomId, gameId, self } = props;
  return validPartyFrame(f, roomId, gameId, self, f.epoch, f.clock.version) ? f : null;
});
const audience = computed(() => ({
  epoch: props.frame.epoch,
  roomId: props.roomId,
  gameId: props.gameId,
  seat: props.self as Seat | null,
}));
const fog = computed<FogDelivery | null>(() => {
  const f = frame.value;
  if (f?.game !== "fog") return null;
  const room = f.view;
  return {
    epoch: f.epoch,
    room: room.clock ? { ...room, clock: { ...room.clock, now: f.clock.now } } : room,
    members: f.seats.map((p, seat) => ({
      seat: seat as Seat,
      displayName: p.name,
      online: !p.offline,
    })),
  };
});

// 雾港有独立的单调钟。工坊只用本席逻辑毫秒，不将宿主时间与本机墙钟比较。
let end: number | null = null;
let windowKey = "";
let timer: ReturnType<typeof setTimeout> | undefined;
let mounted = false;
const sound = inject(tableSoundKey, null);
let lastVersion = -1;
const seconds = ref<number | null>(null);
function tick() {
  clearTimeout(timer);
  const left = end === null ? null : Math.max(0, end - performance.now());
  seconds.value = left === null ? null : Math.ceil(left / 1000);
  if (mounted && left) timer = setTimeout(tick, Math.ceil(left % 1000 || 1000));
}
watch(
  [frame, scope],
  ([f, key], [before, previousKey]) => {
    if (previousKey !== key) lastVersion = -1;
    if (f?.game === "fuse" && f.clock.deadline !== null) {
      // 同步、静音或后台也推进水位，恢复时不补播。选牌音仍由外层统一处理。
      if (f.clock.version > lastVersion) {
        lastVersion = f.clock.version;
        if (
          mounted &&
          sound &&
          !sound.muted.value &&
          !document.hidden &&
          previousKey === key &&
          before?.game === "fuse" &&
          before.clock.deadline !== null &&
          props.self !== null &&
          !before.seats[props.self]?.offline &&
          !f.seats[props.self]?.offline
        ) {
          const hz = fuseTone(before.view, f.view, props.self);
          if (hz) sound.tone(hz);
        }
      }
      const { now, deadline } = f.clock;
      const next = performance.now() + Math.max(0, deadline - now);
      const id = JSON.stringify([key, f.view.stage, f.view.actor, deadline]);
      end = windowKey === id && end !== null ? Math.min(end, next) : next;
      windowKey = id;
    } else {
      end = null;
      windowKey = "";
    }
    tick();
  },
  { immediate: true },
);
onMounted(() => {
  mounted = true;
  tick();
  document.addEventListener("visibilitychange", tick);
});
onBeforeUnmount(() => {
  mounted = false;
  clearTimeout(timer);
  document.removeEventListener("visibilitychange", tick);
});
const disabled = computed(
  () =>
    props.self === null ||
    props.blocked ||
    !frame.value ||
    frame.value.clock.deadline === null ||
    frame.value.seats[props.self]?.offline ||
    seconds.value === 0,
);

function select() {
  if (props.self !== null) emit("select");
}

function submit(packet: PartyIntent, reject: () => void) {
  const f = frame.value;
  if (
    !mounted ||
    !f ||
    disabled.value ||
    packet.gameId !== props.gameId ||
    packet.expectedVersion !== f.clock.version ||
    (f.game === "fuse" &&
      (end === null ||
        performance.now() >= end ||
        f.view.actor !== props.self ||
        !f.view.self?.actions.some((a) => a === packet.action)))
  ) {
    reject();
    return;
  }
  // 房间层统一分配动作号。只转交当前玩法动作，不转发子组件的临时请求字段。
  emit(
    "submit",
    {
      gameId: packet.gameId,
      expectedVersion: packet.expectedVersion,
      action: { ...packet.action },
    },
    reject,
  );
}
</script>

<template>
  <section class="party-table">
    <FuseWorkshop v-if="frame?.game==='fuse'" :key="scope" :view="frame.view" :viewer-seat="self"
      :seats="frame.seats" :seconds="seconds" :duration="frame.view.stage==='turn'?30:15"
      :busy="disabled" @submit="submit" @select="select" />
    <FogTable v-else-if="fog" :key="scope" :audience="audience" :delivery="fog"
      :blocked="disabled" @submit="submit" @select="select" />
    <p v-else role="status">等待牌桌同步</p>
  </section>
</template>

<style scoped>
.party-table {
  --fw-height: 100%;
  --fog-height: 100%;
  flex: 1 1 0;
  min-width: 0;
  min-height: 0;
  width: 100%;
  height: 100%;
}
.party-table :deep(.fw-table) {
  height: 100%;
}
</style>

<script setup lang="ts">
import { shallowRef, watch } from "vue";
import FogHarbor from "./FogHarbor.vue";
import type { Audience, FogFrame, FogIntent } from "./projection.js";
import { type FogAct, type FogDelivery, fogTable } from "./table.js";

defineOptions({ inheritAttrs: false });
const props = defineProps<{
  audience: Audience;
  delivery: FogDelivery | null;
  blocked?: boolean;
}>();
const emit = defineEmits<{ submit: [command: FogAct, reject: () => void]; select: [] }>();
const table = fogTable();
const canIssue = typeof globalThis.crypto?.randomUUID === "function";
const frame = shallowRef<FogFrame | null>(null);
watch(
  () => [{ ...props.audience }, props.delivery] as const,
  ([audience, delivery]) => {
    frame.value = table.sync(audience, delivery);
  },
  { immediate: true },
);

function submit(input: FogIntent, reject: () => void) {
  if (props.blocked || !canIssue) return reject();
  const request = table.act(input, globalThis.crypto.randomUUID());
  if (!request) return reject();
  emit("submit", request, reject);
}
</script>

<template>
  <FogHarbor :audience="audience" :frame="frame" :blocked="!!blocked || !canIssue" @submit="submit" @select="emit('select')" />
</template>

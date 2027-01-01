<script setup lang="ts">
import { useInspectGesture } from "./gestures.js";

const props = defineProps<{ gestureKey?: string }>();
const emit = defineEmits<{
  pointerdown: [event: PointerEvent];
  pointermove: [event: PointerEvent];
  pointerup: [event: PointerEvent];
  pointercancel: [];
  lostpointercapture: [];
  inspect: [];
  tap: [];
  preview: [];
  leave: [];
}>();
const gestures = useInspectGesture(() => props.gestureKey, {
  inspect: () => emit("inspect"),
  tap: () => emit("tap"),
  preview: () => emit("preview"),
  leave: () => emit("leave"),
});
</script>
<template>
 <button type="button" @pointerenter="gestures.pointerenter" @pointerleave="gestures.pointerleave"
  @pointerdown="gestures.pointerdown($event);emit('pointerdown',$event)" @pointermove="gestures.pointermove($event);emit('pointermove',$event)" @pointerup="gestures.pointerup($event);emit('pointerup',$event)"
  @pointercancel="gestures.pointercancel();emit('pointercancel')" @lostpointercapture="emit('lostpointercapture')" @click="gestures.click" @contextmenu.prevent @keydown.shift.f10.prevent="emit('inspect')">
  <slot/>
 </button>
</template>

<script setup lang="ts">
withDefaults(
  defineProps<{ variant?: "primary" | "quiet" | "icon"; busy?: boolean; disabled?: boolean }>(),
  {
    variant: "primary",
    busy: false,
  },
);
defineEmits<{ click: [event: MouseEvent] }>();
</script>

<template>
  <button type="button" @click="$emit('click', $event)" :class="['game-button', variant]" :aria-busy="busy" :disabled="busy || disabled">
    <slot />
  </button>
</template>

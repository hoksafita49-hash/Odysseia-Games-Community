<script setup lang="ts">
import { onMounted, ref } from "vue";
import GameButton from "./GameButton.vue";
import GameIcon from "./GameIcon.vue";

defineProps<{ title: string }>();
defineEmits<{ close: [] }>();
const dialog = ref<HTMLDialogElement>();
onMounted(() => dialog.value?.showModal());
</script>

<template>
  <dialog ref="dialog" class="game-dialog" :aria-label="title" @close="$emit('close')">
    <header>
      <h2>{{ title }}</h2>
      <GameButton aria-label="关闭" variant="icon" @click="dialog?.close()"><GameIcon name="x" /></GameButton>
    </header>
    <slot :close="() => dialog?.close()" />
  </dialog>
</template>

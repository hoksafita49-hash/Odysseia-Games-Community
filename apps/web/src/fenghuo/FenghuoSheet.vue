<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";

defineProps<{ label: string; seconds?: number | null; prompt?: string; back?: boolean }>();
const emit = defineEmits<{ close: []; back: [] }>();
const sheet = ref<HTMLDialogElement>();
onMounted(() => sheet.value?.showModal());
onBeforeUnmount(() => sheet.value?.close());
</script>
<template>
 <dialog ref="sheet" class="fh-skin fh-sheet" :aria-label="label" @cancel.prevent="back ? emit('back') : emit('close')" @keydown.esc.stop>
  <div class="fh-sheet-grid">
   <header>
    <button v-if="back" type="button" @click="emit('back')">‹ 返回</button>
    <h2>{{label}}</h2>
    <p v-if="prompt" role="status">{{prompt}}</p>
    <time v-if="seconds!=null">{{seconds}} 秒</time>
    <button type="button" class="fh-sheet-close" aria-label="关闭" @click="emit('close')">关闭</button>
   </header>
   <div class="fh-sheet-body"><slot/></div>
  </div>
 </dialog>
</template>

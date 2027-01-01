<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { countVisible } from "./mahjong-visible.js";
import { countSichuan } from "./sichuan-visible.js";
import TileFace from "./TileFace.vue";
import type { MahjongView } from "./table-views.js";
import { tileName } from "./table-views.js";

const props = defineProps<{ view: MahjongView }>();
const selected = ref(0);
const standard = computed(() => props.view.variant === "大众麻将");
const rows = computed(() => {
  const groups = [
    { name: "万", start: 0, length: 9 },
    { name: "条", start: 18, length: 9 },
    { name: "筒", start: 9, length: 9 },
  ];
  if (standard.value) groups.push({ name: "风箭", start: 27, length: 7 });
  return groups;
});
const visible = computed(() => {
  if (!props.view.mine) return null;
  return standard.value ? countVisible(props.view) : countSichuan(props.view);
});
watch(
  visible,
  (value) => {
    if (props.view.mine && !value) console.warn("桌面已见不可用，公开记录缺失或牌数不符");
  },
  { immediate: true },
);
</script>
<template>
<section v-if="view.mine" class="mj-count" aria-label="桌面已见">
  <h3>桌面已见</h3>
  <p>仅统计弃牌和明示副露</p>
  <p v-if="!visible" role="status">本局记录不完整，暂不可用</p>
  <template v-else>
    <div class="mj-tabs">
      <button v-for="row in rows" :key="row.start" type="button"
        :aria-pressed="selected === row.start" @click.stop="selected = row.start">{{ row.name }}</button>
    </div>
    <div v-for="row in rows" :key="row.start" class="mj-count-row" :class="{ chosen: selected === row.start }">
      <div v-for="n in row.length" :key="n" :aria-label="tileName(row.start+n-1)+' 已见 '+visible[row.start+n-1]+' 张'">
        <TileFace :face="row.start+n-1"/>
        <b :key="visible[row.start+n-1]">{{ visible[row.start+n-1] }}</b>
      </div>
    </div>
  </template>
</section>
</template>

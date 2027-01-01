<script setup lang="ts">
import { shallowRef, watch } from "vue";
import MahjongArt from "./MahjongArt.vue";
import { createMahjongCueReader, type MahjongCue } from "./mahjong-action.js";

const reader = createMahjongCueReader();
const props = defineProps<{
  view: Parameters<typeof reader.read>[0];
  entryWin: MahjongCue | null;
}>();
// 订阅或身份变化会重新挂载此组件，局内只比较本实例相邻的公开版本。
const art = shallowRef(reader.read(props.view, 0) ?? props.entryWin);
// 每次重新订阅都从当前局面开始，既不缓存手牌，也不重放历史事件。
watch(
  () => props.view.version,
  () => {
    art.value = reader.read(props.view, 0);
  },
);
</script>
<template>
<div v-if="art" :key="view.version" class="mj-public-effect" aria-hidden="true">
  <MahjongArt :theme="art.theme" :label="art.name" :duration="art.name==='碰'||art.name==='吃'?320:420"/>
</div>
</template>
<style scoped>
.mj-public-effect{position:absolute;pointer-events:none;top:13%;left:30%;width:40%;height:38%;z-index:3;mix-blend-mode:screen}
</style>

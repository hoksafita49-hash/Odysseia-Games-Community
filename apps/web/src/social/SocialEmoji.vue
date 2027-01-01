<script setup lang="ts">
import { type RoomEmojiId, roomEmojiIds, roomEmojiNames } from "@odysseia/core/room-social";
import { computed, ref } from "vue";

const props = defineProps<{ id: RoomEmojiId }>();
// 可在 emoji/ 增加 E01.webp 至 E16.webp，可逐张替换。
// 这里只接受构建时纳入目录的已知编号，缺图、加载失败时回到自绘 SVG。
const artwork = import.meta.glob<string>("./emoji/*.webp", {
  query: "?url",
  import: "default",
  eager: true,
});
const temporary = import.meta.glob<string>("./emoji/temporary/*.svg", {
  query: "?url",
  import: "default",
  eager: true,
});
const failed = ref<RoomEmojiId>();
const actual = computed(() =>
  roomEmojiIds.includes(props.id) && failed.value !== props.id
    ? artwork[`./emoji/${props.id}.webp`]
    : undefined,
);
const picture = computed(() =>
  roomEmojiIds.includes(props.id)
    ? (actual.value ?? temporary[`./emoji/temporary/${props.id}.svg`])
    : undefined,
);
</script>

<template>
  <img v-if="picture" class="social-emoji" width="36" height="36"
    :src="picture" :alt="roomEmojiNames[id]" :aria-label="roomEmojiNames[id]" :title="roomEmojiNames[id]"
    :data-temporary="actual?undefined:'true'" :draggable="false" @error="failed=id"/>
  <span v-else class="social-emoji">表情</span>
</template>
<style scoped>
.social-emoji {display:inline-block;vertical-align:middle;object-fit:contain;flex:none}
</style>

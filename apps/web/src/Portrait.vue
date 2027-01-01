<script setup lang="ts">
import type { UserView } from "@odysseia/core";
import type { MemberView } from "@odysseia/core/room";
import { computed, ref, watch } from "vue";

const props = defineProps<{ player: UserView | Pick<MemberView, "displayName"> }>();
const src = computed(() => ("avatarUrl" in props.player ? props.player.avatarUrl : null));
const broken = ref(false);
watch(src, () => {
  broken.value = false;
});
</script>
<template>
<span class="portrait" aria-hidden="true"><img v-if="src && !broken" alt="" :src="src" referrerpolicy="no-referrer" @error="broken=true"/><template v-else>{{Array.from(player.displayName)[0]}}</template></span>
</template>

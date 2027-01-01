<script setup lang="ts">
import { computed } from "vue";
import { faceName, type PlayingCard, pip } from "./guide.js";
import InspectButton from "./InspectButton.vue";
import PaperCard from "./PaperCard.vue";

const props = defineProps<{
  hand: PlayingCard[];
  selected: string[];
  gestureKey: string;
  legal: (card: PlayingCard) => boolean;
  expanded?: boolean;
}>();
defineEmits<{
  pick: [card: PlayingCard];
  inspect: [card: PlayingCard];
  hover: [card: PlayingCard];
  leave: [];
}>();
const count = computed(() => props.hand.length);
function tilt(index: number) {
  const n = Math.max(1, count.value - 1);
  const x = (index / n - 0.5) * Math.min(n, 5);
  return {
    "--fh-tilt": `${count.value <= 1 || count.value > 8 ? 0 : x * 2}deg`,
    "--fh-rise": `${count.value <= 1 || count.value > 8 ? 0 : x * x * 0.52 - 1.3}%`,
  };
}
</script>
<template>
 <div class="fh-hand-list" :class="{'fh-expanded':expanded,'fh-wide':count>8}" :style="{'--fh-count':count}">
  <InspectButton v-for="(c,i) in hand" :key="c.id" class="fh-hand-card" :style="tilt(i)"
   :gesture-key="gestureKey" :aria-label="`${i+1} · ${faceName(c.artId)} ${pip(c)}`" :aria-pressed="selected.includes(c.id)"
   :class="{'fh-legal':legal(c)}" @tap="$emit('pick',c)" @inspect="$emit('inspect',c)"
   @preview="$emit('hover',c)" @leave="$emit('leave')">
   <PaperCard :card="c"/>
   <span v-if="selected.length>1&&selected.includes(c.id)" class="fh-order">{{selected.indexOf(c.id)+1}}</span>
  </InspectButton>
 </div>
</template>

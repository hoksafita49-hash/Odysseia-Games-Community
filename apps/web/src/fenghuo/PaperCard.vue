<script setup lang="ts">
import { art } from "./art.js";
import { faceName, type PlayingCard, rank, red, suits } from "./guide.js";

defineProps<{ card: PlayingCard | null }>();
</script>
<template>
 <span class="fh-paper">
  <img :src="art(card?.artId ?? 'B01')" draggable="false" :alt="card ? '' : '未知牌'"/>
  <template v-if="card">
   <span class="fh-index" :class="{ 'fh-red': red(card) }">{{ rank(card) }}<span>{{ suits[card.suit] }}</span></span>
   <b :class="`fh-n${faceName(card.artId).length}`">{{faceName(card.artId)}}</b>
   <svg v-for="i in 2" :key="i" aria-hidden="true" viewBox="0 0 32 26" fill="none" stroke="currentColor">
    <path d="M0 0h13q10 0 9 6-2 5-5 2 0-3 3-2M31 26V12q0-6-4-5-4 1-2 5 3 2 3-1M0 2L15 4M29 26l-1-10"/>
    <path d="M13 0h18v20C28 6 26 3 13 0Z" fill="currentColor" opacity=".77"/>
   </svg>
  </template>
 </span>
</template>

<script setup lang="ts">
import { useId } from "vue";

defineProps<{ silver?: boolean }>();
const id = useId();
</script>

<template>
  <svg class="dv-crown" viewBox="0 0 120 86" aria-hidden="true" fill="none">
    <defs>
      <linearGradient :id="id+'m'" x2="0" y2="1">
        <stop stop-color="#fffef0"/>
        <stop offset=".26" :stop-color="silver ? '#dce9ff' : '#ffdc57'"/>
        <stop offset=".52" :stop-color="silver ? '#7285a4' : '#c66305'"/>
        <stop offset=".72" stop-color="#fff9d6"/>
        <stop offset="1" :stop-color="silver ? '#788eb5' : '#d77808'"/>
      </linearGradient>
      <radialGradient :id="id+'j'" cx=".34" cy=".24" r=".8">
        <stop stop-color="white"/><stop offset=".24" :stop-color="silver ? '#69eeff' : '#ff9260'"/>
        <stop offset=".6" :stop-color="silver ? '#1459d5' : '#e21105'"/>
        <stop offset="1" :stop-color="silver ? '#051345' : '#70030a'"/>
      </radialGradient>
    </defs>
    <g :fill="'url(#'+id+'m)'" stroke="#fff4b4" stroke-width="1.3" stroke-linejoin="round">
      <path d="M16 52 27 24 46 43 60 23 74 43 93 24 104 52 93 69H25Z"/>
      <path d="M6 29Q41 65 60 8Q79 65 114 29L98 69Q60 57 22 69Z"/>
      <path d="M21 65Q60 54 99 65L97 78Q60 70 23 78Z"/>
      <ellipse cx="60" cy="78" rx="38" ry="4.5" :fill="silver?'#394f74':'#9c3c0c'"/>
      <circle v-for="(p,i) in [[6,28],[26,22],[60,8],[94,22],[114,28]]" :key="i" :cx="p[0]" :cy="p[1]" :r="i===2?6:4.5"/>
      <path d="M60 25Q81 48 60 55Q39 48 60 25Z" :fill="'url(#'+id+'j)'"/>
      <circle v-for="x in [31,89]" :key="x" :cx="x" cy="52" r="4" :fill="'url(#'+id+'j)'"/>
      <path d="M22 71Q60 62 98 71" stroke-width="2"/>
    </g>
    <path d="m43 40 1 6 5 1-5 1-1 6-1-6-5-1 5-1ZM88 57l1 6 6 1-6 1-1 6-1-6-6-1 6-1Z" fill="white"/>
  </svg>
</template>

<style scoped>
.dv-crown {
  display: block;
  pointer-events: none;
  filter: drop-shadow(0 2px 1px #78350d9e);
}
</style>

<script setup lang="ts">
const drawings = {
  crown: "M2 5l5 4 5-7 5 7 5-4-2.7 12H4.7zM5 19h14v2H5z",
  cards: "M5 17l-3-12 3-1 3 12M7 4l4-1 1 14M14 3l8 2-3 15-8-2z",
  deck: "M6 3h13v17H6zM3 6v13q0 3 4 3h9M9 7h7m-7 4h4",
  album: "M12 6Q8 3 2 5v15q6-2 10 1 4-3 10-1V5q-6-2-10 1v15M5 9h4m-4 4h4m6-4h4m-4 4h4",
  log: "M4 2h16v20H4zM8 7h8M8 11h8M8 15h4",
  武器: "M5 15l4 4M2 22l5-5M8 15L19 3l3-1-1 4-11 11zM2 2l3 1 6 7m3 5 7 7m-2-7-4 4",
  防具: "M12 2L3 6c0 8 3 13 9 16 6-3 9-8 9-16zM12 4v16M6 8l6-3 6 3q-1 7-6 11Q7 15 6 8z",
  进攻马: "M4 21q1-7 4-10L5 13q-2 1-3-2l5-7V1l4 3q9 1 10 17H4zM11 5q6 3 6 13M8 8h1",
  防御马: "M12 1L1 12l11 11 11-11zM12 5l-7 7 7 7 7-7z",
  turn: "M7 2h10v20H7zM11 19h2M20 4l2 3-3 1M4 20l-2-3 3-1",
};
defineProps<{ icon: keyof typeof drawings }>();
</script>
<template>
 <svg class="fh-emblem" aria-hidden="true" viewBox="0 0 24 24" :fill="icon==='crown'||icon==='cards'?'currentColor':'none'" :stroke="icon==='crown'?'none':'currentColor'" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
   <path :d="drawings[icon]"/>
 </svg>
</template>

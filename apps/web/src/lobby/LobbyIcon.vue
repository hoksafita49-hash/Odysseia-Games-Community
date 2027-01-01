<script setup lang="ts">
const paths = {
  boat: "M11 2 3 14h8Zm3 3v9h7ZM2 17h20l-3 4H5z",
  settings:
    "M10 3h4l.6 2.4 2.1 1.2 2.3-.7 2 3.4-1.8 1.8v2l1.8 1.8-2 3.4-2.3-.7-2.1 1.2L14 21h-4l-.6-2.2-2.1-1.2-2.3.7-2-3.4 1.8-1.8v-2L3 9.3l2-3.4 2.3.7 2.1-1.2z M15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0Z",
  down: "m6 9 6 6 6-6",
  check: "m5 12 4.5 4.5L19 7",
  eye: "M2 12Q12 -3 22 12 12 27 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
  book: "M12 6Q8 3 2.5 5v14Q8 17 12 20q4-3 9.5-1V5Q16 3 12 6v14",
  plus: "M4 12h16M12 4v16",
  friends:
    "M12.5 8a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0ZM2 20c0-8 14-8 14 0M16 5a3 3 0 0 1 0 6m2 3q4 1 4 6",
  flash: "M14 2 4 14h7l-1 8 10-12h-7z",
};
defineProps<{ name: keyof typeof paths }>();
</script>
<template>
  <svg width="20" height="20" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" fill="none" aria-hidden="true"><path :d="paths[name]"/></svg>
</template>

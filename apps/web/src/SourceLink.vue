<script setup lang="ts">
const href = import.meta.env.ODYSSEIA_SOURCE_URL;
const version = import.meta.env.ODYSSEIA_REVISION?.slice(0, 8);
</script>

<template>
  <div v-if="href && version" class="og-source">
    <a :href="href" target="_blank" rel="noopener noreferrer">本版本源码 · {{ version }}</a>
    <a href="/THIRD_PARTY_NOTICES.txt" target="_blank" rel="noopener noreferrer">第三方声明</a>
  </div>
</template>

<style scoped>
.og-source {display:flex;flex-wrap:wrap;align-items:center;justify-content:center;column-gap:1rem;font-size:.82rem}
.og-source a {display:inline-flex;align-items:center;min-height:2.75rem;color:#205649;text-decoration:underline;text-underline-offset:.2em;}
.og-source a:focus-visible {outline:2px solid currentColor;outline-offset:2px}
</style>

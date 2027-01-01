<template>
 <svg class="fh-field" aria-hidden="true" viewBox="0 0 820 720" fill="none" stroke="currentColor" preserveAspectRatio="none">
  <circle v-for="r in [148,165,238,247,318,333,344]" :key="r" cx="410" cy="360" :r="r" :stroke-width="r===318?5:2"/>
  <path v-for="i in 48" :key="i" :transform="`rotate(${i*7.5} 410 360)`" stroke-width="3" :d="`M410 37v${i%3?15:30}m0 8 4 8-4 8-4-8z`"/>
  <path v-for="i in 12" :key="`m${i}`" :transform="`rotate(${i*30} 410 360)`" stroke-width="3" d="M376 143q36-34 68 0-23 7-34 26-9-18-34-26Z"/>
 </svg>
</template>

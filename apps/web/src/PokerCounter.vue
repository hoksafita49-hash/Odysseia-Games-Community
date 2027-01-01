<script setup lang="ts">
import { computed } from "vue";
import { inspectUnplayed, points } from "./doudizhu-v2-count.js";
import type { DView } from "./table-views.js";

const props = defineProps<{ view: DView }>();
const record = computed(() => inspectUnplayed(props.view));
</script>

<template>
  <div v-if="view.self" class="dv-tally">
    <div v-if="typeof record === 'string'" role="status" :data-reason="record">
      {{ record === "等待定地主" ? record : "本局记录不完整，暂不可用" }}
    </div>
    <template v-else>
      <div class="dv-caption">未出牌数（不含本人手牌）</div>
      <div class="dv-points">
        <div v-for="(n, i) in record" :key="points[i]">
          <strong>{{ points[i] }}</strong>
          <output :key="n" :class="{ empty: n === 0 }">{{ n }}</output>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.dv-tally {
  text-align: center;
  color: #fff7d9;
  font: 600 clamp(12px, 1.1vw, 16px) / 1.15 system-ui, sans-serif;
}
.dv-caption {
  font-size: 0.85em;
  color: #f6d698;
  margin-bottom: 2px;
}
.dv-points {
  display: grid;
  grid-template-columns: repeat(2, 1.85fr) repeat(13, 1fr);
  min-width: min(68vw, 27em);
}
.dv-points strong,
.dv-points output {
  display: block;
  white-space: nowrap;
}
.dv-points > div:first-child strong {
  color: #ffae95;
}
.dv-points output {
  font-variant-numeric: tabular-nums;
  color: #ffda88;
}
.dv-points output.empty {
  opacity: 0.57;
}
@media (prefers-reduced-motion: no-preference) {
  .dv-points output {
    transition: color 180ms;
  }
  @starting-style {
    .dv-points output {
      color: white;
    }
  }
}
</style>

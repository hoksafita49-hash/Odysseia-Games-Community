<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import jade from "./landscape/art0.webp";
import gold from "./landscape/art1.webp";
import ripple from "./landscape/art2.webp";
import coil from "./landscape/art3.webp";
import { paintMahjong } from "./mahjong-art.js";
import { motionKey, readFlag } from "./table-visual.js";

const props = defineProps<{ label: string; theme: number; duration: number; sample?: number }>();
const canvas = ref<HTMLCanvasElement>();
const rendered = ref(false);
const showing = ref(false);
let stop: (() => void) | undefined;
function play() {
  stop?.();
  const node = canvas.value;
  if (!node || !Number.isInteger(props.theme) || props.theme < 0 || props.theme > 15) return;
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
  const still = () =>
    reduce.matches ||
    readFlag(motionKey) ||
    !!node.closest(".m-table")?.querySelector('[data-reduced="true"]');
  const duration = props.duration;
  const begun = performance.now();
  const end = begun + duration;
  let id = 0;
  const ctx = node.getContext("2d");
  const img = new Image();
  rendered.value = false;
  showing.value = true;
  function finish() {
    cancelAnimationFrame(id);
    showing.value = false;
    rendered.value = false;
    ctx?.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  }
  const timer = window.setTimeout(finish, duration);
  stop = () => {
    clearTimeout(timer);
    finish();
  };
  if (!ctx || still()) return;
  img.decoding = "async";
  img.src = [jade, gold, ripple, coil][Math.floor(props.theme / 4)] ?? ripple;
  function draw(t: number) {
    if (t >= end) {
      finish();
      return;
    }
    if (still()) {
      rendered.value = false;
      return;
    }
    if (img.complete && img.naturalWidth && ctx) {
      try {
        paintMahjong(ctx, img, props.theme, props.label, Math.max(0, (t - begun) / duration));
        rendered.value = true;
      } catch {
        rendered.value = false;
        return;
      }
    }
    id = requestAnimationFrame(draw);
  }
  id = requestAnimationFrame(draw);
}
onMounted(play);
watch(() => [props.sample, props.label, props.theme, props.duration], play);
onBeforeUnmount(() => stop?.());
</script>
<template>
<div v-show="showing" class="table-art" aria-hidden="true">
  <canvas ref="canvas" v-show="rendered" width="1024" height="512"></canvas>
  <strong v-show="!rendered">{{label}}</strong>
</div>
</template>
<style scoped>
.table-art{pointer-events:none;position:absolute;inset:0;display:grid;place-items:center;isolation:isolate}
canvas{width:100%;height:100%;max-height:100%;object-fit:contain;mix-blend-mode:screen}
strong{color:#fff4bd;font-family:KaiTi,"Microsoft YaHei",serif;font-size:clamp(20px,5vw,64px);text-shadow:0 2px 2px #3a1300,0 0 12px #ff9725;background:#062e2fd9;border:1px solid #b99856;border-radius:18px;padding:.12em .6em}
</style>

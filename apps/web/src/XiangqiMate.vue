<script setup lang="ts">
import { computed, onBeforeUnmount, shallowRef, useId, watch } from "vue";
import type { FreeRoom } from "./free-room.js";
import { motionKey, readFlag } from "./table-visual.js";
import XiangqiWood from "./XiangqiWood.vue";
import { readXiangqiMate, sameChessSeat } from "./xiangqi-mate.js";

const props = defineProps<{ room: FreeRoom | null | undefined }>();
const prefix = `mate-${useId()}-`;
const cue = shallowRef<ReturnType<typeof readXiangqiMate>>(null);
const reduced = shallowRef(false);
const systemMotion = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)");

// 本次提示一旦切到静态就保持静态，避免关闭系统减动时重放旧棋局。
function keepStill(event: MediaQueryListEvent) {
  if (event.matches && cue.value) reduced.value = true;
}
systemMotion?.addEventListener("change", keepStill);
onBeforeUnmount(() => systemMotion?.removeEventListener("change", keepStill));

watch(
  () => props.room,
  (next, previous) => {
    // 同一终局的推送、回执和再开确认共用一幅图，不重新挂载。
    if (
      previous?.phase === "finished" &&
      next?.phase === "finished" &&
      sameChessSeat(previous, next)
    )
      return;
    cue.value =
      typeof document !== "undefined" && document.hidden ? null : readXiangqiMate(previous, next);
    if (cue.value) reduced.value = readFlag(motionKey) || !!systemMotion?.matches;
  },
);

const diagram = computed(() => {
  const c = cue.value;
  if (!c) return null;
  const red = c.side === "red";
  const corner = "general" in c;
  const stable = "rook" in c && !corner;
  const horses = "guard" in c;
  const smother = "center" in c;
  const partner = smother ? c.king : "rook" in c ? c.rook : horses ? c.guard : undefined;
  const jump = "exit" in c;
  // 本席在下，只翻转线路和棋位，字形保持正立。
  const viewerIsRed = red === c.won;
  const mirror = partner !== undefined && (viewerIsRed ? c.to > partner : c.to < partner);
  const gates = "gates" in c ? c.gates : undefined;
  const wide = smother || corner;
  const width = wide ? 330 : 162;
  const height = corner ? 312 : smother ? 220 : 236;
  const viewBox = `0 0 ${width} ${height}`;
  const transform = `translate(${mirror ? width : 0} ${c.won ? 0 : height}) scale(${mirror ? -1 : 1} ${c.won ? 1 : -1})`;
  const point = (x: number, y: number) => ({
    x: mirror ? width - x : x,
    y: c.won ? y : height - y,
  });
  const king = { point: c.king, glyph: red ? "将" : "帅", red: !red };
  const kingX = stable ? 81 : 65;
  const exitY = stable ? 182 : 118;
  const frame = {
    viewBox,
    transform,
    horses,
    stable,
    gates: gates?.map((label, i) => ({
      label,
      ...point((i === 0) === viewerIsRed ? 17 : 137, 41),
    })),
    exit: jump ? { point: c.exit, ...point(kingX, exitY) } : null,
    ring(i: number) {
      if (i === 2) return "#ff6738";
      const support = wide ? i > 0 : i === 1 && (jump || gates);
      return support ? "#83ece1" : "#ffdc85";
    },
  };
  if (corner) {
    return {
      ...frame,
      corner,
      smother,
      title: "挂角马",
      tip: red ? "车封宫心，帅锁侧门" : "车封宫心，将锁侧门",
      exit: null,
      gates: [
        { label: c.exit, ...point(124, 156) },
        { label: c.gate, ...point(206, 70) },
      ],
      tokens: [
        { point: c.to, glyph: "马", red, ...point(42, 242) },
        { point: c.rook, glyph: "车", red, ...point(288, 156) },
        { ...king, ...point(124, 70) },
        { point: c.general, glyph: red ? "帅" : "将", red, ...point(206, 242) },
        { point: c.advisor, glyph: red ? "士" : "仕", red: !red, ...point(42, 70) },
      ],
    };
  }
  if (smother) {
    const advisor = { glyph: red ? "士" : "仕", red: !red };
    return {
      ...frame,
      corner,
      smother,
      title: "闷宫杀",
      tip: red ? "借士打将，三门皆堵" : "借仕打帅，三门皆堵",
      tokens: [
        { point: c.to, glyph: "炮", red, ...point(40, 70) },
        { point: c.screen, ...advisor, ...point(132, 70) },
        { ...king, ...point(210, 70) },
        { point: c.blocker, glyph: "车", red: !red, ...point(288, 70) },
        { point: c.center, ...advisor, ...point(210, 150) },
      ],
    };
  }
  const caption = stable
    ? { title: "卧槽马", tip: "车封宫心，马卧宫侧" }
    : horses
      ? { title: "双马饮泉", tip: "一马封路，一马将军" }
      : gates
        ? { title: "马后炮", tip: "马封双门，炮借马架" }
        : { title: "重炮杀", tip: "双炮同线，前炮为架" };
  return {
    ...frame,
    ...caption,
    corner,
    smother,
    kingX,
    exitY,
    guardPath: stable ? "M128 182H81" : "M128 182Q65 182 65 118",
    jumpPath: stable ? "M34 182Q81 160 81 50" : "M34 182Q10 83 65 50",
    tokens: jump
      ? [
          { point: c.to, glyph: "马", red, ...point(34, 182) },
          { point: partner, glyph: stable ? "车" : "马", red, ...point(128, 182) },
          { ...king, ...point(kingX, 50) },
        ]
      : [
          { point: c.to, glyph: "炮", red, ...point(77, 195) },
          { point: c.screen, glyph: gates ? "马" : "炮", red, ...point(77, 118) },
          { ...king, ...point(77, 41) },
        ],
  };
});
</script>

<template>
  <aside v-if="cue && diagram" class="xq-mate" role="status" :class="{
    'xq-still': reduced,
    'xq-horses': diagram.horses,
    'xq-stable': diagram.stable,
    'xq-horse-screen': !!diagram.gates && !diagram.corner,
    'xq-corner': diagram.corner,
    'xq-smother': diagram.smother,
  }">
    <XiangqiWood class="xq-symbols" :prefix="prefix" />
    <svg class="xq-ray" :viewBox="diagram.viewBox" aria-hidden="true" focusable="false">
      <g v-if="diagram.corner" :transform="diagram.transform" fill="none">
        <path class="xq-shot xq-guard" d="M288 156H124" pathLength="1" stroke="#83ece1" stroke-width="5"/>
        <path class="xq-shot xq-guard" d="M206 242V70" pathLength="1" stroke="#83ece1" stroke-width="5"/>
        <path class="xq-shot" d="M42 242Q42 116 124 70" pathLength="1" stroke="#ff602c" stroke-width="9"/>
        <path class="xq-shot" d="M42 242Q42 116 124 70" pathLength="1" stroke="#ffedaf" stroke-width="3"/>
        <circle class="xq-flare" cx="124" cy="70" r="35" stroke="#fb7240" stroke-width="3"/>
      </g>
      <g v-else-if="diagram.smother" :transform="diagram.transform" fill="none">
        <path d="M40 70H288M210 70V150" stroke="#f1cd83" stroke-width="2"/>
        <path class="xq-shot xq-guard" d="M132 70L210 150 288 70" pathLength="1" stroke="#83ece1" stroke-width="5"/>
        <path class="xq-shot" d="M40 70Q132 172 210 70" pathLength="1" stroke="#ff602c" stroke-width="9"/>
        <path class="xq-shot" d="M40 70Q132 172 210 70" pathLength="1" stroke="#ffedaf" stroke-width="3"/>
        <circle class="xq-flare" cx="210" cy="70" r="35" stroke="#fb7240" stroke-width="3"/>
      </g>
      <g v-else-if="diagram.exit" :transform="diagram.transform" fill="none">
        <path class="xq-shot xq-guard" :d="diagram.guardPath" pathLength="1" stroke="#83ece1" stroke-width="4"/>
        <g :transform="`translate(${diagram.kingX} ${diagram.exitY})`">
          <circle r="11" fill="#124943" stroke="#acf3e3" stroke-width="2"/>
          <path d="M-5-5l10 10m0-10-10 10" stroke="#ffedaf" stroke-width="2"/>
        </g>
        <path class="xq-shot" :d="diagram.jumpPath" pathLength="1" stroke="#ff602c" stroke-width="7"/>
        <path class="xq-shot" :d="diagram.jumpPath" pathLength="1" stroke="#ffedaf" stroke-width="2"/>
        <circle class="xq-flare" :cx="diagram.kingX" cy="50" r="32" stroke="#fb7240" stroke-width="3"/>
      </g>
      <g v-else :transform="diagram.transform">
        <path d="M77 195V41" stroke="#f1cd83" stroke-width="2" />
        <path class="xq-shot" d="M77 195V41" pathLength="1" stroke="#ff602c" stroke-width="8" />
        <path class="xq-shot" d="M77 195V41" pathLength="1" stroke="#ffedaf" stroke-width="2" />
        <circle class="xq-flare" cx="77" cy="41" r="35" fill="none" stroke="#fb7240" stroke-width="3"/>
      </g>
      <g v-for="gate in diagram.gates" :key="gate.label" fill="none">
        <path v-if="!diagram.corner" class="xq-shot xq-guard" :d="`M77 118Q77 ${gate.y} ${gate.x} ${gate.y}`"
          pathLength="1" stroke="#83ece1" stroke-width="4"/>
        <g :transform="`translate(${gate.x} ${gate.y})`">
          <circle r="11" fill="#124943" stroke="#acf3e3" stroke-width="2"/>
          <path d="M-5-5l10 10m0-10-10 10" stroke="#ffedaf" stroke-width="2"/>
          <text text-anchor="middle" :y="diagram.corner ? (cue.won ? -23 : 40) : (cue.won ? -18 : 30)" fill="#acf3e3">{{ gate.label }}</text>
        </g>
      </g>
      <text v-if="diagram.exit" :x="diagram.exit.x + (diagram.stable ? -10 : 18)"
        :y="diagram.exit.y + (diagram.stable ? (cue.won ? 37 : -25) : 6)" fill="#acf3e3">{{ diagram.exit.point }}</text>
      <g v-for="(token, i) in diagram.tokens" :key="token.point" :transform="`translate(${token.x} ${token.y})`">
        <circle :r="diagram.exit ? 32 : 35" fill="none" :stroke="diagram.ring(i)"
          stroke-dasharray="40 15" stroke-width="2.4" />
        <g :class="{ 'xq-rear': i === 0 }">
          <use :href="`#${prefix}${token.glyph}`" transform="translate(-32 -30) scale(.64)"
            :color="token.red ? '#ac2116' : '#23190f'" />
        </g>
        <text v-if="diagram.smother || diagram.corner" text-anchor="middle" :y="token.y < 110 ? -43 : 57" fill="#ffeac3">{{ token.point }}</text>
        <text v-else-if="diagram.gates && i === 2" x="35" :y="cue.won ? 42 : -31" fill="#ffeac3">{{ token.point }}</text>
        <text v-else :x="diagram.exit && i !== 2 ? -10 : 42" :y="diagram.exit && i !== 2 ? (cue.won ? 49 : -38) : 6" fill="#ffeac3">{{ token.point }}</text>
      </g>
    </svg>
    <div class="xq-caption">
      <span>{{ cue.side === 'red' ? '红方' : '黑方' }} · 第 {{ cue.ply }} 手</span>
      <strong>{{ diagram.title }}</strong>
      <span>{{ diagram.tip }}</span>
      <small>末着　{{ cue.from }} → {{ cue.to }}</small>
    </div>
  </aside>
</template>

<style scoped>
/* 终局页下方接一幅棋路图，保持离开和再开按钮的原位置与焦点。 */
:global(.club:has(+ .xq-mate)) {
  min-height: auto;
  padding-bottom: 0;
}
.xq-mate {
  position: relative;
  display: grid;
  grid-template-columns: 40% 1fr;
  align-items: center;
  box-sizing: border-box;
  width: min(90%, 29rem);
  margin: clamp(14px, 4vh, 32px) auto max(16px, env(safe-area-inset-bottom));
  padding: 10px min(4vw, 22px) 10px 0;
  overflow: hidden;
  border: 1px solid #725331;
  border-radius: 12px;
  box-shadow: 0 5px 12px #3f2c141f, inset 0 0 0 4px #163330, inset 0 0 0 5px #cba76a;
  background:
    linear-gradient(100deg, #08201fd1, #112f29c9 52%, #0a211eeb),
    url("./xiangqi-v2-pines.svg") center / cover #193b35;
  color: #fff3d4;
  text-align: center;
  pointer-events: none;
}
.xq-symbols {
  position: absolute;
  width: 0;
  height: 0;
}
.xq-ray {
  width: 100%;
  max-height: 15rem;
}
.xq-ray text {
  font: 17px monospace;
}
.xq-corner,
.xq-smother {
  grid-template-columns: 52% 1fr;
  padding-left: min(2vw, 9px);
}
.xq-corner .xq-ray text,
.xq-smother .xq-ray text {
  font-size: 23px;
}
.xq-caption {
  display: grid;
  gap: 5px;
  padding: 10px 0;
  font: 600 clamp(0.875rem, 3.7vw, 1rem) / 1.45 "Kaiti SC", KaiTi, "Songti SC", serif;
}
.xq-caption > span:first-child {
  justify-self: center;
  padding: 1px 9px;
  border: 1px solid #e6bc80;
  border-radius: 3px;
  color: #fff2ca;
  background: #952f21;
  font-size: 0.875rem;
}
.xq-caption strong {
  color: #ffdc85;
  font-size: clamp(2rem, 10vw, 3.5rem);
  letter-spacing: 0.08em;
  text-shadow: 0 2px #834715, 0 3px 4px #0d201c;
}
.xq-horses .xq-caption strong {
  font-size: clamp(1.4rem, 7.4vw, 2.5rem);
}
.xq-caption small {
  color: #ead4aa;
  font: 0.875rem / 1.5 monospace;
}
.xq-flare {
  opacity: 0;
  transform-box: fill-box;
  transform-origin: center;
}
@media (prefers-reduced-motion: no-preference) {
  .xq-mate:not(.xq-still) .xq-rear {
    animation: xq-seat 210ms ease-out both;
  }
  .xq-mate:not(.xq-still) .xq-shot {
    stroke-dasharray: 1;
    animation: xq-trace 360ms 160ms ease-in both;
  }
  .xq-mate:not(.xq-still) .xq-guard {
    animation-delay: 0ms;
  }
  .xq-mate:not(.xq-still) .xq-flare {
    animation: xq-ember 580ms 520ms ease-out;
  }
  .xq-mate:not(.xq-still) strong {
    animation: xq-seal 360ms 480ms ease-out both;
  }
}
@keyframes xq-seat {
  from { transform: scale(1.22); opacity: 0; }
}
@keyframes xq-trace {
  from { stroke-dashoffset: 1; }
  to { stroke-dashoffset: 0; }
}
@keyframes xq-ember {
  from { opacity: 1; transform: scale(0.84); }
  to { opacity: 0; transform: scale(1.6); }
}
@keyframes xq-seal {
  from { opacity: 0; transform: scale(1.18); }
}
@media (max-height: 510px) {
  .xq-mate {
    width: min(92%, 25rem);
    margin-top: 8px;
    padding-block: 5px;
  }
  .xq-ray {
    max-height: 122px;
  }
  .xq-caption {
    gap: 1px;
    padding-block: 5px;
  }
  .xq-caption strong,
  .xq-horses .xq-caption strong {
    font-size: 1.7rem;
  }
}
</style>

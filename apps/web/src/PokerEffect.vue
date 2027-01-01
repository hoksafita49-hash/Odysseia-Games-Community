<script setup lang="ts">
import { onUnmounted, useId } from "vue";
import type { DView } from "./table-views.js";

const props = defineProps<{ kind: NonNullable<DView["effect"]> }>();
const emit = defineEmits<{ done: [] }>();
const id = useId();
const captions = { bomb: "炸弹", plane: "飞机", rocket: "王炸", spring: "春天", deal: "" };
const duration = props.kind === "rocket" ? 1250 : props.kind === "bomb" ? 1000 : undefined;
const timer = setTimeout(() => emit("done"), duration ?? (props.kind === "deal" ? 820 : 940));
onUnmounted(() => clearTimeout(timer));
</script>

<template>
  <div class="dv-effect" :class="kind" aria-hidden="true"
    :style="duration ? { '--dv-impact': `${duration}ms` } : undefined"
    @animationend.self="duration && $event.elapsedTime === 0 && emit('done')">
    <template v-if="kind === 'deal'">
      <i v-for="n in 51" :key="n" :style="{ animationDelay: (n - 1) * 10 + 'ms' }"></i>
    </template>
    <template v-else>
      <svg aria-hidden="true" viewBox="0 0 640 240" class="dv-flare" fill="none">
        <defs>
          <linearGradient :id="id+'gold'" x2="0" y2="1">
            <stop stop-color="#fffef6"/><stop offset=".48" stop-color="#ffe97c"/>
            <stop offset=".66" stop-color="#e87910"/><stop offset="1" stop-color="#fffacc"/>
          </linearGradient>
          <linearGradient v-for="(hue,i) in ['#78d9ff','#ff5e20']" :key="hue" :id="id+'wing'+i">
            <stop stop-color="#fffdf1"/><stop offset=".4" :stop-color="hue"/><stop offset="1" :stop-color="hue" stop-opacity="0"/>
          </linearGradient>
          <radialGradient :id="id+'shell'" cx=".3" cy=".23">
            <stop stop-color="#966d53"/><stop offset=".6" stop-color="#3d2433"/><stop offset="1" stop-color="#160d1b"/>
          </radialGradient>
        </defs>
        <g class="dv-aura" :stroke="'url(#'+id+'gold)'">
          <ellipse cx="320" cy="192" rx="184" ry="19" stroke-width="3"/>
          <ellipse cx="320" cy="192" rx="151" ry="13" opacity=".66"/>
        </g>
        <g v-if="kind==='rocket'">
          <g v-for="s in [0,1]" :key="s" :transform="s ? undefined : 'translate(640 0) scale(-1 1)'">
            <g class="dv-wing" :fill="'url(#'+id+'wing'+s+')'">
              <path d="M368 182C425 36 491 112 617 3C567 140 435 98 368 182Z"/>
              <path d="M368 182C430 81 523 161 620 69C571 183 466 114 368 182Z"/>
              <path d="M368 182C476 126 510 193 609 130C554 224 463 149 368 182Z"/>
              <path d="M386 172Q444 84 522 86M435 151Q520 123 570 127" stroke="#fff9bd" stroke-width="2"/>
            </g>
          </g>
        </g>
        <g v-else-if="kind==='plane'">
          <path d="M53 110C3 211 470 264 588 52" stroke="#5eecff" stroke-width="9" opacity=".6"/>
          <path d="M72 112C-8 200 464 265 575 57" stroke="#ffed8d" stroke-width="5"/>
          <g class="dv-glider" stroke="#fff5b0" stroke-width="2">
            <path d="M470 69 606 20 536 114 516 82 493 90Z" :fill="'url(#'+id+'gold)'"/>
            <path d="M492 81 606 20 516 82 497 101Z" fill="#ae5300"/>
            <path d="M495 101 516 82 521 90Z" fill="#ffe7aa"/>
            <path d="m548 68 3 6 7 1-6 5 1 7-6-4-7 3 3-7-5-5 7-1Z" fill="#fffada"/>
          </g>
        </g>
        <g v-else-if="kind==='bomb'">
          <g class="dv-shock" stroke="#ff962e">
            <ellipse cx="320" cy="132" rx="133" ry="68" stroke-width="5"/>
            <ellipse cx="320" cy="132" rx="111" ry="57" stroke="#ffecab" stroke-width="2"/>
          </g>
          <g class="dv-blast" :fill="'url(#'+id+'gold)'">
            <path v-for="k in 20" :key="k" :transform="'rotate('+18*k+' 320 131)'"
              d="M314 52 320 9 327 58 320 47Z"/>
          </g>
          <circle cx="432" cy="70" r="31" :fill="'url(#'+id+'shell)'" stroke="#ffd87c" stroke-width="3"/>
          <path d="M446 45Q442 22 476 30T501 13" stroke="#ffb55e" stroke-width="6"/>
          <path class="dv-spark" d="M501 0 506 8 525 6 513 16 523 31 506 24 494 36 495 21 480 13 496 10Z" fill="#fff68b"/>
          <path d="M431 54Q419 69 418 74Q420 81 429 77L426 84H437L434 77Q446 81 445 73Z" fill="#ffc765"/>
        </g>
        <g v-else>
          <g v-for="k in 9" :key="k" :transform="'translate('+(60*k)+' '+(120+35*(k%3))+')'">
            <path v-for="j in 5" :key="j" :transform="'rotate('+72*j+')'"
              d="M0 0Q-21-27 0-23Q21-27 0 0" fill="#ffb7ae"/>
            <circle r="5" fill="#ffe08a"/>
          </g>
        </g>
        <g v-for="n in 16" :key="n" :transform="'translate('+(30+37*n)+' '+(44+(n*83)%146)+')'">
          <path class="dv-star" d="M0-10 2-2 9 0 2 2 0 10-2 2-9 0-2-2Z" fill="#fffbd3"/>
        </g>
      </svg>
      <b>{{ captions[kind] }}</b>
    </template>
  </div>
</template>

<style scoped>
.dv-effect {
  position:absolute;
  inset:0;
  overflow:hidden;
  pointer-events:none;
  animation:dv-glory var(--dv-impact,900ms) ease-out both;
}
.dv-effect i {
  position:absolute;
  left:50%;
  top:6%;
  width:min(6cqh,8cqw);
  aspect-ratio:.7;
  border:2px solid #ffe490;
  border-radius:9%;
  background:repeating-linear-gradient(45deg,#0e365e 0 3px,#395078 3px 4px);
  box-shadow:0 4px 8px #00152260;
  animation:dv-fly 270ms ease-out both;
  --tx:-40cqw;
  --ty:17cqh;
}
.dv-effect i:nth-child(3n+2){--tx:40cqw;}
.dv-effect i:nth-child(3n){--tx:-11cqw;--ty:65cqh;}
.dv-effect.deal {animation:none;}
.dv-effect b {
  position:absolute;
  left:50%;
  top:21%;
  transform:translate(-50%,-50%) skew(-9deg);
  color:#fff1a6;
  font:900 min(10cqh,10cqw)/1 var(--dv-script);
  text-shadow:0 -1px #fff,0 2px #8e4005,0 4px 2px #49280f,0 0 14px #002635,0 0 7px #ee8c22;
}
.bomb b,.rocket b {color:#ffdf69;text-shadow:0 -1px #fff,0 2px #b21a00,0 4px #6c0f00,0 0 14px #ff4400;}
.dv-flare {
  position:absolute;
  width:min(91cqh,76cqw);
  height:40cqh;
  left:50%;
  top:30%;
  transform:translate(-50%,-50%);
  filter:drop-shadow(0 0 4px #ffb33eaa);
}
.dv-aura,.dv-blast,.dv-wing,.dv-star {transform-box:fill-box; transform-origin:center;}
.dv-aura {animation:dv-ripple 680ms ease-out both;}
.dv-wing {transform-origin:left bottom;animation:dv-converge 540ms cubic-bezier(.2,.78,.2,1) both;}
.dv-star {animation:dv-pulse 360ms ease-in-out alternate 2;}
.rocket .dv-aura,.rocket .dv-star {animation-delay:210ms;}
.rocket .dv-star {animation-fill-mode:both;}
.dv-shock,.dv-spark {transform-box:fill-box;transform-origin:center;}
.dv-spark {animation:dv-spark 240ms ease-out both;}
.dv-shock {animation:dv-shock 560ms 210ms ease-out both;}
.dv-blast {animation:dv-flash 440ms 210ms ease-out both;}
.bomb .dv-aura {animation-delay:210ms;}
.dv-glider {animation:dv-flight 620ms cubic-bezier(.17,.7,.3,1) both;}
@keyframes dv-glory {0%,100% {opacity:0;} 12%,68% {opacity:1;}}
@keyframes dv-ripple {from {transform:scale(.45);}to{transform:scale(1.4);opacity:0;}}
@keyframes dv-pulse {from {transform:scale(.1);}to{transform:scale(1.4);}}
@keyframes dv-spark {
  from{transform:scale(.3) rotate(-36deg);}
  65%{transform:scale(1.35);opacity:1;}
  to{transform:scale(.55) rotate(18deg);opacity:0;}
}
@keyframes dv-shock {
  from{transform:scale(.22);opacity:0;}
  18%{opacity:1;}
  to{transform:scale(1.65);opacity:0;}
}
@keyframes dv-flash {from{transform:scale(.35);opacity:0;} 15%{opacity:1;}to{transform:scale(1.4);opacity:0;}}
@keyframes dv-converge {
  from{opacity:0;transform:translate(68%,-8%) scale(.72) rotate(10deg);}
  54%{opacity:1;transform:translateX(-8%) scale(.95);}
  to{transform:none;}
}
@keyframes dv-flight {from{transform:translate(-405px,91px) rotate(6deg);}to{transform:none;}}
@keyframes dv-fly {
  from{transform:translate(-50%,0) scale(.6);opacity:0;}
  22%,80%{opacity:1;}
  to{transform:translate(var(--tx),var(--ty)) rotate(20deg);opacity:0;}
}
@container lake (aspect-ratio <= 1) {
  .dv-flare {width:97cqw;top:39%;}
  .dv-effect b {top:31%;}
}
@media (prefers-reduced-motion:reduce){
  .dv-effect {display:none;}
}
</style>

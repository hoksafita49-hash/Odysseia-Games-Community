<script setup lang="ts">
import { useId } from "vue";
import PokerCrown from "./PokerCrown.vue";

defineProps<{ title: string }>();
const id = useId();
</script>

<template>
  <div class="dv-decree" aria-hidden="true">
    <svg aria-hidden="true" viewBox="0 0 500 120" fill="none" preserveAspectRatio="none">
      <defs>
        <linearGradient :id="id+'paper'">
          <stop stop-color="#a55719"/><stop offset=".18" stop-color="#f3ba65"/>
          <stop offset=".31" stop-color="#fff1cc"/><stop offset=".52" stop-color="#fff9e6"/>
          <stop offset=".73" stop-color="#ffe5b0"/><stop offset=".87" stop-color="#d89537"/>
          <stop offset="1" stop-color="#8d3a10"/>
        </linearGradient>
        <linearGradient :id="id+'roller'">
          <stop stop-color="#86410c"/><stop offset=".18" stop-color="#f3ba59"/>
          <stop offset=".4" stop-color="#fff9c8"/><stop offset=".61" stop-color="#ffda79"/>
          <stop offset="1" stop-color="#944708"/>
        </linearGradient>
        <linearGradient :id="id+'silk'" x2="0" y2="1">
          <stop stop-color="#ffcf59"/><stop offset=".28" stop-color="#e84514"/>
          <stop offset=".7" stop-color="#8b1d0e"/><stop offset="1" stop-color="#ff913b"/>
        </linearGradient>
      </defs>
      <g stroke="#ffdf8a" stroke-width="1.5">
        <g v-for="side in [0,1]" :key="side" :transform="side?'translate(500) scale(-1 1)':undefined">
          <path d="M143 54C103 76 89 16 44 54Q24 75 3 59Q24 82 53 74L46 93Q71 94 81 79C101 55 118 111 148 86Z" :fill="'url(#'+id+'silk)'"/>
          <path d="M59 83C80 35 117 103 129 67M76 56Q90 39 103 63Q93 52 76 56" stroke="#ffbc43"/>
        </g>
        <path d="M112 46Q250 2 388 46L366 109Q318 95 280 101Q250 106 220 101Q182 95 134 109Z" :fill="'url(#'+id+'paper)'"/>
        <path d="M128 49Q250 14 372 49M140 100Q185 88 220 95Q250 100 280 95Q315 88 360 100" stroke="#dc9e45"/>
        <g v-for="side in [0,1]" :key="'roll'+side" :transform="side?'translate(500) scale(-1 1)':undefined">
          <g transform="rotate(-20 128 70)" :fill="'url(#'+id+'roller)'">
            <rect x="120" y="16" width="16" height="90" rx="7"/>
            <rect x="112" y="24" width="32" height="88" rx="12"/>
            <ellipse cx="128" cy="106" rx="15" ry="6" fill="#8a410a"/>
            <path d="M111 35Q128 27 145 35M111 98Q128 90 145 98" stroke-width="3"/>
          </g>
          <path d="M101 71Q95 92 76 103M104 73Q96 96 82 105M106 76Q105 98 88 109" stroke-width="3"/>
          <circle cx="102" cy="72" r="5" :fill="'url(#'+id+'roller)'"/>
        </g>
      </g>
    </svg>
    <PokerCrown />
    <b :data-title="title" />
  </div>
</template>

<style scoped>
.dv-decree {
  position: relative;
  width: 100%;
  height: 100%;
  filter: drop-shadow(0 3px 3px #14232788);
}
.dv-decree > svg:first-child { width: 100%; height: 100%; }
.dv-decree .dv-crown {
  position: absolute;
  width: 16%;
  height: 47%;
  top: -21%;
  left: 42%;
}
.dv-decree b {
  position: absolute;
  inset: 25% 20% 14%;
  display: grid;
  place-items: center;
  color: #7b220a;
  font: 1000 min(7.2cqh,4.1cqw) / 1 "STKaiti","KaiTi","Kaiti SC",var(--serif,serif);
  letter-spacing: .08em;
  text-shadow: 0 1px #fff, 0 -1px #4b1100;
}
.dv-decree b::after { content: attr(data-title); }
@container lake (aspect-ratio <= 1) {
  .dv-decree b {font-size:min(6.5cqh,8cqw);}
}
</style>

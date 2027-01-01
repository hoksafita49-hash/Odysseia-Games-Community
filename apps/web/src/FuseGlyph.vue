<script setup lang="ts">
import { useId } from "vue";
import type { FuseKind } from "./fuse-view.js";

defineProps<{ kind: FuseKind }>();
const id = useId();
const paint = `url(#${id}-paint)`;
const metal = `url(#${id}-steel)`;
const gold = `url(#${id}-gold)`;
</script>

<template>
<svg aria-hidden="true" viewBox="0 0 96 96" class="fw-glyph" stroke-linecap="round" stroke-linejoin="round">
  <defs>
    <radialGradient :id="id+'-paint'" cx=".32" cy=".19" r=".84">
      <stop stop-color="white" offset="0" />
      <stop stop-color="var(--tint)" offset=".37" />
      <stop stop-color="var(--ink)" offset=".92" />
      <stop stop-color="var(--tint)" offset="1" />
    </radialGradient>
    <linearGradient :id="id+'-steel'" x2=".45" y2="1">
      <stop stop-color="#f4f8ff"/><stop offset=".42" stop-color="#acb8d1"/>
      <stop offset=".72" stop-color="#657394"/><stop offset="1" stop-color="#343a57"/>
    </linearGradient>
    <linearGradient :id="id+'-gold'" x2=".22" y2="1">
      <stop stop-color="#fff8bd"/><stop offset=".46" stop-color="#ffca58"/>
      <stop offset=".8" stop-color="#dd7c23"/><stop offset="1" stop-color="#ffce69"/>
    </linearGradient>
  </defs>

  <g v-if="kind==='bomb'">
    <!-- 猫耳弹体和引线 -->
    <path d="M47 35C43 12 62 29 61 12" stroke="#3e2759" stroke-width="6" fill="none"/>
    <path d="M47 32C43 13 63 30 60 12" stroke="#ffc667" stroke-width="2" fill="none"/>
    <path d="m61 1 3 8 9-2-6 7 5 7-9-3-5 7-1-9-8-2 8-5Z" fill="#ff7953"/>
    <circle cx="61" cy="13" r="4" fill="#fffbc8"/>
    <rect x="36" y="24" width="23" height="15" rx="5" :fill="metal" stroke="#293451" stroke-width="2"/>
    <path d="M17 49 15 25Q15 20 21 23L38 33Q48 30 58 33L75 23Q81 20 81 25L79 49C96 98 0 98 17 49Z" :fill="paint" stroke="#282749" stroke-width="3"/>
    <path d="m21 30 11 7-10 7Zm54 0-11 7 10 7Z" fill="#ffa990"/>
    <path d="M28 45q7-7 19-7" stroke="#b5d6ff" opacity=".6" stroke-width="4" fill="none"/>
    <path d="m33 53 5 4-5 3m30-7-5 4 5 3" fill="none" stroke="#fff5bb" stroke-width="4"/>
    <path d="M41 66q4 5 7-2 3 7 7 2" fill="none" stroke="white" stroke-width="2.8"/>
    <path d="m23 62-14-2m14 8L10 71m63-9 14-2m-14 8 13 3" stroke="#fff4d3" stroke-width="2.5"/>
  </g>
  <g v-else-if="kind==='defuse'" transform="rotate(-39 48 48)">
    <path d="M35 43C40 62 21 65 21 82M58 43C52 62 73 65 73 82" fill="none" stroke="#8e252c" stroke-width="15"/>
    <path d="M35 45C39 60 21 66 21 79M58 45C54 60 73 66 73 79" fill="none" :stroke="paint" stroke-width="14"/>
    <path d="M32 50Q31 57 24 65M55 49Q57 57 62 60" fill="none" stroke="#ffb0a6" stroke-width="3"/>
    <path d="M29 45 34 34Q22 20 39 5L41 22 51 24 55 6Q72 19 59 34L65 45 56 51 48 41Q40 41 38 51Z" :fill="metal" stroke="#525874" stroke-width="1.5"/>
    <circle cx="47" cy="32" r="6.5" fill="#43506d"/><circle cx="47" cy="31" r="4" fill="#e3edf9"/>
  </g>
  <g v-else-if="kind==='peek'" transform="rotate(-30 48 48)">
    <path d="M8 42h26v15H8z" :fill="metal" stroke="#3f355d" stroke-width="2"/>
    <rect x="5" y="38" width="9" height="23" rx="4" :fill="gold" stroke="#925634" stroke-width="2"/>
    <path d="M24 37h26v25H24Z" :fill="paint" stroke="var(--ink)" stroke-width="2.5"/>
    <rect x="20" y="34" width="8" height="31" rx="3" :fill="gold" stroke="#a96239" stroke-width="2"/>
    <path d="m41 32 34-6v47l-34-6Z" :fill="paint" stroke="var(--ink)" stroke-width="2.5"/>
    <path d="M43 32v35m6-36v37" stroke="#ffe69b" stroke-width="3"/>
    <ellipse cx="75" cy="49.5" rx="13" ry="24" :fill="gold" stroke="#a96239" stroke-width="2"/>
    <ellipse cx="77" cy="49.5" rx="8" ry="18" fill="#194776"/>
    <path d="M76 35q-9 13 1 28 7-13-1-28" fill="#62e9fb"/>
    <path d="M76 38v7" stroke="white" stroke-width="3.5"/>
    <path d="m32 12 3 8 8 3-8 3-3 8-3-8-8-3 8-3Z" fill="#d290f7"/>
  </g>
  <g v-else-if="kind==='predict'">
    <circle cx="47" cy="49" r="39" :fill="metal" stroke="#36438b" stroke-width="2.5"/>
    <circle cx="47" cy="49" r="33" fill="#242e6d" stroke="var(--ink)" stroke-width="2"/>
    <g stroke="#5acfea" stroke-width="1.7" opacity=".85" fill="none">
      <circle cx="47" cy="49" r="23"/><circle cx="47" cy="49" r="12"/>
      <path d="M15 49h64M47 17v64"/>
    </g>
    <path d="M47 49 52 17a32 32 0 0 1 26 26Z" fill="#36e9d6" opacity=".58"/>
    <path d="M47 49 74 32" stroke="#c8fff9" stroke-width="3.5"/>
    <circle cx="47" cy="49" r="4" fill="#fff"/>
    <circle cx="63" cy="37" r="7" fill="#ff794e" stroke="#ffeb9c" stroke-width="3"/>
    <circle cx="30" cy="57" r="3" fill="#86fff1"/>
    <path d="M11 31q4-11 18-18" fill="none" stroke="#fff" stroke-width="3"/>
  </g>
  <g v-else-if="kind==='shuffle' || kind==='reverse'">
    <g v-if="kind==='shuffle'" :fill="paint" stroke="var(--ink)" stroke-width="1.4">
      <path d="M10 26Q10 20 16 20H23C47 20 51 62 67 62V54Q67 49 72 53L87 66Q91 70 87 74L72 86Q67 90 67 84V76C41 76 39 34 23 34H16Q10 34 10 29Z"/>
      <path d="M10 69Q10 63 16 63H22C38 63 42 21 67 21V13Q67 7 72 11L87 24Q91 28 87 32L72 45Q67 49 67 43V35C52 35 48 77 23 77H16Q10 77 10 69Z"/>
    </g>
    <g v-else :fill="paint" stroke="var(--ink)" stroke-width="1.2">
      <path d="M12 49A36 36 0 0 1 68 19L73 13Q78 9 79 15L81 40Q81 44 77 44L53 40Q48 39 51 35L56 30A21 21 0 0 0 28 49Q20 58 12 49Z"/>
      <path d="M12 49A36 36 0 0 1 68 19L73 13Q78 9 79 15L81 40Q81 44 77 44L53 40Q48 39 51 35L56 30A21 21 0 0 0 28 49Q20 58 12 49Z" transform="rotate(180 48 49)"/>
    </g>
  </g>
  <g v-else-if="kind==='bottom'" transform="rotate(14 48 48)">
    <path d="M43 23h10v46q12-1 19-10l-8-2L82 43l1 24-6-4q-7 15-29 24-22-9-29-24l-6 4 1-24 18 14-8 2q7 9 19 10Z" :fill="paint" stroke="#155872" stroke-width="3"/>
    <circle cx="48" cy="19" r="11" :fill="gold" stroke="#9c5d29" stroke-width="2"/>
    <circle cx="48" cy="19" r="5" fill="#fffbdf" stroke="#9c5d29" stroke-width="2"/>
    <rect x="26" y="31" width="44" height="9" rx="4" :fill="gold" stroke="#935323" stroke-width="2"/>
    <path d="M65 43C64 53 38 50 38 60Q38 67 54 65" stroke="#f5b74c" stroke-width="5" fill="none"/>
    <path d="M24 68q5 6 15 8" stroke="#baffed" stroke-width="3" fill="none"/>
  </g>
  <g v-else-if="kind==='skip'" transform="rotate(-10 48 48)">
    <path d="M54 49C64 17 84 20 90 11Q92 27 80 32L88 30Q87 43 67 46L80 45Q76 55 62 56Z" fill="#f8feff" stroke="#9cbffe" stroke-width="2.5"/>
    <path d="M10 67Q11 53 30 52L43 27Q45 23 53 26L64 33 62 49Q80 59 79 73Q42 84 10 72Z" :fill="paint" stroke="var(--ink)" stroke-width="2"/>
    <path d="M11 67Q44 77 79 67L80 75Q50 88 13 76Z" fill="#fff" stroke="#8fb1f2" stroke-width="2"/>
    <path d="M37 39 49 45M33 46 44 52M23 57Q15 57 14 61" stroke="white" stroke-width="4"/>
  </g>
  <g v-else-if="kind==='delegate'">
    <path d="M7 37h25M12 50h14M4 63h24" fill="none" stroke="var(--tint)" stroke-width="5"/>
    <g transform="rotate(-13 51 53)">
      <rect x="21" y="27" width="65" height="50" rx="7" :fill="paint" stroke="var(--ink)" stroke-width="3"/>
      <path d="m24 31 30 26 29-26M24 73l20-21m20 0 19 21" fill="none" stroke="#fff5cb" stroke-width="4"/>
      <circle cx="54" cy="56" r="14" fill="#ae4239" stroke="#ffd77b" stroke-width="3"/>
      <path d="M47 56h14l-6-6m6 6-6 6" stroke="#fff9d7" stroke-width="3.5" fill="none"/>
    </g>
  </g>
  <g v-else-if="kind==='request'">
    <g transform="rotate(-16 36 50)">
      <rect x="16" y="17" width="43" height="61" rx="7" :fill="gold" stroke="#af6936" stroke-width="2"/>
      <rect x="20" y="21" width="35" height="53" rx="5" stroke="#fff4ba" stroke-width="2" fill="none"/>
    </g>
    <g transform="rotate(12 58 40)">
      <rect x="35" y="12" width="44" height="62" rx="7" fill="#fffdf1" stroke="#d68a32" stroke-width="3"/>
      <path d="M57 23v34M43 45l14 14 14-14" fill="none" :stroke="paint" stroke-width="8"/>
    </g>
  </g>
  <g v-else-if="kind==='swap'">
    <rect x="9" y="25" width="35" height="52" rx="7" :fill="paint" stroke="#107993" stroke-width="2" transform="rotate(-9 25 47)"/>
    <rect x="54" y="21" width="34" height="52" rx="7" :fill="gold" stroke="#b87328" stroke-width="2" transform="rotate(9 72 47)"/>
    <path d="M26 37H68L57 26M70 59H28L39 70" fill="none" stroke="#154d78" stroke-width="10"/>
    <path d="M26 36H68L57 25M70 58H28L39 69" fill="none" stroke="#f6ffff" stroke-width="6"/>
  </g>
</svg>
</template>

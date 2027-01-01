<script setup lang="ts">
import { useId } from "vue";

const id = useId();
const paint = (name: string) => "url(#" + id + name + ")";
</script>

<template>
  <div class="dv-lake" aria-hidden="true">
    <!-- 自绘远景与平台分层。窄屏裁去远景两翼，桌沿始终按容器重排。 -->
    <svg aria-hidden="true" class="dv-vista" viewBox="0 0 1600 520" preserveAspectRatio="xMidYMid slice">
      <defs>
        <linearGradient :id="id+'sky'" x2="0" y2="1">
          <stop stop-color="#62b5dc"/><stop offset=".5" stop-color="#d9f2f2"/>
          <stop offset=".609" stop-color="#ffeecc"/><stop offset="1" stop-color="#a0dfdf"/>
        </linearGradient>
        <linearGradient :id="id+'water'" x2=".09" y2="1">
          <stop stop-color="#95d9db"/><stop offset=".25" stop-color="#6dc4d1"/>
          <stop offset="1" stop-color="#287789"/>
        </linearGradient>
        <radialGradient :id="id+'halo'">
          <stop stop-color="#ffffee"/><stop offset=".28" stop-color="#fff5cbbd"/>
          <stop offset="1" stop-color="#fffed600"/>
        </radialGradient>
        <linearGradient :id="id+'leaf'" x2=".4" y2="1">
          <stop stop-color="#aec061"/><stop offset=".42" stop-color="#588c55"/>
          <stop offset="1" stop-color="#16494a"/>
        </linearGradient>
        <linearGradient :id="id+'rail'" x2="0" y2="1">
          <stop stop-color="#ffe3a4"/><stop offset=".3" stop-color="#a86840"/>
          <stop offset="1" stop-color="#462933"/>
        </linearGradient>
        <g :id="id+'spray'" :fill="paint('leaf')">
          <path d="M-87 0Q-104-29-74-26Q-75-46-49-38Q-33-63-4-48Q15-71 40-42Q71-49 72-18Q107-16 89 11Q67 31 35 22Q5 56-17 31Q-59 51-65 21Q-100 25-87 0"/>
          <path d="M-50 34Q-61 30-74 47Q-58 48-50 34M42 23Q57 25 52 45Q38 40 42 23M88-14Q94-37 109-31Q102-14 88-14M-2 34Q-12 53 4 65Q9 53-2 34"/>
          <path fill="#cada78" opacity=".65" d="M-42-26Q-34-42-21-34Q-26-22-42-26M16-36Q8-29 21-18L29-22ZM53 0Q75-19 77-7Q68 5 53 0M-74 7Q-69-9-58-7Q-60 9-74 7"/>
        </g>
        <g :id="id+'branch'">
          <path d="M-20 346Q28 286 27 170L2 119Q78 180 230 69L312 0H273Q160 99 44 115L91 0H-20Z" fill="#324641"/>
          <path d="M11 310Q39 228 39 151L106 127 46 160Z" fill="#b78b53"/>
          <use v-for="(p,i) in ['40 95 1.3','148 57 1.1','250 4 1.6','371 3 .91','455 -12 .64','135 105 .63','20 168 .78','235 72 .58','326 51 .46']"
            :key="i" :href="'#'+id+'spray'"
            :transform="'translate('+p.split(' ').slice(0,2).join(' ')+') scale('+p.split(' ')[2]+')'"/>
        </g>
      </defs>
      <path :fill="paint('sky')" d="M0 0H1600V520H0Z"/>
      <circle cx="1090" cy="191" r="260" :fill="paint('halo')"/>
      <g fill="#fffdf1" opacity=".8">
        <path d="M153 178Q242 169 264 139Q332 146 341 119Q392 46 455 108Q461 132 490 133Q521 119 544 148L697 158Z"/>
        <path d="M846 124 932 111Q952 83 978 99Q996 80 1009 89L1037 103Z"/>
        <path d="M1131 179Q1198 163 1214 144Q1258 123 1281 149L1395 178Z"/>
        <path d="M377 205Q572 183 702 187L640 195Z"/>
      </g>
      <path fill="#a3cbd0" d="M0 194 117 82 280 205 346 184 477 244 590 173 644 203 692 184 791 250 915 215 956 241 1100 210 1186 251 1390 134 1600 208V330H0Z"/>
      <path fill="#81b7c4" d="m0 237 243-49 178 82 87-30 146 58 189-55 116 48 124-26 115 15 169-76 233 35v86H0Z"/>
      <g fill="#d6e5d7">
        <path v-for="n in 45" :key="n" :d="'M'+(420+n*19)+' 313v-'+(18+n*19%43)+'h'+(8+n%9)+'V313Z'"/>
        <path d="M926 305V233H932L937 192 943 233H950V305Z"/>
      </g>
      <path fill="#679e97" d="M0 232Q190 240 334 291T711 298Q857 303 992 296T1171 289Q1389 184 1600 229V321H0Z"/>
      <path :fill="paint('water')" d="M0 310H1600V520H0Z"/>
      <path fill="#fbf7d4" d="M280 311H1500L960 315Z"/>
      <g stroke="#e4fcf5" stroke-linecap="round">
        <path v-for="n in 86" :key="n" :opacity="0.3+n%5*.11" :stroke-width="n%3+1"
          :d="'M'+(n*297%1600)+' '+(319+n*39%186)+'h'+(n*25%96+6)"/>
      </g>
      <g transform="translate(1167 323)">
        <path d="M0 0 32-78V0ZM38 0V-60L61 0Z" fill="#fff9d7"/>
        <path d="M-8 4H72L53 12H0Z" fill="#83593c"/>
        <path d="M-8 16H72L9 21Z" fill="#f4fbdd"/>
      </g>
      <path d="M0 247Q183 292 315 300L470 327 0 346ZM1600 208 1458 262 1254 332 1600 358Z" fill="#326e68"/>
      <use :href="'#'+id+'branch'"/>
      <use :href="'#'+id+'branch'" transform="translate(1600 -10) scale(-.88 1.17)"/>
      <g :fill="paint('rail')">
        <path v-for="n in 13" :key="n" :d="'M'+(n*133-133)+' 382h16v145h-16Z'"/>
        <path d="M0 363H1600V389H0Z"/>
      </g>
      <path d="M0 366H1600" stroke="#ffe8b1" stroke-width="4"/>
    </svg>
    <div class="dv-rim"><div class="dv-cloth"></div></div>
  </div>
</template>

<style scoped>
.dv-lake {
  position: absolute;
  inset: 0;
  pointer-events: none;
  overflow: hidden;
  background: linear-gradient(#97d7ef 20%, #508882 30%, #375951 65%);
}
.dv-vista {
  display: block;
  width: 100%;
  height: 45%;
}
.dv-rim {
  position: absolute;
  inset: 32% -17% -46%;
  border-radius: 50%;
  background:
    repeating-radial-gradient(ellipse at 51% 48%, #55260930 2px, #daa05e2b 4px, transparent 7px 9px),
    linear-gradient(101deg, #4d2518 4%, #ae5b2f 23%, #db9959 50%, #b66536 75%, #582b1f 95%);
  border-top: 2px solid #ffdf93;
  box-shadow: 0 -3px 0 #78422a, inset 0 5px 6px #fff7b6a8, 0 -8px 28px #2a352c66;
}
.dv-cloth {
  position: absolute;
  inset: 3% 1.6%;
  border-radius: 50%;
  background:
    repeating-linear-gradient(43deg, #afffff09 0 1px, transparent 1px 3px),
    repeating-linear-gradient(-50deg, #0019230a 0 1px, transparent 1px 3px),
    radial-gradient(ellipse at 51% 15%, #349a90, #116e70 36%, #064553 61%, #072c35 81%);
  box-shadow: 0 -3px 0 #4d2b23, 0 -5px 0 #f2c377, inset 1px 7px 18px #0029369e;
}
.dv-cloth::before {
  content: "";
  position: absolute;
  inset: 4% 2.4%;
  border-radius: 50%;
  border: 1px solid #edda9763;
  outline: 1px dashed #f5d38150;
  outline-offset: 5px;
}
@media (max-aspect-ratio: 1/1) {
  .dv-vista { height: 40%; }
  .dv-rim { inset: 30% -45% -43%; }
}
</style>

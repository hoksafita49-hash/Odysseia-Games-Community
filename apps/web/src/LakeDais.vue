<template>
  <div class="dv-lake" aria-hidden="true">
    <div class="water"></div>
    <div class="dais"></div>
    <svg aria-hidden="true" viewBox="0 0 1500 260" preserveAspectRatio="none">
      <g fill="none" stroke="currentColor" stroke-width="2.5" opacity=".48">
        <path d="M409 52c-99 11-64 36-30 29s53-42-11-29c-85 18 9 48 79 17s-20-43-49-4 15 85-110 93c125-18 57-72 115-94m-43 41c-25 8-62 6-83-1-35-10-50 18-29 18s36-15 78 10"/>
        <path d="M1091 52c99 11 64 36 30 29s-53-42 11-29c85 18-9 48-79 17s20-43 49-4-15 85 110 93c-125-18-57-72-115-94m43 41c25 8 62 6 83-1 35-10 50 18 29 18s-36-15-78 10"/>
      </g>
    </svg>
  </div>
</template>
<style scoped>
.dv-root .dv-lake{position:absolute;inset:0;overflow:hidden;pointer-events:none;background:#045e68;z-index:0}
.water{position:absolute;inset:0 0 47%;background:#63dbe9 url("./landscape/lake.webp") center 60%/cover no-repeat}
.dais{position:absolute;top:25%;bottom:-12%;width:115%;left:-7.5%;border-radius:50% 50% 0 0 / 32% 32% 0 0;
 background: url("./landscape/felt.svg") 0 0 / 175px 175px,
  radial-gradient(ellipse at 49% 13%,#139a95 2%,#087d7b 34%,#026167 65%,#01464c 83%);
 background-blend-mode:soft-light,normal;
 border:clamp(2px,.23vw,5px) solid #eab85b;
 box-shadow:0 -1px 1px #fff899,0 -4px #8d582d,0 -7px 1px #cb8a49,0 -9px #603c24,0 -10px 1px #ffeb9c, inset 0 3px 5px #583417,inset 0 14px 35px #10362985}
.dais::after{content:"";position:absolute;inset:1.45% .6%;border-radius:inherit;border-top:1px solid #ffdc73b0}
.dv-lake svg{position:absolute;top:26%;width:100%;height:26%;left:0;color:#fee288}
@media(orientation:portrait){.water{background-position:73% 51%}.dais{top:24%;border-top-left-radius:50% 15%;border-top-right-radius:50% 15%}}
</style>

<script setup lang="ts">
import type { FenghuoResult } from "@odysseia/fenghuo-sanguo/protocol";
import { computed } from "vue";
import { art, focus } from "./art.js";
import { title } from "./guide.js";
import "./guide.css";
import "./outcome.css";

const props = defineProps<{
  result: FenghuoResult;
  viewerSeat?: number | null;
  names?: readonly string[];
}>();
const outcome = { lord: "主公与忠臣获胜", rebel: "反贼获胜", spy: "内奸独胜" };
const mine = computed(() => props.result.players.find((p) => p.seat === props.viewerSeat));
</script>
<template>
 <section class="fh-skin fh-outcome" aria-label="烽火三国结算">
  <header>
   <p>烽火三国 · {{result.seats}} 人身份局</p>
   <h2>{{ result.winner ? outcome[result.winner] : "对局中止" }}</h2>
   <p v-if="mine && mine.won!==null">你是{{title(mine.role)}} · {{mine.won?"本局胜利":"本局落败"}}</p>
   <p>{{result.reason}}</p>
  </header>
  <div class="fh-final-seats" :class="{'fh-final-eight': result.seats===8}">
   <article v-for="p in result.players" :key="p.seat" :class="{'fh-winner':p.won}">
    <img :src="art(p.hero??'B01')" :style="{objectPosition:focus(p.hero??'B01')}" alt=""/>
    <div>
     <h3>{{title(p.hero)}}</h3>
     <p>{{p.seat+1}} 号位{{mine?.seat===p.seat?" · 我":""}}</p>
     <p v-if="names?.[p.seat]">{{names[p.seat]}}</p>
     <p>{{title(p.role)}} · {{p.won===null?"无结果":p.won?"胜":"负"}}</p>
     <p v-if="p.left || p.dead">{{p.left?"已离桌":"已阵亡"}}</p>
    </div>
   </article>
  </div>
  <footer>免费局，不计金币和正式战绩。</footer>
  <slot/>
 </section>
</template>

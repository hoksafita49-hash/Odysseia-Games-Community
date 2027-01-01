<script setup lang="ts">
import type { FenghuoPlayer, FenghuoRole } from "@odysseia/fenghuo-sanguo/protocol";
import { computed } from "vue";
import { art, focus } from "./art.js";
import {
  faces,
  goals,
  guide,
  heroes,
  identity,
  introductions,
  type PlayingCard,
  pip,
  red,
  slotEffect,
  states,
  statuses,
  title,
} from "./guide.js";

const props = defineProps<{
  artId: string;
  player?: FenghuoPlayer | null;
  card?: PlayingCard | null;
  role?: FenghuoRole | null;
  emphasis?: string;
  name?: string;
  large?: boolean;
}>();
const hero = computed(() => heroes.get(props.artId));
const face = computed(() => faces.get(props.artId));
const role = computed(() => props.role ?? props.player?.role ?? null);
const mission = computed(() => Object.entries(goals).find(([key]) => key === props.artId)?.[1]);
const skills = computed(() =>
  hero.value?.skills.toSorted(
    (a, b) => Number(b.name === props.emphasis) - Number(a.name === props.emphasis),
  ),
);
const activeStates = computed(() => (props.player ? statuses(props.player) : []));
const byZone = computed(
  () =>
    [
      ["装备", props.player?.equipment],
      ["判定", props.player?.judgments],
    ] as const,
);
</script>
<template>
 <article class="fh-details" :class="{'fh-large':large}">
  <img class="fh-detail-art" v-if="large || !hero" :src="art(artId)" :alt="title(artId)" :style="{objectPosition:focus(artId)}"/>
  <div class="fh-copy">
   <h2>{{title(artId)}} <small v-if="hero">{{hero.faction}}</small><small v-if="face">{{face.category}}</small>
    <span v-if="card" :class="{ 'fh-hot':red(card) }">{{ pip(card) }}</span>
   </h2>
   <template v-if="hero">
    <p v-if="name" class="fh-player-name">{{name}}</p>
    <template v-if="player">
     <div class="fh-figures">
      <b>{{identity(role)}}</b><span>体力　{{player.hp}} / {{player.maxHp}}</span>
      <span>手牌　{{player.count}}</span><span>距离　{{player.distance ?? "—"}}</span>
      <span>{{player.seat+1}} 号位</span><span>攻击范围　{{player.range}}</span>
     </div>
     <p v-if="role && large">{{goals[role]}}</p>
     <div v-if="activeStates.length" class="fh-states">
      <h3>当前状态</h3>
      <p v-for="state in activeStates" :key="state"><b>{{state}}</b> {{states[state]}}</p>
     </div>
    </template>
    <p v-else>基础体力 {{hero.baseHp}}</p>
    <p v-if="large || !player">{{introductions[hero.artId]}}</p>
    <div v-for="skill in skills" :key="skill.name">
     <h3 :class="{'fh-focused':emphasis===skill.name}">{{skill.name}}
      <small v-if="skill.lordOnly">主公技{{player ? (role==='R01'&&!player.dead&&!player.marks.includes('技能失效')?' · 生效':' · 未生效'):''}}</small>
      <small v-if="skill.limited">限定技</small>
     </h3>
     <p>{{skill.summary}}</p>
    </div>
    <div v-if="player" class="fh-zones">
     <p v-for="[zone, cards] in byZone" :key="zone"><b>{{zone}}</b>
      <span v-if="!cards?.length">无</span>
      <span v-for="item in cards" :key="item.id">{{title(item.artId)}} {{pip(item)}}</span>
     </p>
    </div>
    <p v-if="player && !large">{{introductions[hero.artId]}}</p>
   </template>
   <template v-else-if="face">
    <p v-if="face.category!=='基本牌'">{{slotEffect(face)}}</p>
    <p>{{face.summary}}</p>
    <h3>使用时机与目标</h3><p>{{guide(face).timing}}</p>
    <h3>应对方式</h3><p>{{guide(face).response}}</p>
    <p>整副牌共 {{face.quantity}} 张</p>
   </template>
   <template v-else-if="mission"><h3>获胜目标</h3><p>{{mission}}</p></template>
  </div>
 </article>
</template>

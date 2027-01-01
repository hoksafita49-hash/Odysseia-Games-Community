<script setup lang="ts">
import type { FenghuoPlayer } from "@odysseia/fenghuo-sanguo/protocol";
import { computed } from "vue";
import { art, focus } from "./art.js";
import Emblem from "./FenghuoEmblem.vue";
import { factions, heroes, identity, statuses, title } from "./guide.js";
import InspectButton from "./InspectButton.vue";

const props = defineProps<{
  player: FenghuoPlayer;
  gestureKey: string;
  active: boolean;
  home?: boolean;
  mine?: boolean;
  available?: string[];
  order: number;
  targetable: boolean;
  aiming: boolean;
  marked?: boolean;
  skill?: string;
}>();
defineEmits<{
  tap: [];
  inspect: [skill?: string];
  preview: [skill?: string];
  leave: [];
  choose: [skill: string];
}>();
const hero = computed(() => heroes.get(props.player.hero ?? ""));
const lord = computed(() => props.player.role === "R01");
const badges = computed(() => statuses(props.player));
const label = computed(() => {
  const p = props.player;
  const intent = props.order ? "撤选目标" : props.aiming && props.targetable ? "选择目标" : "查看";
  return `${intent}${p.seat + 1}号位${title(p.hero)}，${identity(p.role)}，体力${p.hp}/${p.maxHp}，手牌${p.count}张`;
});
</script>
<template>
 <article class="fh-seat" :class="{
   'fh-home':home, 'fh-lord':lord, 'fh-active':active, 'fh-aim':targetable, 'fh-picked':order,
   'fh-marked':marked, 'fh-dead':player.dead, 'fh-dying':player.dying,
   'fh-many':(hero?.skills.length??0)>2, 'fh-pair':(hero?.skills.length??0)>1, 'fh-long':(hero?.name.length??0)>3
 }">
  <InspectButton class="fh-portrait" :aria-label="label" :gesture-key="gestureKey" :aria-pressed="aiming?order>0:undefined" @tap="$emit('tap')" @inspect="$emit('inspect')" @preview="$emit('preview')" @leave="$emit('leave')">
   <img v-if="hero" :src="art(hero.artId)" draggable="false" :style="{objectPosition:focus(hero.artId)}" alt=""/>
   <img v-else :src="art('B01')" draggable="false" alt="待选将"/>
   <span v-if="hero" class="fh-faction" :style="{'--fh-faction':factions[hero.faction]}">{{hero.faction}}</span>
   <span class="fh-life" :class="{'fh-high-hp':player.maxHp>5}">
    <i v-for="n in Math.min(9,player.maxHp)" :key="n" :class="{'fh-lost':n>player.hp}"/>
    <b v-if="player.maxHp>5||player.hp<=0">{{player.hp}}/{{player.maxHp}}</b>
   </span>
   <span class="fh-nameplate">
    <b>{{title(player.hero)}}</b>
    <span class="fh-count"><Emblem icon="cards"/>{{player.count}}</span>
   </span>
   <span v-if="order" class="fh-order">{{order}}</span>
   <span v-else-if="targetable" class="fh-target-icon" aria-hidden="true">＋</span>
   <span v-if="active" class="fh-acting">行动</span>
  </InspectButton>
  <button type="button" class="fh-identity" :aria-label="`查看${title(player.hero)}身份与详情`" @click="$emit('inspect')">
   <Emblem v-if="lord" icon="crown"/>{{mine?'我 · ':''}}{{player.role ? identity(player.role) : '?'}}
  </button>
  <button v-if="badges.length" type="button" class="fh-status" :aria-label="`${title(player.hero)}的状态 · ${badges.join('、')}`" @click="$emit('inspect',badges[0])">
   {{badges[0]}}<span v-if="badges.length>1">+{{badges.length-1}}</span>
  </button>
  <div v-if="hero" class="fh-abilities">
   <InspectButton class="fh-skill" v-for="s in hero.skills" :key="s.name" :gesture-key="gestureKey"
     :class="{'fh-usable':available?.includes(s.name)}"
     :aria-label="`${available?.includes(s.name)?'选择':'查看'}${hero.name}的${s.name}`" :aria-pressed="skill===s.name"
     @tap="available?.includes(s.name)?$emit('choose',s.name):$emit('inspect',s.name)"
     @inspect="$emit('inspect',s.name)" @preview="$emit('preview',s.name)" @leave="$emit('leave')">{{s.name}}</InspectButton>
  </div>
 </article>
</template>

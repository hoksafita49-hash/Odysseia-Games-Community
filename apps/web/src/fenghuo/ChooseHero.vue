<script setup lang="ts">
import type { FenghuoOption, FenghuoView } from "@odysseia/fenghuo-sanguo/protocol";
import { computed } from "vue";
import { art, focus } from "./art.js";
import { goals, heroes, identity, title } from "./guide.js";
import InspectButton from "./InspectButton.vue";

const props = defineProps<{
  view: FenghuoView;
  option: FenghuoOption | undefined;
  gestureKey: string;
  seconds: number | null;
  blocked: boolean;
  pending: boolean;
  ready: boolean;
}>();
const emit = defineEmits<{
  select: [option: FenghuoOption];
  inspect: [id: string];
  preview: [id: string];
  leave: [];
  send: [];
}>();
const me = computed(() => props.view.self);
const lord = computed(() => props.view.players.find((p) => p.seat === props.view.lord));
const cards = computed(
  () =>
    me.value?.actions
      .filter((o) => o.type === "choose" && o.hero)
      .map((o) => ({ option: o, id: o.hero ?? "", hero: heroes.get(o.hero ?? "") })) ?? [],
);
const active = computed(() => props.option?.hero ?? me.value?.selected);
const hint = computed(() => {
  if (props.pending) return "已提交，等待确认";
  if (me.value?.selected) return `已锁定${title(me.value.selected)}，等待其他人`;
  if (props.seconds === 0) return "时间已到，等待同步";
  if (props.blocked && cards.value.length) return "正在同步";
  if (cards.value.length)
    return active.value ? `已选${title(active.value)}，请确认` : "选择一位武将";
  return props.view.prompt;
});
</script>
<template>
 <section class="fh-choose" aria-label="选择武将">
  <div v-if="me" class="fh-mission">
   <img :src="art(me.role)" alt=""/>
   <div><h2>我 · {{identity(me.role)}}</h2><p>{{goals[me.role]}}</p></div>
  </div>
  <div v-else class="fh-mission">观战 · 等待选将</div>
  <div v-if="cards.length" class="fh-draft" :class="{'fh-draft-eight':cards.length>5}">
   <article v-for="item in cards" :key="item.id">
    <InspectButton class="fh-candidate" :aria-label="`选择${title(item.id)}`" :gesture-key="gestureKey" :aria-pressed="active===item.id"
     @tap="emit('select', item.option)" @inspect="emit('inspect',item.id)" @preview="emit('preview',item.id)" @leave="emit('leave')">
     <img :src="art(item.id)" :style="{objectPosition:focus(item.id)}" alt=""/>
     <b class="fh-candidate-name">{{title(item.id)}}</b>
     <span class="fh-candidate-faction" v-if="item.hero">{{item.hero.faction}} · 体力 {{item.hero.baseHp+(me?.role==='R01'?1:0)}}</span>
    </InspectButton>
    <button class="fh-candidate-details" type="button" :aria-label="`查看${title(item.id)}技能`" @click="emit('inspect',item.id)">查技能</button>
   </article>
  </div>
  <div v-else class="fh-wait">
   <img v-if="me?.selected || lord?.hero" :src="art(me?.selected??lord?.hero??'B01')" alt=""/>
   <h2>{{view.stage==='lord'?'等待主公选将':'等待选将结束'}}</h2>
  </div>
  <footer>
   <time class="fh-choice-time" v-if="seconds!==null">{{seconds}} 秒</time>
   <p role="status">{{hint}}</p>
   <button v-if="cards.length" type="button" class="fh-lock fh-primary" :disabled="!ready" @click="emit('send')">锁定武将</button>
  </footer>
 </section>
</template>

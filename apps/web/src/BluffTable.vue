<script setup lang="ts">
import { GameButton } from "@odysseia/ui";
import { computed, onUnmounted, ref, watch } from "vue";
import { type Intent, nameAt, type Table, turnOf, verdict } from "./play.js";
import "./table.css";

const props = defineProps<{ table: Table; sending: string; locked: boolean; pending: boolean }>();
const emit = defineEmits<{ action: [a: Intent]; tone: [] }>();
const game = computed(() => props.table.game);
const turn = computed(() => turnOf(props.table));
const clockKey = computed(() => {
  const { roomId, gameId, self, game } = props.table;
  return JSON.stringify([roomId, gameId, self, game.actor]);
});
const selected = ref<string[]>([]);
const now = ref(performance.now());
const start = ref(now.value);
const tick = window.setInterval(() => {
  now.value = performance.now();
}, 160);
onUnmounted(() => clearInterval(tick));
watch(
  () => [clockKey.value, props.table.deadline, props.table.serverTime] as const,
  ([id, deadline, time], [oldId, oldDeadline, oldTime]) => {
    const at = performance.now();
    // 旁席离开可能推进游戏版。本人、行动席和截止未变时不能延长计时。
    const continuing = id === oldId && deadline !== null && deadline === oldDeadline;
    start.value = continuing ? Math.min(at, start.value + (time - oldTime)) : at;
    now.value = at;
  },
);
watch([turn, () => props.table.deadline], () => {
  selected.value = [];
});
const seconds = computed(() =>
  props.table.deadline === null
    ? null
    : Math.max(
        0,
        Math.ceil(
          (props.table.deadline - props.table.serverTime - (now.value - start.value)) / 1000,
        ),
      ),
);
const mine = computed(() => game.value.players.find((p) => p.seat === props.table.self));
const acting = computed(() => mine.value?.active && game.value.actor === props.table.self);
const play = computed(() => acting.value && game.value.legal.includes("play"));
const challenge = computed(() => acting.value && game.value.legal.includes("challenge"));
const locked = computed(() => props.locked || !seconds.value);
watch([play, seconds, () => game.value.hand], ([canPlay, remaining, hand]) => {
  if (!selected.value.length) return;
  if (!canPlay || !remaining || selected.value.some((id) => !hand.some((card) => card.id === id))) {
    selected.value = [];
  }
});
const status = computed(() => {
  if (props.sending) return `${props.sending}请求已发送，等待确认…`;
  if (!mine.value?.active) return "你已出局 · 仅看公开进度";
  if (props.pending) return "等待确认…";
  if (!seconds.value) return "等待同步…";
  if (!acting.value) return "等待其他玩家行动";
  if (challenge.value && !play.value) return "仅你有牌，必须质疑";
  if (selected.value.length)
    return `已选 ${selected.value.length} 张 · 声明为 ${game.value.target}`;
  return challenge.value ? "跟牌或质疑上一手" : "首手 · 请选择 1～3 张牌";
});
function select(id: string) {
  now.value = performance.now();
  if (locked.value || !play.value) return;
  if (selected.value.includes(id)) selected.value = selected.value.filter((c) => c !== id);
  else if (selected.value.length < 3) selected.value.push(id);
  else return;
  emit("tone");
}
function act(type: "challenge" | "play") {
  if (locked.value) return;
  now.value = performance.now();
  if (locked.value) return;
  emit("action", {
    kind: "act",
    turn: turn.value,
    action: type === "challenge" ? { type } : { type, cardIds: [...selected.value] },
  });
}
</script>
<template>
<main class="felt">
 <div class="rail"><h1 tabindex="-1">骗子酒馆</h1><span>第 {{game.round}} 轮</span><span>免费私房</span>
 <time :class="{urgent:seconds!==null&&seconds<=5}">{{seconds===null?'暂停':`${seconds} 秒`}}</time></div>
 <div class="arena">
  <div v-for="p in game.players" :key="p.seat" class="place" :class="['place-'+((p.seat-table.self+4)%4),{active:p.seat===game.actor,eliminated:!p.active}]">
   <bdi>{{p.seat===table.self?'我':nameAt(table,p.seat)}}</bdi>
   <span v-if="p.active">{{p.count}} 张 · <em>风险 {{p.risk}}%</em></span><span v-else>已出局</span>
   <small v-if="p.seat===game.actor">行动中</small>
   <small v-if="table.members.find(m=>m.seat===p.seat)?.online===false">离线</small>
  </div>
  <section class="claim">
    <div class="target"><span>本轮目标</span><strong>{{game.target}}</strong></div>
    <div v-if="game.last" class="last">
      <div class="backs" aria-hidden="true"><i v-for="n in game.last.count" :key="n"></i></div>
      <bdi>{{nameAt(table,game.last.seat)}}</bdi>声明 {{game.last.count}} 张 {{game.target}}
    </div>
    <div v-else class="last">等待首手</div>
  </section>
 </div>
 <div class="decision">
 <p v-if="game.reveal" class="verdict" role="status">{{verdict(table)}}</p>
 <section v-if="mine?.active" class="cards" aria-label="我的手牌">
 <button v-for="(c,i) in game.hand" :key="c.id" type="button" class="face" :class="'rank-'+c.rank" :aria-pressed="selected.includes(c.id)" :aria-label="'第'+(i+1)+'张，'+(c.rank==='wild'?'万能牌':c.rank)" :disabled="!play||locked||(!selected.includes(c.id)&&selected.length===3)" @click="select(c.id)">
   <strong>{{c.rank==='wild'?'★':c.rank}}</strong><span aria-hidden="true"></span>
 </button>
 </section>
 <p role="status">{{status}}</p>
 <div v-if="acting" class="moves">
 <GameButton v-if="challenge" :key="turn" variant="quiet" :disabled="locked" @click="act('challenge')">质疑</GameButton>
 <GameButton v-if="play" :disabled="locked||!selected.length" @click="act('play')">出牌</GameButton>
 </div>
 </div>
</main>
</template>

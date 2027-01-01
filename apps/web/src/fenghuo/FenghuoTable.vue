<script setup lang="ts">
import type {
  FenghuoAction,
  FenghuoOption,
  FenghuoPlayer,
} from "@odysseia/fenghuo-sanguo/protocol";
import { computed, defineAsyncComponent, ref, watch } from "vue";
import { art, focus } from "./art.js";
import BattleSeat from "./BattleSeat.vue";
import ChooseHero from "./ChooseHero.vue";
import { othersAt, seatName, type TableProps, useChoices } from "./choices.js";
import { useEffects } from "./effects.js";
import FenghuoDetails from "./FenghuoDetails.vue";
import Emblem from "./FenghuoEmblem.vue";
import FenghuoResult from "./FenghuoResult.vue";
import FenghuoSheet from "./FenghuoSheet.vue";
import FieldMark from "./FieldMark.vue";
import { useOrderDrag } from "./gestures.js";
import { faceName, faces, type PlayingCard, pip, red, slots, title } from "./guide.js";
import HandRow from "./HandRow.vue";
import InspectButton from "./InspectButton.vue";
import PaperCard from "./PaperCard.vue";
import { useStudy } from "./study.js";
import "./guide.css";
import "./table.css";
import "./seats.css";
import "./cards.css";
import "./compact.css";
import "./effects.css";

const FenghuoCatalog = defineAsyncComponent(() => import("./FenghuoCatalog.vue"));
const props = defineProps<TableProps>();
const emit = defineEmits<{ act: [action: FenghuoAction, reject: () => void] }>();
const {
  matched,
  mine,
  anchor,
  player,
  audience,
  spectator,
  actions,
  waitingCounter,
  prompt,
  modes,
  quick,
  stop,
  cards,
  targets,
  split,
  option,
  gestureKey,
  pending,
  blocked,
  selecting,
  ready,
  dirty,
  selectedCard,
  extra,
  instruction,
  specific,
  cancel,
  move,
  choose,
  pick,
  target,
  skill,
  available,
  canTarget,
  send,
} = useChoices(props, (action, reject) => emit("act", action, reject));
const {
  panel,
  tab,
  hovered,
  details,
  open,
  seatTopic,
  cardTopic,
  showOptions,
  filterOptions,
  close,
} = useStudy(props, audience);
const ordering = computed(() => option.value?.type === "order");
const {
  over,
  start,
  locate,
  drop,
  cancel: cancelDrag,
} = useOrderDrag(
  () => (ordering.value && !blocked.value && !panel.value ? gestureKey.value : undefined),
  move,
);
const { effect, reduced, toggle } = useEffects(props, audience);
const seats = computed(() => othersAt(props.view, anchor.value));
const lord = computed(() => props.view.players.find((p) => p.seat === props.view.lord));
const drafting = computed(() => props.view.stage === "lord" || props.view.stage === "choose");
const secondsLeft = computed(() =>
  props.seconds === null ? null : Math.max(0, Math.ceil(props.seconds)),
);
const namesBySeat = computed(() => (props.names ? [...props.names] : []));
const phaseNames = {
  lord: "主公选将",
  choose: "选将",
  play: "出牌阶段",
  discard: "弃牌阶段",
  respond: "响应",
  counter: "无懈可击",
  rescue: "濒死救援",
  skill: "技能选择",
  end: "已结束",
};
const phase = computed(() => phaseNames[props.view.stage]);
// 五谷的反制窗同时包含未领明牌和本轮公开的锦囊。取牌窗只剩明牌，原操作仍由本人菜单决定。
const harvest = computed(() => {
  const { stage, face, table } = props.view;
  return face === "C17" || (stage === "counter" && face === "C18" && table.length > 1);
});
const trickCards = computed(() => (harvest.value ? props.view.table : props.view.table.slice(-3)));
const activeTrick = computed(
  () =>
    harvest.value &&
    props.view.stage === "counter" &&
    props.view.table.at(-1)?.artId === props.view.face,
);
const active = computed(() => {
  if (waitingCounter.value) return "等待结算";
  if (props.view.actor === null) return actions.value.length ? "轮到你了" : phase.value;
  return props.view.actor === mine.value?.seat
    ? "轮到你了"
    : `等待${seatName(props.view, props.view.actor)}`;
});
const heading = computed(() =>
  [
    props.view.source !== null ? seatName(props.view, props.view.source) : "",
    props.view.face ? `【${faceName(props.view.face)}】` : "",
    props.view.target !== null && props.view.target !== props.view.source
      ? ` → ${seatName(props.view, props.view.target)}`
      : "",
  ].join(""),
);
const candidateSkills = computed(() => [
  ...new Set(modes.value.flatMap((o) => (o.skill ? [o.skill] : []))),
]);
const oCards = computed(() =>
  slots.map((slot) => ({
    slot,
    card: player.value?.equipment.find((c) => faces.get(c.artId)?.subtype === slot),
  })),
);
const buttons = computed(() => quick.value.filter((o) => o.key !== option.value?.key));
const quickOffer = computed(() => (buttons.value.length === 1 ? buttons.value[0] : undefined));
const tip = computed(() => {
  const t = hovered.value;
  if (t && "card" in t) return mine.value?.hand.find((c) => c.id === t.card) ?? selectedCard.value;
  return selectedCard.value;
});
const hand = ref<HTMLElement>();
// 标准窗长只作为进度条刻度。剩余秒数与是否到期都只认房间下发的本人时钟。
const scale = {
  lord: 30,
  choose: 30,
  play: 40,
  respond: 10,
  counter: 5,
  rescue: 10,
  discard: 15,
  skill: 10,
  end: 0,
};
const meter = computed(() => {
  const duration = props.duration ?? scale[props.view.stage];
  return duration > 0 && secondsLeft.value !== null
    ? Math.min(100, (secondsLeft.value * 100) / duration)
    : null;
});
const label = computed(() => {
  switch (option.value?.type) {
    case "respond":
      return "确认响应";
    case "discard":
      return "确认弃牌";
    case "recast":
      return "确认重铸";
    case "skill":
      return "确认";
    case "order":
      return "确认排序";
    default:
      return props.view.stage === "play" ? "出牌" : "确认";
  }
});
const tipText = computed(() => {
  if (option.value?.type === "skill" && option.value.face) return option.value.label;
  if (tip.value) return faces.get(tip.value.artId)?.summary;
  return props.view.logs.at(-1) ?? prompt.value;
});
const visibleOptions = computed(() =>
  filterOptions(modes.value, cards.value.length ? buttons.value : modes.value),
);
function tapSeat(p: FenghuoPlayer) {
  if (selecting.value) target(p.seat);
  else seatTopic(p.seat, "pin");
}
function chooseSkill(name: string) {
  if (skill(name).length > 1) showOptions(name);
}
function tapCard(c: PlayingCard) {
  if (!available(c) || blocked.value) {
    cardTopic(c, "pin");
    if (!blocked.value) pick(c.id);
    return;
  }
  pick(c.id);
}
function optionTap(o: FenghuoOption) {
  choose(o);
  close();
}
function cancelFromKeyboard(event: KeyboardEvent) {
  if (panel.value || pending.value || event.defaultPrevented) return;
  cancelDrag();
  cancel();
}
function clearHover() {
  hovered.value = undefined;
}
function sheetName() {
  switch (panel.value) {
    case "logs":
      return "对局日志";
    case "actions":
      return "选择操作";
    case "hand":
      return "手牌";
    default:
      return "详情";
  }
}
watch(audience, () => {
  if (hand.value) hand.value.scrollLeft = 0;
});
watch(gestureKey, () => {
  if (panel.value === "actions" || panel.value === "hand") close();
});
</script>
<template>
 <section ref="stage" class="fh-skin fh-table" aria-label="烽火三国" :class="{'fh-eight':view.seats===8,'fh-still':reduced}" @keydown.esc="cancelFromKeyboard">
  <p v-if="!matched" role="status">等待牌桌同步</p>
  <FenghuoResult v-else-if="view.result" :result="view.result" :viewer-seat="viewerSeat??null" :names="namesBySeat"><slot name="result"/></FenghuoResult>
  <div v-else class="fh-layout">
   <header class="fh-header">
    <slot name="back"/>
    <strong>{{view.seats===8?'八人':'五人'}}身份局</strong>
    <span class="fh-round">{{drafting ? phase : `第 ${view.round} 轮`}}</span>
    <button class="fh-sovereign" type="button" @click="lord?.hero?seatTopic(lord.seat,'pin'):panel='catalog'">
     <Emblem icon="crown"/>主公 · {{title(lord?.hero??null)}}
    </button>
    <span class="fh-scene">
     <svg v-for="i in 2" :key="i" aria-hidden="true" viewBox="0 0 112 18" fill="none" stroke="currentColor" stroke-width="1.3">
      <path d="M0 9h33q18 0 17-5-3-7-8 0-1 4 8 5h17q7 0 7-3-1-5-5-3t1 6h42M32 9q8 0 13 5t17 0 21-5M51 9q9 9 23 4t18-4"/>
      <path d="M94 9l5-3 5 3-5 3Z" fill="currentColor"/>
     </svg>
     <b>{{title(view.scene)}}</b>
    </span>
    <button class="fh-header-log" type="button" @click="panel='logs'"><Emblem icon="log"/>日志</button>
    <button class="fh-motion" type="button" aria-label="减弱动效" :aria-pressed="reduced" @click="toggle">{{reduced?'简效':'动效'}}</button>
    <button class="fh-book" type="button" @click="panel='catalog'"><Emblem icon="album"/><span class="fh-book-note">规则与</span>图鉴</button>
   </header>
   <div class="fh-battle" :class="{'fh-drafting':drafting}">
    <img class="fh-scenery" :src="art(view.scene)" :style="{objectPosition:focus(view.scene)}" alt=""/>
    <FieldMark/>
    <ChooseHero v-if="drafting" :gesture-key="gestureKey" :view="view" :option="option" :seconds="secondsLeft" :blocked="blocked" :ready="ready" :pending="!!pending"
      @select="choose" @send="send()" @inspect="id=>open({artId:id},'inspect')" @preview="id=>open({artId:id},'hover')" @leave="clearHover"/>
    <template v-else>
     <BattleSeat v-for="(p,index) in seats" :key="p.seat" :class="`fh-chair-${index+1}`" :player="p" :gesture-key="gestureKey"
       :active="p.seat===view.actor" :targetable="canTarget(p.seat)" :aiming="selecting" :order="targets.indexOf(p.seat)+1"
       :marked="view.target===p.seat&&view.source!==p.seat"
       @tap="tapSeat(p)" @inspect="s=>seatTopic(p.seat,'inspect',s)" @preview="s=>seatTopic(p.seat,'hover',s)" @leave="clearHover"/>
     <div class="fh-piles">
      <span class="fh-pile"><Emblem icon="deck"/>牌堆<b>{{view.remaining}}</b></span>
      <span class="fh-pile"><Emblem icon="cards"/>弃牌<b>{{view.discardCount}}</b></span>
     </div>
     <section class="fh-center" :class="{ 'fh-harvest':harvest && !extra.length }" aria-label="中央出牌区">
      <template v-if="extra.length">
       <div class="fh-extra" :class="{'fh-ordering':ordering}">
        <InspectButton class="fh-extra-card" v-for="(entry,i) in extra" :key="entry.id" :gesture-key="gestureKey"
         :class="{'fh-drop':over===i}"
         @pointerdown="start($event,i)" @pointermove="locate" @pointerup="drop" @pointercancel="cancelDrag" @lostpointercapture="cancelDrag"
         :aria-label="`${i+1} · ${entry.card?title(entry.card.artId)+pip(entry.card):'未知牌'}`" :aria-pressed="cards.includes(entry.id)"
         @tap="pick(entry.id)" @inspect="entry.card&&cardTopic(entry.card,'inspect')" @preview="entry.card&&cardTopic(entry.card,'hover')" @leave="clearHover">
         <PaperCard :card="entry.card"/>
         <span v-if="cards.includes(entry.id)" class="fh-order">{{cards.indexOf(entry.id)+1}}</span>
        </InspectButton>
       </div>
       <label v-if="option?.type==='order'" class="fh-split">置顶
        <select v-model.number="split" :disabled="blocked" aria-label="置顶张数">
         <option v-for="i in extra.length+1" :key="i" :value="i-1">{{i-1}} 张</option>
        </select>
        <span class="fh-split-note">其余置底</span>
       </label>
      </template>
      <template v-else>
       <article class="fh-tip" :class="{'fh-tip-selected':tip}">
        <template v-if="tip">
         <button class="fh-tip-button" type="button" :aria-label="`查看${title(tip.artId)}详情`" @click="cardTopic(tip,'inspect')">
          <b>{{faceName(tip.artId)}}</b><span :class="{'fh-hot':red(tip)}">{{pip(tip)}}</span>{{faces.get(tip.artId)?.category}}
         </button>
        </template>
        <b v-else>{{heading||active}}</b>
        <p>{{tipText}}</p>
       </article>
       <div class="fh-trick" :style="harvest?{'--fh-shown':trickCards.length}:undefined" :aria-label="harvest ? '五谷丰登明牌' : undefined">
        <InspectButton class="fh-table-card" v-for="(c,i) in trickCards" :class="{ 'fh-active-trick':activeTrick && i === trickCards.length - 1 }" :key="c.id" :gesture-key="gestureKey"
         :aria-label="`查看公开牌${title(c.artId)}${pip(c)}`" @tap="cardTopic(c,'pin')" @inspect="cardTopic(c,'inspect')" @preview="cardTopic(c,'hover')" @leave="clearHover">
         <PaperCard :card="c"/>
        </InspectButton>
        <span v-if="view.face&&!view.table.length" class="fh-virtual"><PaperCard :card="null"/><b>{{faceName(view.face)}}</b></span>
       </div>
       <div class="fh-flow">
        <b v-if="heading&&tip">{{heading}}</b>
        <span v-if="view.actor!==mine?.seat||!mine">{{active}}</span>
        <span v-else-if="view.stage!=='play'">{{prompt}}</span>
       </div>
      </template>
     </section>
     <span v-if="effect" :key="gestureKey" class="fh-effect" :class="`fh-effect-${effect}`" aria-hidden="true"/>
     <section :key="gestureKey" class="fh-commands" aria-label="当前操作">
      <p role="status" :title="instruction">{{instruction}}</p>
      <div class="fh-command-line">
       <div class="fh-clock" :class="{'fh-urgent':!waitingCounter&&secondsLeft!==null&&secondsLeft<=5}">
        <time v-if="secondsLeft!==null" :aria-label="`剩余${secondsLeft}秒`">{{secondsLeft}}</time>
        <span>{{phase}}</span>
       </div>
       <template v-if="mine&&actions.length">
        <button v-if="modes.length" type="button" class="fh-command fh-primary" :disabled="!ready" @click="send()">{{label}}</button>
        <button class="fh-command" v-if="dirty" type="button" :disabled="!!pending" @click="cancel">{{ordering?'重排':'取消'}}</button>
        <button v-if="quickOffer" class="fh-command fh-alternative" type="button" :disabled="blocked" :title="quickOffer.label" @click="choose(quickOffer)">{{quickOffer.label}}</button>
        <button v-else-if="buttons.length || (!option && modes.length)" class="fh-command fh-alternative" type="button" :disabled="blocked" @click="showOptions()">操作</button>
        <button v-if="stop" class="fh-command fh-stop" type="button" :disabled="blocked" @click="send(true)">{{stop.label}}</button>
       </template>
       <strong v-else>{{active}}</strong>
      </div>
      <div v-if="meter!==null" class="fh-meter"><i :style="{width:`${meter}%`}"/><b>{{secondsLeft}} 秒</b></div>
     </section>
    </template>
   </div>
   <aside class="fh-sidebar">
    <nav aria-label="战场资料">
     <button type="button" :aria-pressed="tab==='logs'&&!hovered" @click="tab='logs'"><Emblem icon="log"/>日志</button>
     <button type="button" @click="panel='catalog'"><Emblem icon="album"/>图鉴</button>
     <button type="button" :aria-pressed="tab==='details'||!!hovered" @click="tab='details'"><Emblem icon="deck"/>详情</button>
    </nav>
    <div v-if="tab==='logs'&&!hovered" class="fh-logs">
     <p v-for="(line,i) in view.logs.toReversed()" :key="i">{{line}}</p>
     <p v-if="!view.logs.length">暂无公开记录</p>
    </div>
    <div v-else :key="details.artId + (details.emphasis??'')" class="fh-side-details">
     <FenghuoDetails v-bind="details"/>
     <button class="fh-side-open" type="button" @click="panel='inspect'">展开详情 ↗</button>
    </div>
   </aside>
   <section v-if="!drafting" class="fh-bottom" aria-label="本席">
    <div class="fh-armory">
     <h3>装备区</h3>
     <div v-for="pair in oCards" :key="pair.slot" class="fh-slot">
      <Emblem :icon="pair.slot"/><span class="fh-slot-label">{{pair.slot}}</span>
      <InspectButton class="fh-gear" v-if="pair.card" :gesture-key="gestureKey" :aria-pressed="cards.includes(pair.card.id)"
       :aria-label="`${pair.slot} · ${title(pair.card.artId)}${pip(pair.card)}`"
       @tap="pair.card && tapCard(pair.card)" @inspect="pair.card && cardTopic(pair.card,'inspect')"
       @preview="pair.card&&cardTopic(pair.card,'hover')" @leave="clearHover">{{title(pair.card.artId)}}</InspectButton>
      <i v-else class="fh-slot-empty"/>
     </div>
    </div>
    <section v-if="mine" ref="hand" class="fh-hand" aria-label="我的手牌">
     <HandRow v-if="mine.hand.length" :hand="mine.hand" :selected="cards" :gesture-key="gestureKey" :legal="available"
       @pick="tapCard" @inspect="c=>cardTopic(c,'inspect')" @hover="c=>cardTopic(c,'hover')" @leave="clearHover"/>
     <p v-else>暂无手牌</p>
    </section>
    <div v-else class="fh-watch">
     <strong>{{spectator?"观战":"已阵亡 · 留观中"}}</strong>
     <p>{{spectator?"仅显示公开信息":"可以离桌，本局结束后自动结算。"}}</p>
    </div>
    <button v-if="mine?.hand.length" type="button" class="fh-expand-hand" :class="{'fh-excess':mine.hand.length>8}" @click="panel='hand'">展开手牌 · {{mine.hand.length}}</button>
    <div class="fh-anchor">
     <BattleSeat v-if="player" :player="player" :gesture-key="gestureKey" home :mine="!spectator" :active="view.actor===anchor" :available="candidateSkills"
       :skill="option?.skill??''" :targetable="canTarget(anchor)" :aiming="selecting" :order="targets.indexOf(anchor)+1"
       :marked="view.target===anchor&&view.source!==anchor"
       @tap="tapSeat(player)" @choose="chooseSkill" @inspect="s=>seatTopic(anchor,'inspect',s)" @preview="s=>seatTopic(anchor,'hover',s)" @leave="clearHover"/>
    </div>
   </section>
   <div class="fh-rotate">
    <Emblem icon="turn"/>
    <h2>请横屏继续游戏</h2><p>{{phase}} · {{active}}</p><p>{{prompt}}</p>
    <time v-if="secondsLeft!==null">{{secondsLeft}} 秒</time>
    <p>{{waitingCounter?'倒计时结束后自动继续。':'倒计时继续，转回横屏即可操作。'}}</p>
    <button type="button" @click="panel='catalog'">规则与图鉴</button>
    <slot name="back"/>
   </div>
  </div>
  <FenghuoCatalog v-if="matched&&panel==='catalog'" :seconds="secondsLeft" :prompt="prompt" @close="close"/>
  <FenghuoSheet v-else-if="matched&&panel" :key="panel" class="fh-reference" :seconds="secondsLeft" :prompt="prompt" :label="sheetName()" @close="close">
   <FenghuoDetails v-if="panel==='inspect'" v-bind="details" large/>
   <div v-else-if="panel==='logs'" class="fh-logs">
    <p v-for="(line,i) in view.logs.toReversed()" :key="i">{{line}}</p>
    <p v-if="!view.logs.length">暂无公开记录</p>
   </div>
   <div v-else-if="panel==='actions'" class="fh-options">
    <button v-for="o in visibleOptions" :key="o.key" type="button" class="fh-action" :disabled="blocked" :aria-pressed="o.key===option?.key" @click="optionTap(o)">
     {{o.label}}<small v-if="specific(o)">{{specific(o)}}</small>
    </button>
   </div>
   <HandRow v-else-if="panel==='hand'&&mine" :hand="mine.hand" :gesture-key="gestureKey" :selected="cards" :legal="available" expanded
    @pick="c=>{close();tapCard(c)}" @inspect="c=>cardTopic(c,'inspect')"/>
  </FenghuoSheet>
 </section>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import LakeTerrace from "./LakeDais.vue";
import PokerCard from "./PokerCard.vue";
import PokerCounter from "./PokerCounter.vue";
import PokerCrown from "./PokerCrown.vue";
import PokerEffect from "./PokerEffect.vue";
import PokerScroll from "./PokerScroll.vue";
import TableSeat from "./TableSeat.vue";
import TableTools from "./TableTools.vue";
import { type DAction, type DView, d1Actions, rank, span } from "./table-views.js";
import { motionKey, readFlag } from "./table-visual.js";

const props = defineProps<{ view: DView }>();
const emit = defineEmits<{
  submit: [
    intent: { gameId: string; expectedVersion: number; action: DAction },
    onRejected: () => void,
  ];
  select: [];
}>();
const chosen = ref<number[]>([]);
const sent = ref<{ id: symbol; cards: number[] } | "sync">();
const rejected = ref(false);
// 只记局号和已接受的最高版号。回退期间不沿用任何旧席位的手牌或计数。
const latest = ref<{ gameId: string; version: number }>();
const current = computed(() => {
  const last = latest.value;
  return !!last && last.gameId === props.view.gameId && last.version === props.view.version;
});
const hand = computed(() =>
  current.value ? [...(props.view.self?.hand ?? [])].sort((a, b) => b - a) : [],
);
const labels = {
  call: d1Actions.call,
  rob: d1Actions.rob,
  double: d1Actions.double,
  play: "出牌",
  review: "等待复核",
  finished: "对局结束",
};
// 只显示本帧的公开席位提示。旧投影缺项时不从本地提交、倒计时或暗选补猜。
const seatMessages = computed(() =>
  props.view.seatActions?.map((code) =>
    code && Object.hasOwn(d1Actions, code) ? d1Actions[code] : null,
  ),
);
const offline = computed(() => {
  const v = props.view;
  const seat = v.self?.seat ?? v.viewerSeat;
  return seat !== undefined && v.seats?.[seat]?.offline === true;
});
const eligible = computed(() => {
  const v = props.view;
  return (
    current.value &&
    !offline.value &&
    v.seconds !== null &&
    v.seconds > 0 &&
    !!v.self &&
    (v.phase === "double"
      ? v.self.choice === null
      : v.self.seat === v.actor && v.phase !== "review" && v.phase !== "finished")
  );
});
const active = computed(() => eligible.value && !sent.value && !props.view.busy);
const playing = computed(() => active.value && props.view.phase === "play");
const status = computed(() => {
  if (!current.value) return "等待同步";
  const v = props.view;
  if (v.phase === "review" || v.phase === "finished") return labels[v.phase];
  if (!v.self) return "公开观战";
  if (offline.value) return "已离线，等待重连";
  if (v.phase === "double" && v.self.choice !== null) return "已锁定，等待统一揭晓";
  if (sent.value || v.busy) return "等待确认";
  if (rejected.value && active.value)
    return chosen.value.length ? "操作未获接受，已保留选牌" : "操作未获接受，请重新选择";
  if (!v.seconds) return "等待同步";
  return active.value
    ? v.phase === "double"
      ? "是否加倍？"
      : "轮到你" + labels[v.phase]
    : "等待其他玩家";
});
const anchor = computed(() => props.view.self?.seat ?? props.view.viewerSeat ?? 0);
function side(seat: number) {
  return ["near", "right", "left"][(seat - anchor.value + 3) % 3];
}
function seatLabel(seat: number, count: number) {
  const v = props.view;
  const role = v.landlord === null ? "待定" : v.landlord === seat ? "地主" : "农民";
  const edge = v.multipliers.find((m) => m.farmer === seat);
  return (
    role +
    " · " +
    count +
    " 张" +
    (edge ? " ×" + edge.capped + (edge.raw !== edge.capped ? "（已封顶）" : "") : "")
  );
}
const decree = computed(() => {
  const { phase } = props.view;
  if (phase === "call" || phase === "rob") return labels[phase];
  return phase === "double" ? "加倍" : null;
});
const bottom = computed(() => {
  const v = props.view;
  if (
    !current.value ||
    v.phase === "call" ||
    v.phase === "rob" ||
    v.landlord === null ||
    v.bottom?.length !== 3
  )
    return [null, null, null];
  return v.bottom;
});
const preview = ref<number>();
const effect = ref<DView["effect"] | "straight" | "pairs">();
// 保持桌牌顺序。按点数首次出现的次序分拍，相隔的两张同点牌也一起落桌。
const pairSteps = computed(() => {
  if (effect.value !== "pairs" || !props.view.table) return;
  const ranks = props.view.table.cards.map((c) => Math.floor(c / 4));
  const order = [...new Set(ranks)];
  return ranks.map((r) => order.indexOf(r));
});
const moving = ref(false);
const revealing = ref(false);
// 只看两帧的公开归属。叫抢阶段和重发仍盖着，不能从本人手牌变化推断亮底。
const covered = computed(() => props.view.landlord === null && props.view.bottom === null);
function canReveal() {
  const { landlord, bottom: cards, actor } = props.view;
  return (
    actor === null &&
    landlord !== null &&
    [0, 1, 2].includes(landlord) &&
    cards?.length === 3 &&
    new Set(cards).size === 3 &&
    cards.every((id) => Number.isInteger(id) && id >= 0 && id < 54)
  );
}
function finishReveal(event: AnimationEvent) {
  const row = event.currentTarget as HTMLElement;
  if (event.target === row.lastElementChild && !event.pseudoElement) revealing.value = false;
}
const tableKey = computed(() => props.view.table?.cards.join(",") ?? "");
// 过牌仍会保留桌牌。只确认刚追加到本副公开累计的整手，不看手牌、底牌或倍率。
function publicPlay(
  priorActor: DView["actor"] | undefined,
  priorPlayed: string | undefined,
  priorCounts: string | undefined,
) {
  const { table, actor, played, counts, landlord } = props.view;
  if (!table || table.seat !== priorActor || actor === null || actor === priorActor || !played)
    return;
  const { cards } = table;
  const offset = played.length - cards.length;
  if (
    offset < 0 ||
    played.slice(0, offset).join(",") !== priorPlayed ||
    !cards.every((card, i) => played[offset + i] === card) ||
    new Set(played).size !== played.length
  )
    return;
  if (cards.length === 2) return cards.includes(52) && cards.includes(53) ? "rocket" : undefined;
  if (cards.length >= 5 && cards.length <= 20) {
    // 顺子和连对只核公开实体与相邻两帧的减张，不要求出牌按大小排列。
    const { seat } = table;
    const before = counts.map((n, i) => (i === seat ? n + cards.length : n));
    if (
      ![0, 1, 2].includes(seat) ||
      actor !== (seat + 1) % 3 ||
      landlord === null ||
      ![0, 1, 2].includes(landlord) ||
      counts.length !== 3 ||
      !counts.every((n) => Number.isInteger(n) && n > 0) ||
      counts.reduce((total, n) => total + n, played.length) !== 54 ||
      before.some((n, i) => n > (i === landlord ? 20 : 17)) ||
      before.join(",") !== priorCounts ||
      !played.every((c) => Number.isInteger(c) && c >= 0 && c < 54) ||
      cards.some((c) => c >= 48)
    )
      return;
    const ranks = cards.map((c) => Math.floor(c / 4)).sort((a, b) => a - b);
    const low = ranks[0];
    if (low === undefined) return;
    if (ranks.every((r, i) => r === low + i)) return "straight";
    if (ranks.length % 2 === 0 && ranks.every((r, i) => r === low + Math.floor(i / 2)))
      return "pairs";
    return;
  }
  const first = cards[0];
  if (
    cards.length === 4 &&
    first !== undefined &&
    cards.every((c) => Number.isInteger(c) && c >= 0 && c < 52 && rank(c) === rank(first))
  )
    return "bomb";
  return undefined;
}
const hasDOM = () => typeof document !== "undefined" && typeof window !== "undefined";
let motion: MediaQueryList | undefined;
function onMotion(event: MediaQueryListEvent) {
  if (event.matches) stopMotion();
}
function stopMotion() {
  motion?.removeEventListener?.("change", onMotion);
  motion = undefined;
  effect.value = undefined;
  moving.value = false;
  revealing.value = false;
}
watch(
  [
    () => props.view.gameId,
    () => props.view.version,
    () => props.view.self?.seat,
    () => props.view.viewerSeat,
    () => props.view.preferenceKey,
    tableKey,
    () => props.view.phase,
    offline,
    covered,
    () => props.view.actor,
    () => props.view.played?.join(","),
    () => props.view.counts.join(","),
  ] as const,
  (
    [game, version, seat, viewer, scope, cards, phase, away],
    [
      oldGame,
      previous,
      was,
      priorViewer,
      priorScope,
      last,
      priorPhase,
      wasAway,
      wasCovered,
      priorActor,
      priorPlayed,
      priorCounts,
    ],
  ) => {
    stopMotion();
    if (!game || !Number.isSafeInteger(version) || version < 0) return;
    const known = latest.value;
    if (known?.gameId === game && version <= known.version) return;

    // 同版重收、忙闲切换和旧帧都不能撤销未知结果的提交锁。
    latest.value = { gameId: game, version };
    sent.value = undefined;
    if (!known || known.gameId !== game || game !== oldGame || previous !== known.version) return;
    if (version !== previous + 1 || away || wasAway) return;
    if (viewer !== priorViewer || scope !== priorScope) return;
    // 本人终局投影会撤去手牌。仅凭连续的公开席位与偏好范围确认受众未变。
    if (props.view.effect === "spring") {
      if (
        priorPhase !== "play" ||
        phase !== "finished" ||
        viewer === undefined ||
        ![0, 1, 2].includes(viewer) ||
        viewer !== was ||
        !scope?.trim() ||
        (props.view.self !== null && seat !== was)
      )
        return;
    } else if (seat !== was) return;
    if (
      !hasDOM() ||
      document.hidden ||
      typeof window.matchMedia !== "function" ||
      readFlag(motionKey)
    )
      return;
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (query.matches) return;
    revealing.value =
      wasCovered === true &&
      (priorPhase === "call" || priorPhase === "rob") &&
      phase === "double" &&
      canReveal();
    moving.value = !!cards && cards !== last;
    const hit =
      priorPhase === "play" && phase === "play" && moving.value
        ? publicPlay(priorActor, priorPlayed, priorCounts)
        : undefined;
    if (hit) {
      // 连对没有协议动效标记。遇到矛盾的提示，保留正常落牌。
      if (hit === "pairs" && props.view.effect !== undefined) return;
      effect.value = hit;
      motion = query;
      motion.addEventListener?.("change", onMotion);
    } else if (
      props.view.effect === "plane" ||
      props.view.effect === "spring" ||
      props.view.effect === "deal"
    ) {
      effect.value = props.view.effect;
    }
  },
  { immediate: true, flush: "sync" },
);
let drag: { id: number; start: number; before: number[] } | undefined;
function endDrag() {
  drag = undefined;
  preview.value = undefined;
}
function cancel(event?: PointerEvent) {
  // 其他手指也可能收到浏览器的隐式捕获事件，只有起滑的指针可以撤销本次滑选。
  if (event && event.pointerId !== drag?.id) return;
  if (drag) chosen.value = drag.before;
  endDrag();
}
function clearSelection() {
  // 重选后松手或切屏，都不能再从原手势恢复旧牌。
  endDrag();
  tap = undefined;
  chosen.value = [];
  rejected.value = false;
}
function interrupt() {
  cancel();
  tap = undefined;
  stopMotion();
}
if (hasDOM()) {
  onMounted(() => {
    window.addEventListener("blur", interrupt);
    window.addEventListener("resize", interrupt);
    document.addEventListener("visibilitychange", interrupt);
  });
  onUnmounted(() => {
    stopMotion();
    window.removeEventListener("blur", interrupt);
    window.removeEventListener("resize", interrupt);
    document.removeEventListener("visibilitychange", interrupt);
  });
}
function forgetRetry() {
  const pending = sent.value;
  if (pending && pending !== "sync") pending.cards = [];
}
watch(
  [
    () => props.view.gameId,
    () => props.view.version,
    () => props.view.self?.seat,
    () => props.view.viewerSeat,
    () => props.view.preferenceKey,
    offline,
    eligible,
    () => props.view.phase,
    // 按排序后的实体比较整手，单纯重排不清选，未选中的同点牌被替换也要清选。
    () => hand.value.join(","),
  ] as const,
  ([, , seat, viewer, scope, away, ok], [, , was, priorViewer, priorScope]) => {
    // 受众变化或本人失权后只等新版本，旧回调不能解锁。相同受众的旧帧仅暂停展示。
    const changed = seat !== was || viewer !== priorViewer || scope !== priorScope;
    if (sent.value && (changed || away || (current.value && !ok))) sent.value = "sync";
    clearSelection();
    forgetRetry();
  },
  { flush: "sync" },
);
// 明确拒绝在宿主撤下忙碌投影前回调。若先结束忙碌，结果仍未知，只丢弃选牌，不解锁。
watch(
  () => props.view.busy,
  (busy) => {
    if (!busy) forgetRetry();
  },
  { flush: "sync" },
);
watch(playing, (ok) => {
  if (!ok) cancel();
});
function begin(e: PointerEvent, i: number) {
  if (!playing.value || drag || !e.isPrimary || e.button !== 0) return;
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  rejected.value = false;
  preview.value = i;
  drag = { id: e.pointerId, start: i, before: chosen.value };
  chosen.value = span(hand.value, drag.before, i, i);
}
function sweep(e: PointerEvent) {
  if (!drag || drag.id !== e.pointerId || !playing.value) return;
  const button = document.elementFromPoint(e.clientX, e.clientY)?.closest(".d-hand button");
  if (!button || !(e.currentTarget as HTMLElement).parentElement?.contains(button)) return;
  const index = Array.from(button.parentElement?.children ?? []).indexOf(button);
  if (index >= 0) {
    preview.value = index;
    chosen.value = span(hand.value, drag.before, drag.start, index);
  }
}
function release(e: PointerEvent) {
  if (drag?.id !== e.pointerId) return;
  sweep(e);
  endDrag();
  emit("select");
}
function key(e: MouseEvent, i: number) {
  if (e.detail === 0 && playing.value && !drag) {
    rejected.value = false;
    chosen.value = span(hand.value, chosen.value, i, i);
    emit("select");
  }
}
// Chrome 在连续滑牌后可能只送达 touchend。只接管同一按钮上的单指轻触，
// 消费原生合成点击后统一走按钮 click，保留鼠标、键盘和辅助技术入口。
let tap: { button: HTMLButtonElement; id: number; x: number; y: number } | undefined;
function startTap(e: TouchEvent) {
  const t = e.touches[0];
  const button = e.target;
  tap =
    t && e.touches.length === 1 && button instanceof HTMLButtonElement && !button.disabled && !drag
      ? { button, id: t.identifier, x: t.clientX, y: t.clientY }
      : undefined;
}
function moveTap(e: TouchEvent) {
  const t = e.touches[0];
  if (
    tap &&
    (!t ||
      e.touches.length !== 1 ||
      t.identifier !== tap.id ||
      Math.hypot(t.clientX - tap.x, t.clientY - tap.y) > 10)
  )
    tap = undefined;
}
function endTap(e: TouchEvent) {
  const start = tap;
  tap = undefined;
  if (!e.cancelable) return;
  e.preventDefault();
  const t = e.changedTouches[0];
  if (
    !start ||
    !t ||
    e.touches.length ||
    t.identifier !== start.id ||
    drag ||
    !active.value ||
    Math.hypot(t.clientX - start.x, t.clientY - start.y) > 10 ||
    document.elementFromPoint(t.clientX, t.clientY) !== start.button
  )
    return;
  start.button.click();
}
function send(yes: boolean) {
  const v = props.view;
  if (!active.value || drag || v.phase === "review" || v.phase === "finished") return;
  if (
    v.phase === "play" &&
    (!yes ? !v.table : !chosen.value.length || chosen.value.some((c) => !hand.value.includes(c)))
  )
    return;
  const action: DAction =
    v.phase === "play"
      ? yes
        ? { type: "play", cards: [...chosen.value] }
        : { type: "pass" }
      : { type: v.phase, yes };
  // 回调只交给父层，不能随意图发送。仅对应请求被明确拒绝时释放，超时、失联和忙闲切换均不释放。
  const attempt = Symbol();
  sent.value = { id: attempt, cards: chosen.value };
  chosen.value = [];
  rejected.value = false;
  emit("submit", { gameId: v.gameId, expectedVersion: v.version, action }, () => {
    const pending = sent.value;
    if (!pending || pending === "sync" || pending.id !== attempt) return;
    chosen.value = pending.cards;
    sent.value = undefined;
    rejected.value = true;
  });
}
</script>

<template>
  <section class="surface d-table dv-root" aria-label="斗地主">
    <LakeTerrace />
    <div v-if="current" class="dv-frame" :class="{ 'dv-bidding': decree, 'dv-follow': view.table }">
      <TableTools game="D1" :preference-key="view.preferenceKey" :player="!!view.self"
        :game-id="view.gameId" :seat="view.self?.seat" :urgent="active && view.seconds !== null && view.seconds <= 5">
        <PokerCounter :view="view" />
      </TableTools>
      <section class="d-bottom" aria-label="底牌" :class="{ 'dv-reveal': revealing }"
        @animationend="finishReveal" @animationcancel="finishReveal">
        <PokerCard v-for="(card, i) in bottom" :key="i" :class="{ back: card === null }" :card="card" />
      </section>
      <div class="d-seats">
        <article v-for="(n, i) in view.counts" :key="i" :class="['dv-seat', side(i), { 'dv-lord': view.landlord === i }]">
          <PokerCrown v-if="view.landlord === i" />
          <TableSeat :seat="i" :player="view.seats?.[i]" :class="{ current: view.actor === i }"
            :active="view.actor === i || (view.phase === 'double' && view.self?.seat === i && view.self?.choice === null)"
            :seconds="view.seconds" :duration="view.duration" :label="seatLabel(i, n)" />
          <span v-if="seatMessages?.[i]" class="dv-mark">{{ seatMessages[i] }}</span>
        </article>
      </div>
      <section class="d-stage">
        <PokerScroll v-if="decree" :title="decree" />
        <svg v-if="!decree && !view.table" class="dv-rice" viewBox="0 0 320 58" preserveAspectRatio="none" aria-hidden="true">
          <g v-for="side in [0,1]" :key="side" :transform="side ? 'translate(320 0) scale(-1 1)' : undefined" fill="#ffe8a3">
            <path d="M1 40Q36 25 53 34T84 37Q61 49 44 36Q34 31 1 40Z"/>
            <path d="M86 38Q60 32 53 5" stroke="#f8da7a" stroke-width="1.7" fill="none"/>
            <path d="M54 13Q44 8 51 0Q56 7 54 13M59 19Q45 16 45 9Q55 10 59 19M62 17Q56 8 63 5Q68 11 62 17M65 26Q51 27 50 19Q58 18 65 26M69 24Q62 16 70 12Q75 18 69 24M72 31Q60 36 58 28Q65 26 72 31M78 31Q70 25 77 20Q84 25 78 31"/>
          </g>
        </svg>
        <h2 role="status">{{ status }}</h2>
        <time v-if="view.seconds !== null && view.actor === null &&
          !(view.phase === 'double' && view.self?.choice === null)">{{ view.seconds }} 秒</time>
      </section>
      <div v-if="view.table" :key="tableKey" :class="['dv-trick', side(view.table.seat), { moving }]"
        :style="{ '--dv-n': Math.max(1, view.table.cards.length - 1) }" role="img"
        :aria-label="(view.table.seat + 1) + ' 号出牌 · ' + view.table.cards.map(rank).join(' ')">
        <div v-if="effect === 'straight'" class="dv-effect straight" aria-hidden="true"
          @animationend.self="stopMotion" @animationcancel.self="stopMotion">
          <svg class="dv-koi" aria-hidden="true" viewBox="0 0 152 60" fill="none" stroke-linecap="round">
            <path d="M2 25Q27 14 55 32M14 42Q24 47 56 41M21 26Q37 24 50 33" stroke="#8af4eb" stroke-width="3"/>
            <path d="M60 32Q43 33 27 6Q43 10 54 24Q47 8 53 3Q56 21 60 32" fill="#ff9843" stroke="#ffef95"/>
            <path d="M72 24Q89 6 99 11L104 23M102 31Q91 46 76 47Q79 32 90 27" fill="#f46a33" stroke="#ffcb64"/>
            <path d="M53 27C76 42 80 9 112 14Q136 16 139 27Q130 45 96 38Q68 44 53 27Z" fill="#fff6cd" stroke="#ffcc56" stroke-width="2"/>
            <path d="M74 32Q92 19 97 20L101 28L94 34ZM107 15Q120 14 129 20Q125 28 113 27Z" fill="#e64c21"/>
            <path d="M82 32Q86 40 99 42M113 31Q95 47 96 54Q111 48 118 36M134 30Q144 34 150 28" stroke="#ffae36" stroke-width="2"/>
            <circle cx="130" cy="25" r="2.5" fill="#19343a"/>
            <path d="M48 44l2 5 6 1-6 2-2 5-2-5-5-2 5-1ZM119 2l2 4 4 2-4 1-2 5-1-5-5-1 5-2Z" fill="#fff7ad"/>
          </svg>
        </div>
        <div v-else-if="effect === 'pairs'" class="dv-effect pairs" aria-hidden="true"
          @animationend.self="stopMotion" @animationcancel.self="stopMotion">
          <span v-for="sideIndex in 2" :key="sideIndex" class="dv-stream">
            <svg aria-hidden="true" viewBox="0 0 144 44" preserveAspectRatio="none" fill="none" stroke-linecap="round">
              <path d="M2 27Q25 16 55 27T110 24Q129 8 137 22Q129 17 119 26Q96 42 56 31T2 27" fill="currentColor"/>
              <path d="M24 33Q47 30 67 37T118 32M48 17Q73 27 99 20T128 13" stroke="currentColor" stroke-width="2"/>
              <path d="M80 30Q104 33 116 21T140 21" stroke="#fff8cf" stroke-width="2.5"/>
              <circle cx="109" cy="10" r="3" fill="currentColor"/>
              <circle cx="120" cy="5" r="2" fill="#fff8cf"/>
            </svg>
          </span>
        </div>
        <PokerCard v-for="(card, i) in view.table.cards" :key="card" :card="card"
          :style="{ '--dv-i': effect === 'rocket' || effect === 'bomb' ? 0 : (pairSteps?.[i] ?? i), '--dv-fan': (i - (view.table.cards.length - 1) / 2) / Math.max(1, view.table.cards.length - 1) }" />
      </div>
      <PokerEffect v-if="effect && effect !== 'straight' && effect !== 'pairs'" :key="view.version" :kind="effect" @done="stopMotion" />
      <section v-if="view.self" class="d-controls" aria-label="本人手牌">
        <div class="d-hand" :style="{ '--dv-n': Math.max(1, hand.length - 1) }">
          <button v-for="(c, i) in hand" :key="c" type="button" :disabled="!playing"
            :aria-pressed="chosen.includes(c)" :aria-label="(i+1)+' · '+rank(c)"
            :class="{ red: c === 53 || (c < 52 && c % 2 === 1) }"
            @pointerdown="begin($event,i)" @pointermove="sweep" @pointerup="release"
            @pointercancel="cancel" @lostpointercapture="cancel" @click="key($event,i)">
            <PokerCard :card="c" />
          </button>
          <div v-if="preview !== undefined && hand[preview] !== undefined" class="dv-peek"
            :style="{ '--dv-i': preview }" aria-hidden="true">
            <PokerCard :card="hand[preview] ?? null" />
          </div>
        </div>
        <div v-if="active" class="moves" @touchstart="startTap" @touchmove="moveTap"
          @touchend="endTap" @touchcancel="tap=undefined">
          <button v-if="!playing || view.table" type="button" @click="send(false)">{{
            playing ? "不出" : view.phase === "call" ? "不叫" : view.phase === "rob" ? "不抢" : "不加倍"
          }}</button>
          <button v-if="playing" type="button" :disabled="!chosen.length" @click="clearSelection">重选</button>
          <button type="button" :disabled="playing && !chosen.length" @click="send(true)">{{ labels[view.phase] }}</button>
        </div>
      </section>
    </div>
    <div v-else class="dv-frame">
      <section class="d-stage"><h2 role="status">{{ status }}</h2></section>
    </div>
  </section>
</template>

<style src="./doudizhu-v2.css"></style>

<script setup lang="ts">
import { computed, inject, onMounted, onUnmounted, ref, watch } from "vue";
import { type MahjongView, suitOf, suits } from "./table-views.js";
import { tableSoundKey } from "./table-visual.js";

const props = defineProps<{
  view: MahjongView;
  selected: readonly number[];
  initialWin?: boolean;
}>();
const sound = inject(tableSoundKey, null);
let echo: number | undefined;
const passage = ref<"exchange" | "win" | null>(null);
const flow = ref<HTMLElement>();
const winNotice = ref<HTMLElement>();
let tools: Element | null | undefined;
let motion: MediaQueryList | undefined;
let observer: MutationObserver | undefined;

// 读取本桌开关，包含偏好写入失败时仍然有效的会话值。
function reduced() {
  return motion?.matches || tools?.getAttribute("data-reduced") === "true";
}
function stopIfReduced() {
  if (reduced()) passage.value = null;
}

const direction = computed(() => {
  switch (props.view.direction) {
    case 1:
      return "下家";
    case 2:
      return "对家";
    case 3:
      return "上家";
    default:
      return null;
  }
});
// 每门张数只源于当前本席手牌，包括零张可缺的门。私锁不能从公开缺门倒推。
const declaration = computed(() => {
  const { stage, mine } = props.view;
  if (stage !== "declare" || !mine) return null;
  const locked = mine.locked;
  return {
    choice: typeof locked === "number" ? suits[locked] : undefined,
    counts: suits.map((suit, i) => ({
      suit,
      count: mine.hand.concealed.filter((t) => suitOf(t) === i).length,
    })),
  };
});
const progress = computed(() => {
  const v = props.view;
  if (v.stage !== "exchange" || !v.mine) return 0;
  if (Array.isArray(v.mine.locked)) return v.mine.locked.length;
  return v.busy ? 0 : props.selected.length;
});
// 切回或重订阅直接读当前投影，不靠补播动画，也不把没有本人手牌当成已经胡牌。
const guide = computed(() => {
  const v = props.view;
  if ((v.stage !== "turn" && v.stage !== "response") || v.counts.length !== 4) return null;
  const seat = v.viewerSeat;
  const mine = v.mine;
  if (
    v.stage === "turn" &&
    seat !== undefined &&
    seat === v.actor &&
    !v.seats?.[seat]?.offline &&
    !v.busy &&
    v.seconds !== null &&
    v.seconds > 0 &&
    mine?.locked == null &&
    mine?.actions?.length
  ) {
    const suit = v.missing?.[seat];
    if (
      suit !== undefined &&
      mine.actions.every((a) => a.kind === "discard" && suitOf(a.tile) === suit)
    ) {
      const count = mine.hand.concealed.filter((tile) => suitOf(tile) === suit).length;
      if (count) return `先打缺门 · ${suits[suit]}子还剩 ${count} 张`;
    }
  }
  // 一炮多响同属一批，按公开胡牌席位去重。
  if (!v.batches?.length) return null;
  const won = new Set(v.batches.flatMap((b) => b.wins.map((w) => w.seat)));
  const left = v.counts.length - won.size;
  if (!won.size || left < 2) return null;
  const prefix = seat !== undefined && won.has(seat) ? "你已胡 · " : "";
  return `${prefix}${left} 家继续血战`;
});
const batches = computed(() => props.view.batches?.length ?? 0);
const lastWins = computed(() => props.view.batches?.at(-1)?.wins.length ?? 0);
const pulseSeats = computed(() =>
  passage.value === "win"
    ? props.view.batches
        ?.at(-1)
        ?.wins.map((w) => w.seat)
        .join(" ")
    : undefined,
);
function clear() {
  passage.value = null;
  if (echo !== undefined) window.clearTimeout(echo);
  echo = undefined;
}

// 连续两家自摸可以早于上一批动画结束。已卸载节点的回调不能收起新批次。
function finishWin(event: Event) {
  if (event.currentTarget === winNotice.value) clear();
}

// 父层按局次、席位与偏好空间重建。只播放相邻公开窗，不从旧手牌制作动画。
watch(
  [() => props.view.version, () => props.view.stage, () => !!props.view.mine, batches] as const,
  ([version, stage, player, n], [prev, phase, wasPlayer, oldN]) => {
    clear();
    if (
      player !== wasPlayer ||
      version !== prev + 1 ||
      typeof document === "undefined" ||
      document.hidden
    )
      return;
    if (phase === "exchange" && stage === "declare" && direction.value) {
      if (!reduced()) passage.value = "exchange";
      if (sound && !sound.muted.value) {
        sound.tone(392);
        echo = window.setTimeout(() => sound.tone(523), 125);
      }
    }
    if (n === oldN + 1 && lastWins.value && (stage === "turn" || stage === "end") && !reduced())
      passage.value = "win";
  },
);
onMounted(() => {
  document.addEventListener("visibilitychange", clear);
  motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  motion?.addEventListener("change", stopIfReduced);
  tools = flow.value?.parentElement?.querySelector(":scope > .v-tools");
  if (props.initialWin && !document.hidden && lastWins.value && !reduced()) passage.value = "win";
  if (tools) {
    observer = new MutationObserver(stopIfReduced);
    observer.observe(tools, { attributeFilter: ["data-reduced"] });
  }
});
onUnmounted(() => {
  clear();
  observer?.disconnect();
  motion?.removeEventListener("change", stopIfReduced);
  document.removeEventListener("visibilitychange", clear);
});
</script>

<template>
  <div ref="flow" class="sc-flow" :data-win="pulseSeats">
    <template v-if="view.stage === 'exchange' || view.stage === 'declare'">
      <div class="sc-title" aria-hidden="true">
        <svg aria-hidden="true" v-for="side in 2" :key="side" class="sc-scroll" viewBox="0 0 82 24" fill="none" stroke="currentColor" stroke-linecap="round">
          <path d="M1 12h61c17 0 15-12 7-10-7 2-2 9 1 5M22 15h37c10 0 10 8 5 7-4-1-2-5 0-4M41 9h14c7 0 7-7 2-6-3 0-3 4 0 3"/>
          <path d="m74 12 4-3 4 3-4 3zM13 12l22-2v4z" fill="currentColor" stroke="none"/>
        </svg>
        <strong>{{ view.stage === "exchange" ? "换三张" : "定缺" }}</strong>
      </div>
      <div v-if="view.stage === 'exchange' && view.mine" class="sc-slots" aria-hidden="true">
        <svg aria-hidden="true" class="sc-filigree" viewBox="0 0 300 100" fill="none" stroke="currentColor">
          <ellipse cx="150" cy="50" rx="102" ry="46" />
          <ellipse cx="150" cy="50" rx="98" ry="43" stroke-width=".6" />
          <g v-for="i in 2" :key="i" :transform="i === 2 ? 'translate(300 0) scale(-1 1)' : undefined">
            <path d="M2 50c22 0 22-16 37-16 14 0 12 16 3 13-5-2 0-10 2-5M2 50c22 0 22 16 37 16 14 0 12-16 3-13-5 2 0 10 2 5M20 50l11-5 6 5-6 5zM47 50l9-7 9 7-9 7z"/>
            <path d="M23 39Q17 25 3 26q7 11 20 13M26 35q0-12-11-18 4 14 11 18M23 61Q17 75 3 74q7-11 20-13M26 65q0 12-11 18 4-14 11-18" fill="currentColor" stroke="none"/>
          </g>
        </svg>
        <i v-for="i in 3" :key="i" class="mj-back" :class="{ filled: i <= progress }"></i>
      </div>
      <template v-if="declaration">
        <span v-if="declaration.choice" class="sc-choice">缺{{ declaration.choice }}</span>
        <ul v-else class="sc-counts" aria-label="本人各门张数">
          <li v-for="item in declaration.counts" :key="item.suit" :aria-label="`${item.suit}${item.count} 张`">{{ item.count }} 张</li>
        </ul>
      </template>
    </template>
    <div
      v-if="passage === 'exchange'"
      class="sc-flight"
      :data-route="direction ? view.direction : undefined"
      aria-hidden="true"
      @animationend.self="clear"
      @animationcancel.self="clear"
    >
      <div v-for="side in 4" :key="side" class="sc-origin">
        <div class="sc-orbit">
          <div class="sc-slide">
            <i v-for="card in 3" :key="card" class="mj-back sc-back"></i>
          </div>
        </div>
      </div>
    </div>
    <span v-if="view.stage === 'declare' && direction" class="sc-note">
      {{ direction === "对家" ? "对家互换" : `换给${direction}` }}
    </span>
    <span
      v-else-if="passage === 'win'"
      :key="view.version"
      ref="winNotice"
      class="sc-note sc-win"
      role="status"
      @animationend.self="finishWin"
      @animationcancel.self="finishWin"
    >
      第 {{ batches }} 批{{ lastWins === 3 ? "三响" : lastWins === 2 ? "双响" : "胡" }}
      · {{ view.stage === "end" ? "本局结束" : "继续血战" }}
    </span>
  </div>
  <span v-if="guide" class="sc-guide" aria-live="polite" aria-atomic="true">{{ guide }}</span>
</template>

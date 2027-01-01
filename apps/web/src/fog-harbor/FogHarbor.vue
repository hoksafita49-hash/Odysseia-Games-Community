<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { fogCue } from "../party/cues.js";
import { motionKey, readFlag, tableSoundKey, writeFlag } from "../table-visual.js";
import FuseBomb from "./FuseBomb.vue";
import {
  type Audience,
  available,
  colors,
  type FogAction,
  type FogFrame,
  type FogIntent,
  faces,
  intent,
  permits,
  type Received,
  receiver,
  type Seat,
  toggle,
  type Wire,
} from "./projection.js";
import "./harbor.css";

defineOptions({ inheritAttrs: false });
const props = defineProps<{ audience: Audience; frame: FogFrame | null; blocked?: boolean }>();
const emit = defineEmits<{ submit: [intent: FogIntent, reject: () => void]; select: [] }>();
const receive = receiver();
const live = shallowRef<Received | null>(null);
const selected = ref<string[]>([]);
const choice = ref<Wire | null>(null);
const pending = shallowRef<{ key: string } | null>(null);
const help = ref<HTMLDialogElement>();
const sound = inject(tableSoundKey, null);
const still = ref(readFlag(motionKey));
const effect = ref("");
const painted = ref<Seat | null>(null);
const finalView = computed(
  () => live.value?.frame.phase === "finished" && props.audience.seat === null,
);
let motion: MediaQueryList | undefined;
function clearEffect() {
  effect.value = "";
}
function toggleMotion() {
  clearEffect();
  still.value = !still.value;
  writeFlag(motionKey, still.value);
}
const seconds = ref<number | null>(null);
let timer: ReturnType<typeof setTimeout> | undefined;
let mounted = false;

function tick() {
  clearTimeout(timer);
  const end = live.value?.end;
  const left = end == null ? null : Math.max(0, end - performance.now());
  seconds.value = left === null ? null : Math.ceil(left / 1000);
  if (mounted && left) timer = setTimeout(tick, Math.ceil(left % 1000 || 1000));
}
watch(
  () => [{ ...props.audience }, props.frame] as const,
  ([a, f]) => {
    const at = performance.now();
    const next = receive(a, f, at);
    if (!next || next.key !== live.value?.key) {
      const before = live.value?.frame;
      const cue =
        mounted &&
        before &&
        next &&
        !document.hidden &&
        !(next.frame.phase === "finished" && a.seat === null)
          ? fogCue(before, next.frame)
          : null;
      effect.value = cue && !still.value && !motion?.matches ? cue.effect : "";
      // 与剪线动效共用实际减线的判据。仅有淘汰结果时不能推断剪中引线。
      painted.value =
        cue?.effect === "fh-splashed" ? (next?.frame.reveal?.penalized ?? null) : null;
      if (cue && sound && !sound.muted.value) sound.tone(cue.tone);
      // 旁席离开会升版。同一行动窗、同一声明或揭牌才沿用未提交的选择，旧按钮仍失效。
      if (
        pending.value ||
        !before ||
        !next?.sameWindow ||
        before.target !== next.frame.target ||
        before.last?.seat !== next.frame.last?.seat ||
        before.last?.count !== next.frame.last?.count ||
        before.reveal?.id !== next.frame.reveal?.id
      ) {
        selected.value = [];
        choice.value = null;
      }
      if (next && pending.value?.key !== next.key) pending.value = null;
    }
    if (
      selected.value.length &&
      (!next || !intent(next, next.key, { type: "play", cardIds: selected.value }, at))
    )
      selected.value = [];
    const w = choice.value;
    if (w !== null && (!next || !intent(next, next.key, { type: "cut", wire: w }, at)))
      choice.value = null;
    live.value = next;
    tick();
  },
  { immediate: true },
);
onMounted(() => {
  mounted = true;
  motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  motion?.addEventListener("change", clearEffect);
  document.addEventListener("visibilitychange", clearEffect);
  tick();
  document.addEventListener("visibilitychange", tick);
});
onBeforeUnmount(() => {
  mounted = false;
  motion?.removeEventListener("change", clearEffect);
  document.removeEventListener("visibilitychange", clearEffect);
  clearTimeout(timer);
  document.removeEventListener("visibilitychange", tick);
});

const view = computed(() => live.value?.frame);
const roster = computed(() => {
  const f = view.value;
  if (!f) return [];
  const bottom = f.viewerSeat ?? 0;
  return [...f.players].sort((a, b) => ((a.seat - bottom + 4) % 4) - ((b.seat - bottom + 4) % 4));
});
const home = computed(() => roster.value[0]);
const others = computed(() => roster.value.slice(1));
const reveal = computed(() => {
  const f = view.value;
  if (f?.phase === "play" && !(f.reveal?.outcome && f.reveal.round === f.round - 1)) return null;
  return f?.reveal;
});
const options = computed(() => view.value?.mine?.choices ?? []);
// 仅给根数的旧帧在剪过线后只能按当前槽位选择，不推断颜色。
const wireColorsKnown = computed(() => !!home.value?.cut || home.value?.remainingFuses === 3);
const acting = computed(
  () => view.value?.actor != null && view.value.actor === view.value.viewerSeat,
);
const cutting = computed(() => !!view.value && permits(view.value, "cut"));
const locked = computed(() => props.blocked || !!pending.value || seconds.value === 0);
const mayPlay = computed(() => !!view.value && permits(view.value, "play"));
const challenge = computed(() => !!view.value && permits(view.value, "challenge"));
function name(seat: Seat) {
  return roster.value.find((p) => p.seat === seat)?.displayName || `${seat + 1} 号位`;
}
function canCut(w: Wire) {
  return (
    cutting.value &&
    !!view.value &&
    view.value.mine?.choices.includes(w) &&
    !!home.value &&
    available(home.value, w)
  );
}
const verdict = computed(() => {
  const r = reveal.value;
  if (!r) return "";
  const summary = `${name(r.challenger)}质疑${name(r.seat)} · ${name(r.penalized)}`;
  // 待剪时其余人退完也会直接获胜，单凭终帧不能认定本轮剪过安全线。
  if (view.value?.winner === r.penalized) return `${summary}获胜`;
  if (!r.outcome) return `${summary}受罚`;
  const line = r.outcome.wire === null ? "" : `剪断${colors[r.outcome.wire]}线，`;
  return summary + line + (r.outcome.eliminated ? "出局" : "安全");
});
const cue = computed(() => {
  const f = view.value;
  if (!f) return "等待同步";
  if (f.phase === "finished") {
    if (f.winner !== null) return `${name(f.winner)} 获胜`;
    return f.players.some((p) => p.active) ? "本局结束" : "本局无胜者";
  }
  if (pending.value) return "已提交，等待确认";
  if (f.phase === "wait" || (locked.value && f.viewerSeat !== null)) return "等待同步";
  if (f.phase === "reveal") return "质疑 · 翻牌";
  if (cutting.value)
    return choice.value === null
      ? "选一根引线，再确认剪断"
      : home.value?.remainingFuses !== undefined
        ? `已选当前第 ${choice.value + 1} 根`
        : `已选${colors[choice.value]}线`;
  if (f.actor === null) return "等待裁决";
  if (!acting.value) {
    if (f.phase === "play" && f.mine?.hand.length === 0)
      return f.last?.seat === f.viewerSeat ? "已出完 · 等待下家决定" : "本轮跳过 · 等待裁决";
    return `${name(f.actor)}${f.phase === "cut" ? "正在选线" : "行动中"}`;
  }
  if (selected.value.length) return `已选 ${selected.value.length} 张 · 声明为${faces[f.target]}`;
  if (mayPlay.value) return challenge.value ? "相信并跟牌，或质疑上一手" : "请选择 1～3 张牌";
  return challenge.value ? "须质疑上一手" : "等待同步";
});
function ready() {
  tick();
  return mounted && live.value && !locked.value && !help.value?.open;
}
function select(key: string, id: string) {
  if (key !== live.value?.key) return;
  if (!ready() || !mayPlay.value || !view.value?.mine?.hand.some((c) => c.id === id)) return;
  const next = toggle(selected.value, id);
  if (next === selected.value) return;
  selected.value = next;
  emit("select");
}
function pick(key: string, w: Wire) {
  if (key !== live.value?.key) return;
  if (!ready() || !canCut(w)) return;
  choice.value = choice.value === w ? null : w;
  emit("select");
}
function submit(key: string, kind: FogAction["type"]) {
  if (!ready()) return;
  let action: FogAction;
  if (kind === "cut") {
    if (choice.value === null) return;
    action = { type: "cut", wire: choice.value };
  } else action = kind === "challenge" ? { type: kind } : { type: kind, cardIds: selected.value };
  const request = intent(live.value, key, action, performance.now());
  if (!request) return;
  const token = { key };
  pending.value = token;
  emit("submit", request, () => {
    if (mounted && pending.value === token) pending.value = null;
  });
}
</script>

<template>
  <section class="fh" :class="[effect, { 'fh-still':still || finalView }]" aria-label="骗子酒馆">
    <div class="fh-window" aria-hidden="true">
      <i class="fh-rain"></i><i class="fh-light"></i>
    </div>
    <div class="fh-felt" aria-hidden="true"></div>
    <template v-if="live && view && home">
      <header class="fh-hud">
        <div class="fh-theme fh-plate">
          <i :class="['fh-seal',view.target]" aria-hidden="true"></i>主题牌 · {{faces[view.target]}}
        </div>
        <div class="fh-clock fh-plate" :class="{urgent:seconds!==null && seconds<=5}">
          <time v-if="seconds!==null">{{seconds}}<small>秒</small></time>
          <span v-else>第{{view.round}}轮</span>
        </div>
        <div v-if="!finalView" class="fh-tools">
          <button v-if="sound" class="fh-plate" type="button" aria-label="静音" :aria-pressed="sound.muted.value" @click="sound.toggle">
            <svg viewBox="0 0 32 32" aria-hidden="true">
              <path d="M4 11h5l7-6v22l-7-6H4Z"/>
              <path v-if="sound.muted.value" d="m22 13 6 6m0-6-6 6"/>
              <path v-else d="M21 12q4 4 0 8m4-12q8 8 0 16"/>
            </svg>
          </button>
          <button class="fh-plate" type="button" title="切换动效" aria-label="场景动效" :aria-pressed="!still" @click="toggleMotion">
            <svg viewBox="0 0 32 32" aria-hidden="true"><path d="M6 14a6 6 0 0 1 1-12h11a7 7 0 0 1 3 13H6Z" transform="translate(2 1)"/><path d="m10 21-4 7m12-7-4 7m12-7-4 7"/><path v-if="still" d="M3 3l26 26"/></svg>
          </button>
          <button class="fh-plate" type="button" aria-label="玩法说明" @click="help?.showModal()">?</button>
        </div>
      </header>
      <div v-for="(p,i) in others" :key="p.seat" class="fh-guest"
        :class="[`place-${i}`,{acting:view.actor===p.seat,out:!p.active}]">
        <div class="fh-portrait" aria-hidden="true">
          <div class="fh-fan">
            <i v-for="n in p.count" :key="n" class="fh-card back" :style="{'--fan': n-(p.count+1)/2}"></i>
          </div>
        </div>
        <div class="fh-name fh-plate">
          <bdi>{{ name(p.seat) }}</bdi>
          <span v-if="!p.active">出局</span><span v-else-if="p.online===false">离线</span>
          <span v-else class="fh-count">{{ p.count }}<span class="fh-sr"> 张</span></span>
        </div>
        <FuseBomb :player="p" :splash="painted === p.seat" />
      </div>
      <div v-if="view.last && view.phase==='play'" :key="live.key" class="fh-last">
        <div class="fh-backs" aria-hidden="true"><i v-for="n in view.last.count" :key="n" class="fh-card back"></i></div>
        <div class="fh-claim" :class="{ 'fh-claim-right':view.last.seat===others[2]?.seat }"><bdi>{{name(view.last.seat)}}</bdi> · {{view.last.count}} 张{{faces[view.target]}}</div>
      </div>
      <div v-if="reveal" :key="reveal.id" class="fh-reveal" aria-live="polite">
        <div class="fh-flips">
          <span v-for="(card,i) in reveal.cards" :key="i" class="fh-flip" :style="{'--order':i}">
            <i class="fh-card back"></i><i :class="['fh-card',card]"><span class="fh-sr">{{faces[card]}}</span></i>
          </span>
        </div>
        <div class="fh-verdict"><small>{{view.phase==='play'?'上轮验':'验'}}{{faces[reveal.target]}}</small> {{verdict}}</div>
      </div>
      <div class="fh-home" :class="{acting,out:!home.active}">
        <FuseBomb :player="home" :splash="painted === home.seat" />
        <div class="fh-name fh-plate">
          <bdi>{{view.viewerSeat===null ? name(home.seat) : '我'}}</bdi>
          <span v-if="!home.active">出局</span><span v-else-if="home.online===false">离线</span>
          <span v-else class="fh-count">{{home.count}}<span class="fh-sr"> 张</span></span>
        </div>
      </div>
      <section v-for="turn in [live.key]" :key="turn" class="fh-controls" :aria-label="view.viewerSeat===null?'观战信息':'本手操作'">
        <div v-if="cutting" class="fh-options">
          <button v-for="w in options" :key="w" type="button" :class="['fh-wire',wireColorsKnown ? `wire-${w}` : '']"
            :disabled="locked || !canCut(w)" :aria-pressed="choice===w" @click="pick(turn,w)">
            <i v-if="wireColorsKnown"></i><span v-if="home.cut">{{colors[w]}}线 · {{ home.cut.includes(w) ? '已剪' : w+1 }}</span>
            <span v-else>第 {{w+1}} 根</span>
          </button>
        </div>
        <fieldset v-else-if="view.mine?.hand.length" class="fh-hand" aria-label="我的手牌">
          <button v-for="(c,i) in view.mine.hand" :key="c.id" :class="['fh-card',c.rank]" type="button"
            :aria-pressed="selected.includes(c.id)" :aria-label="`第${i+1}张，${faces[c.rank]}`"
            :disabled="locked || !mayPlay || (selected.length===3 && !selected.includes(c.id))"
            @click="select(turn,c.id)"></button>
        </fieldset>
        <fieldset v-else-if="view.viewerSeat===null && home.count" class="fh-hand" aria-label="公开观战">
          <i v-for="n in home.count" :key="n" class="fh-card back"></i>
        </fieldset>
        <div v-else class="fh-empty">{{view.phase==='finished' ? '本局结束' : home.active ? '暂无手牌' : '已出局 · 观战中'}}</div>
        <div v-if="cutting" class="fh-moves">
          <button type="button" class="fh-red" :disabled="locked || choice===null" @click="submit(turn,'cut')">确认剪断</button>
          <span class="fh-wait">剪断后不可撤回</span>
        </div>
        <div v-else-if="acting && (mayPlay || challenge)" class="fh-moves">
          <button type="button" class="fh-red" :disabled="locked || !challenge" @click="submit(turn,'challenge')"><i aria-hidden="true">?</i>质疑</button>
          <button type="button" class="fh-gold" :disabled="locked || !mayPlay || !selected.length" @click="submit(turn,'play')">
            <svg viewBox="0 0 48 40" aria-hidden="true"><g fill="#ffd449" stroke="currentColor" stroke-width="3.4">
              <rect x="6" y="8" rx="3" width="14" height="26" transform="rotate(-21 13 21)"/>
              <rect x="17" y="4" rx="3" width="14" height="29"/>
              <rect x="28" y="8" rx="3" width="14" height="26" transform="rotate(21 35 21)"/>
            </g></svg>出牌
          </button>
        </div>
        <div v-else class="fh-moves fh-wait">{{view.viewerSeat===null?'观战':view.phase==='finished'?'终局':'等待中'}}</div>
      </section>
      <div class="fh-cue" role="status">{{cue}}</div>
    </template>
    <div v-else role="status" class="fh-loading">等待牌桌同步</div>
    <dialog v-if="!finalView" ref="help" class="fh-help" aria-label="玩法说明">
      <h2>骗子酒馆</h2>
      <p>四人开局，首家随机，逆时针行动。太阳、月亮、星星各六张，魔术师两张。每轮随机指定一种普通牌为主题，不扣牌。存活者各发五张，魔术师始终算主题牌。</p>
      <p>暗出 1～3 张，声明都是主题牌。下家可以相信并跟出 1～3 张，也可以质疑上一手。打空手牌仍可被质疑，未被质疑则本轮跳过。只剩一人持牌时，必须质疑上一手。</p>
      <p>质疑时只翻最近一手。有一张不符就罚出牌者，全部符合则罚质疑者。</p>
      <p>每人三根引线，一根随机触发。受罚者剪一根剩余引线，剪中触发线会喷彩漆并出局。已剪引线跨轮保留。重新发牌后受罚者先手，若已出局则由其逆时针下一位先手。最后一名存活者获胜。</p>
      <form method="dialog"><button class="fh-gold" type="submit">返回牌桌</button></form>
    </dialog>
  </section>
</template>

<script setup lang="ts">
import { GameDialog, GameIcon } from "@odysseia/ui";
import { computed, inject, ref, useId, watch } from "vue";
import FuseGlyph from "./FuseGlyph.vue";
import {
  type FuseKind,
  type FusePacket,
  type FuseProps,
  fuseCards,
  publicPile,
  useFuseSelection,
} from "./fuse-view.js";
import TableSeat from "./TableSeat.vue";
import { motionKey, readFlag, tableSoundKey, writeFlag } from "./table-visual.js";
import "./fuse-workshop.css";

const props = defineProps<FuseProps>();
const emit = defineEmits<{
  submit: [packet: FusePacket, rejected: () => void];
  select: [];
}>();
const {
  me,
  seat,
  stale,
  expired,
  pending,
  blocked,
  draw,
  selected,
  playable,
  request,
  giving,
  positions,
  insertion,
  choosePosition,
  targeting,
  asking,
  delegating,
  targets,
  target,
  chooseTarget,
  canChoose,
  choose,
  clear,
  send,
} = useFuseSelection(props, (packet, reject) => emit("submit", packet, reject));

const panel = ref<"牌面说明" | "对局设置">();
const reduced = ref(readFlag(motionKey));
const sound = inject(tableSoundKey, null);
const saved = ref(true);
const id = useId();
const hand = ref<HTMLElement>();
const others = computed(() => {
  const { players } = props.view;
  const i = players.findIndex((p) => p.seat === seat.value?.seat);
  return i < 0 ? players : [...players.slice(i + 1), ...players.slice(0, i)];
});
function seatInfo(p: FuseProps["view"]["players"][number]) {
  const member = props.seats?.[p.seat];
  // 出局后引擎不再接收上下线事件，仍留房观战的玩家以房间名单为准。
  if (p.out && member?.offline !== undefined) return member;
  if (!p.offline || member?.offline) return member;
  return { ...member, name: member?.name ?? "", offline: true };
}
function positionLabel(n: number) {
  if (props.view.remaining === 0) return "唯一位置 · 第 1 张";
  if (n === 1) return "牌顶 · 第 1 张";
  return `${n === props.view.remaining + 1 ? "牌底 · " : ""}第 ${n} 张`;
}
function pickPosition(event: Event) {
  const n = Number((event.currentTarget as HTMLSelectElement).value);
  const option = positions.value.find((a) => a.position === n);
  if (option && !blocked.value) {
    choosePosition(option);
    emit("select");
  }
}
const pile = computed(() => publicPile(props.view, props.publicPile));
const clock = computed(() =>
  props.seconds != null && Number.isFinite(props.seconds)
    ? Math.max(0, Math.ceil(props.seconds))
    : null,
);
const round = computed(() => {
  const { turn, phase } = props.view;
  if (!turn || phase !== "act") return "";
  const extra = turn.kind === "extra";
  const parts = [`${turn.seat + 1} 号位 · ${extra ? "追加回合" : "正常回合"}`];
  // 计数已含当前追加回合。仅显示引擎公开的次数，不在本地扣减或推演下家。
  turn.extraBySeat.forEach((count, index) => {
    if (count > 0)
      parts.push(
        extra && index === turn.seat
          ? `剩 ${count} 次（含本次）`
          : `${index + 1} 号位待追加 ${count} 次`,
      );
  });
  if (turn.seat !== me.value?.seat) {
    if (props.view.stage === "defuse") parts.push("正在拆除炸弹");
    if (props.view.stage === "reinsert") parts.push("正在放回炸弹");
  }
  return parts.join(" · ");
});
const status = computed(() => {
  if (props.view.phase === "end") return "对局已结束";
  if (seat.value?.out) return "已出局 · 仅观战";
  if (!me.value) return "仅查看公开牌桌";
  if (props.view.phase === "paused") return "已暂停";
  if (seat.value?.offline || props.seats?.[me.value.seat]?.offline) return "已离线";
  if (pending.value) return "已提交，等待确认";
  if (expired.value) return "已截止，等待同步";
  if (props.busy) return "正在同步";
  if (positions.value.length)
    return insertion.value ? "仅你可见 · 请确认放回" : "仅你可见 · 请选择放回位置";
  if (props.view.stage === "defuse" && props.view.actor === me.value.seat)
    return playable.value?.type === "defuse" ? "摸到炸弹 · 请确认拆除" : "摸到炸弹 · 请选择拆除";
  if (request.value) {
    const { from, target } = request.value;
    if (from === me.value.seat) return `等待 ${target + 1} 号位给牌`;
    if (giving.value)
      return playable.value?.type === "give"
        ? `请确认交给 ${from + 1} 号位`
        : `请选一张牌给 ${from + 1} 号位`;
    return "等待同步";
  }
  if (asking.value)
    return target.value ? `将向 ${target.value.target + 1} 号位索要一张牌` : "请选择索要对象";
  if (delegating.value)
    return target.value ? `将给 ${target.value.target + 1} 号位追加 1 回合` : "请选择转派对象";
  if (targeting.value)
    return target.value
      ? `将与 ${target.value.target + 1} 号位交换全部手牌`
      : "请选择交换全部手牌的玩家";
  if (selected.value && !playable.value) return "再点此牌取消选择";
  return props.view.actor === me.value.seat ? "轮到你了" : "等待其他玩家";
});
const privateNote = computed(() => {
  const mine = me.value;
  if (!mine) return "";
  const notes: string[] = [];
  if (mine.peek)
    notes.push("牌顶起 " + (mine.peek.map((k) => fuseCards[k][0]).join("、") || "无牌"));
  if (mine.prediction)
    notes.push(
      mine.prediction.depth === null
        ? "牌堆中没有炸弹"
        : "最近的炸弹在第 " + mine.prediction.depth + " 张",
    );
  return notes.join(" · ");
});
const face = (kind: FuseKind) => ({ "--tint": fuseCards[kind][2], "--ink": fuseCards[kind][3] });
const acting = (n: number) =>
  props.view.phase === "act" &&
  props.view.actor === n &&
  (!props.view.self?.request || !!request.value);
function targetLabel(index: number) {
  const name = props.seats?.[index]?.name;
  return `选择 ${index + 1} 号位${name ? `，${name}` : ""}`;
}
function dip(i: number) {
  const count = others.value.length;
  const x = count > 1 ? (2 * i) / (count - 1) - 1 : 0;
  return { "--dip": x * x };
}
function toggleMotion() {
  reduced.value = !reduced.value;
  saved.value = writeFlag(motionKey, reduced.value);
}
watch([() => props.view.gameId, () => props.viewerSeat, () => !!me.value], () => {
  panel.value = undefined;
  if (hand.value) hand.value.scrollLeft = 0;
});
</script>

<template>
<section class="fw-table" aria-label="炸弹猫" :class="{ 'fw-still': reduced }" @keydown.esc="!panel && clear()">
  <div class="fw-stage">
    <header class="fw-header">
      <slot name="back"/>
      <h2><svg class="fw-mark" viewBox="0 0 36 36" aria-hidden="true">
        <circle cx="18" cy="18" r="13" fill="none" stroke="#96e0ff" stroke-width="2"/>
        <path fill="#ffc853" d="m18 0 4 13 14 5-14 4-4 14-4-14-14-4 14-5Z"/>
        <path fill="#fff8cc" d="m18 0 0 18-4-5ZM0 18h18l-4 4Zm36 0H18l4-5ZM18 36V18l4 4Z"/>
      </svg>炸弹猫</h2>
      <button type="button" aria-label="对局设置" @click="panel='对局设置'">
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round">
          <path d="M10 2h4l1 3 2 1 3-1 2 4-3 2v2l3 2-2 4-3-1-2 1-1 3h-4l-1-3-2-1-3 1-2-4 3-2v-2L2 9l2-4 3 1 2-1Z"/>
          <circle cx="12" cy="12" r="3.4"/>
        </svg>
      </button>
      <button type="button" aria-label="牌面说明" @click="panel='牌面说明'"><GameIcon name="circle-help"/></button>
    </header>
    <p v-if="stale" class="fw-sync" role="status">等待同步</p>
    <template v-else>
      <div class="fw-orbit">
        <TableSeat v-for="(p,i) in others" :key="p.seat" :seat="p.seat" :style="dip(i)"
          :player="seatInfo(p)" :active="acting(p.seat)" :duration="duration" :seconds="seconds"
          :label="p.out ? '出局' : String(p.count)" />
      </div>
      <section class="fw-center" aria-label="中央牌桌">
        <div class="fw-gauge" role="img" :aria-label="pile?.risk == null ? '风险未知' : '公开炸弹占比 ' + pile.risk + '%'">
          <svg viewBox="0 0 100 100" aria-hidden="true">
            <defs>
              <linearGradient :id="id+'-scale'" x2="1" y2="0">
                <stop stop-color="#66f4e0"/><stop offset=".48" stop-color="#ffe896"/><stop offset="1" stop-color="#ff7f70"/>
              </linearGradient>
            </defs>
            <circle cx="50" cy="50" r="47" fill="#192762" stroke="#b4cfff" stroke-width="1.5"/>
            <path d="M19.26 72.34a38 38 0 1 1 61.48 0" fill="none" stroke-linecap="round" stroke-width="8"
              :stroke="pile?.risk == null ? '#6578ab' : 'url(#'+id+'-scale)'" />
            <path d="M24.92 68.22a31 31 0 1 1 50.16 0" pathLength="60" stroke="#dceaff" stroke-width="4" stroke-dasharray=".6 3.36" fill="none" />
            <g v-if="pile?.risk != null" :transform="'rotate(' + pile.risk * 2.52 + ' 50 50)'">
              <circle cx="19.26" cy="72.34" r="6.2" fill="#fff" stroke="#152655" stroke-width="2.5"/>
              <circle cx="19.26" cy="72.34" r="2" fill="#132560"/>
            </g>
            <path d="m50 72 3 7 8 2-8 2-3 7-3-7-8-2 8-2Z" fill="#ffe28c"/>
          </svg>
          <b>{{ pile?.risk != null ? pile.risk + '%' : '—' }}</b>
          <span>炸弹占比</span>
        </div>
        <div class="fw-deck">
          <FuseGlyph kind="bomb" />
          <b>剩 {{ view.remaining }} 张</b>
        </div>
        <div v-if="pile?.discard" class="fw-face fw-discard" :style="face(pile.discard)">
          <b>{{ fuseCards[pile.discard][0] }}</b>
          <FuseGlyph :kind="pile.discard" />
        </div>
        <div v-else class="fw-empty">
          <svg viewBox="0 0 48 42" aria-hidden="true" fill="currentColor">
            <ellipse cx="8" cy="17" rx="5" ry="7" transform="rotate(-27 8 17)"/>
            <ellipse cx="18" cy="9" rx="5" ry="7"/><ellipse cx="30" cy="9" rx="5" ry="7"/>
            <ellipse cx="40" cy="17" rx="5" ry="7" transform="rotate(27 40 17)"/>
            <path d="M24 18c-7 0-18 13-13 19 3 4 9-1 13-1s10 5 13 1c5-6-6-19-13-19"/>
          </svg>
          弃牌区
        </div>
        <div v-if="view.direction===1 || view.direction===-1" class="fw-direction">
          <svg viewBox="0 0 36 24" aria-hidden="true" fill="none" stroke="currentColor"
            stroke-width="3" stroke-linejoin="round" stroke-linecap="round">
            <path d="M4 12h28m-9-9 9 9-9 9" :transform="view.direction===-1 ? 'translate(36) scale(-1 1)' : undefined"/>
          </svg>
          <span v-if="view.stage">{{ view.direction===1 ? '顺时针' : '逆时针' }}</span>
          <span v-else>{{ view.direction===1 ? '座号递增' : '座号递减' }}</span>
        </div>
      </section>
      <div class="fw-turn">
        <TableSeat v-if="seat" :seat="seat.seat" :player="seatInfo(seat)"
          :active="acting(seat.seat)" :seconds="seconds" :duration="duration"/>
        <div class="fw-hints">
          <p v-if="round" class="fw-round" aria-live="polite" aria-atomic="true">{{ round }}</p>
          <strong role="status">{{ status }}</strong>
          <time v-if="view.phase === 'act' && clock !== null">{{ clock }} 秒</time>
          <p v-if="privateNote" class="fw-note">仅你可见 · {{ privateNote }}</p>
          <p v-if="selected" :id="id+'-info'" class="fw-info">
            <b>{{ fuseCards[selected.kind][0] }}</b>
            <template v-if="playable?.type === 'give'">确认后交给对方</template>
            <template v-else>{{ fuseCards[selected.kind][1] }}</template>
            <span v-if="!playable">当前不可用</span>
          </p>
        </div>
      </div>
      <template v-if="me">
        <section ref="hand" class="fw-hand" aria-label="我的手牌">
          <div class="fw-row" :style="{ '--gaps': Math.max(1, me.hand.length - 1) }">
            <button v-for="(card,i) in me.hand" :key="card.id" type="button" class="fw-face" :class="'fw-'+card.kind"
              :style="face(card.kind)" :disabled="!canChoose(card)" :aria-label="(i+1)+' · '+fuseCards[card.kind][0]"
              :aria-pressed="selected?.id === card.id"
              :aria-describedby="selected?.id === card.id ? id+'-info' : undefined"
              @click="choose(card); emit('select')">
              <b>{{ fuseCards[card.kind][0] }}</b>
              <FuseGlyph :kind="card.kind"/>
            </button>
            <span v-if="!me.hand.length">暂无手牌</span>
          </div>
        </section>
        <div v-if="acting(me.seat)" :key="JSON.stringify([view.gameId,view.baseVersion,me.seat])" class="fw-actions">
          <template v-if="view.stage === 'reinsert'">
            <select v-if="positions.length" class="fw-insertion" aria-label="秘密放回位置" :disabled="blocked"
              :value="insertion?.position ?? ''" @change="pickPosition">
              <option disabled value="">请选择位置</option>
              <option v-for="option in positions" :key="option.position" :value="option.position">{{ positionLabel(option.position) }}</option>
            </select>
            <button v-if="positions.length" type="button" :key="`insert-${insertion?.position}`"
              :disabled="blocked || !insertion" @click="send(insertion)">确认放回</button>
          </template>
          <button v-else-if="view.stage === 'defuse'" type="button" :key="`defuse-${selected?.id}`"
            :disabled="blocked || playable?.type !== 'defuse'" @click="send(playable)">确认拆除</button>
          <template v-else-if="targeting">
            <fieldset :aria-label="asking ? '索要对象' : delegating ? '转派对象' : '交换对象'" class="fw-targets">
              <button v-for="option in targets" :key="`${option.type}-${option.id}-${option.target}`" type="button"
                :disabled="blocked" :aria-pressed="target === option"
                :aria-label="targetLabel(option.target)"
                @click="chooseTarget(option)">
                {{ option.target + 1 }} 号位
                <bdi v-if="seats?.[option.target]?.name">{{ seats[option.target]?.name }}</bdi>
              </button>
            </fieldset>
            <button v-if="asking" type="button" :key="`ask-${target?.target}`" :disabled="blocked || !target" @click="send(target)">确认索要</button>
            <button v-else-if="delegating" type="button" :key="`delegate-${target?.target}`" :disabled="blocked || !target" @click="send(target)">确认转派</button>
            <button v-else type="button" :key="target?.target" :disabled="blocked || !target" @click="send(target)">确认交换</button>
          </template>
          <template v-else-if="request">
            <button v-if="giving" type="button" :key="`give-${request.from}-${selected?.id}`" :disabled="blocked || !playable" @click="send(playable)">确认给牌</button>
          </template>
          <template v-else>
            <button v-if="draw" type="button" :disabled="blocked || !!selected" @click="send(draw)">摸牌</button>
            <button type="button" :key="selected?.id" :disabled="blocked || !playable" @click="send(playable)">出牌</button>
          </template>
        </div>
      </template>
    </template>
    <GameDialog v-if="panel" :title="panel" @close="panel=undefined">
      <dl v-if="panel==='牌面说明'" class="fw-guide">
        <template v-for="(card,kind) in fuseCards" :key="kind">
          <dt :style="face(kind)"><FuseGlyph :kind="kind"/>{{ card[0] }}</dt>
          <dd>{{ card[1] }}</dd>
        </template>
      </dl>
      <div v-else class="fw-prefs">
        <label v-if="sound"><input type="checkbox" :checked="sound.muted.value" @change="sound.toggle"/>静音</label>
        <label><input type="checkbox" :checked="reduced" @change="toggleMotion"/>减少动态效果</label>
        <p v-if="!saved || sound?.saved.value === false" role="status">部分偏好仅本次有效</p>
      </div>
    </GameDialog>
  </div>
</section>
</template>

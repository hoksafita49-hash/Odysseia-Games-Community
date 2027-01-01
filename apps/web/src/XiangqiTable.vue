<script setup lang="ts">
import { computed, ref, useId, watch } from "vue";
import TableSeat from "./TableSeat.vue";
import TableTools from "./TableTools.vue";
import { type ChessAction, type ChessView, type Color, squares } from "./table-views.js";
import XiangqiWood from "./XiangqiWood.vue";
import "./tables.css";
import "./xiangqi-v2.css";

// 操作权限由调用方显式提供。棋盘只高亮投影列出的合法着，不推断走法。
const props = defineProps<{
  view: ChessView;
  allowed: readonly ("resign" | "offerDraw" | "requestUndo")[];
}>();
const emit = defineEmits<{ submit: [action: ChessAction, onRejected: () => void]; select: [] }>();
const from = ref("");
const confirm = ref<ChessAction>();
const prefix = `wood-${useId()}-`;
const sent = ref<{ id: symbol; seat: number; pending: number | undefined }>();
const offline = computed(
  () => props.view.seat !== undefined && props.view.seats?.[props.view.seat]?.offline,
);
const review = computed(() => props.view.ruling?.type === "review");
const stopped = computed(() => review.value || !!props.view.result);
const replyTime = computed(() => {
  const { pending, now } = props.view;
  return !pending || now === undefined || !mine.value || pending.by === mine.value || review.value
    ? 0
    : Math.max(0, Math.ceil((pending.expires - now) / 1000));
});
const mine = computed(() =>
  props.view.seat !== 0 && props.view.seat !== 1
    ? null
    : props.view.seat === props.view.red
      ? "red"
      : "black",
);
const locked = computed(
  () =>
    !mine.value ||
    review.value ||
    !!props.view.result ||
    props.view.busy ||
    offline.value ||
    !!sent.value ||
    !(props.view.seconds !== null && Number.isFinite(props.view.seconds) && props.view.seconds > 0),
);
const board = computed(() => squares(mine.value === "black"));
const legal = computed(() =>
  locked.value || mine.value !== props.view.turn ? [] : (props.view.legal ?? []),
);
const destinations = computed(
  () => new Set(legal.value.filter((m) => m.from === from.value).map((m) => m.to)),
);
const target = (label: string) => destinations.value.has(label);
const origins = computed(() => new Set(legal.value.map((m) => m.from)));
const text = {
  red: { K: "帅", A: "仕", E: "相", H: "马", R: "车", C: "炮", P: "兵" },
  black: { K: "将", A: "士", E: "象", H: "马", R: "车", C: "炮", P: "卒" },
};
const colors = computed<Color[]>(() =>
  mine.value === "black" ? ["red", "black"] : ["black", "red"],
);
const last = computed(() => props.view.line.at(-1));
const sideName = { red: "红方", black: "黑方" };
function seatOf(side: Color) {
  return side === "red" ? props.view.red : 1 - props.view.red;
}
function active(side: Color) {
  return !stopped.value && props.view.turn === side;
}
function seconds(side: Color) {
  return active(side) ? props.view.seconds : Math.ceil(props.view.clocks[side] / 1000);
}
const urgent = computed(
  () => !stopped.value && props.view.seconds !== null && props.view.seconds <= 10,
);
const status = computed(() => {
  const { result, turn, check } = props.view;
  if (review.value) return "待核 · 棋钟暂停";
  if (result) {
    const reason = result.reason;
    if (reason === "void") return "对局作废";
    if (result.winner === null)
      return reason === "agreement" ||
        reason === "limit" ||
        reason === "insufficient" ||
        reason === "unchanged"
        ? "和棋"
        : "对局结束";
    const winner = result.winner === props.view.red ? "红方胜" : "黑方胜";
    return reason === "checkmate"
      ? `将死 · ${winner}`
      : reason === "stalemate"
        ? `困毙 · ${winner}`
        : winner;
  }
  if (!mine.value) return check ? "公开观战 · 将军" : "公开观战";
  if (locked.value) return "等待同步";
  if (confirm.value) return `确认${title[confirm.value.type]}？`;
  if (check) return "将军";
  if (from.value) return "请选择落点";
  if (props.view.ruling?.type === "change") return "待变着";
  return mine.value === turn ? "轮到你了，请选棋子" : "等待对方走棋";
});
const controls = ["requestUndo", "offerDraw", "resign"] as const;
const title = {
  requestUndo: "悔棋",
  offerDraw: "求和",
  resign: "认输",
  move: "落子",
  reply: "答复",
};
function piece(i: number) {
  const p = props.view.board[i];
  return p ? text[p.color][p.kind] : "";
}
function clock(side: Color) {
  const value = seconds(side);
  if (value === null || !Number.isFinite(value)) return "–:–";
  const n = Math.max(0, Math.ceil(value));
  return [Math.floor(n / 60), n % 60].map((x) => String(x).padStart(2, "0")).join(":");
}
function clearSelection() {
  from.value = "";
  confirm.value = undefined;
}
watch(
  [() => props.view.gameId, () => props.view.line.length, () => props.view.turn],
  () => {
    clearSelection();
    sent.value = undefined;
  },
  { flush: "sync" },
);
watch(
  [
    () => props.view.seat,
    () => props.view.red,
    () => last.value?.from,
    () => last.value?.to,
    locked,
    () => !!from.value && !origins.value.has(from.value),
  ],
  clearSelection,
  { flush: "sync" },
);
watch(
  [() => props.view.seat, () => props.view.pending?.id, () => props.view.busy, offline],
  () => {
    // 申请到达或过期只撤销旧确认，同一手仍获授权的选点可以继续走。
    confirm.value = undefined;
    // 旁观投影不含请求。暂时失去本人帧时，不能把请求字段消失当成提交成功。
    const order = sent.value;
    if (
      order &&
      props.view.seat === order.seat &&
      !props.view.busy &&
      !offline.value &&
      order.pending !== props.view.pending?.id
    )
      sent.value = undefined;
  },
  { flush: "sync" },
);

const motion = ref<{
  to: string;
  offset: Record<string, string>;
  captured: ChessView["board"][number];
}>();
watch(
  () => props.view,
  (next, prev) => {
    if (
      next.gameId !== prev.gameId ||
      next.seat !== prev.seat ||
      next.red !== prev.red ||
      next.busy ||
      offline.value ||
      next.ruling?.type === "review"
    ) {
      motion.value = undefined;
      clearSelection();
      return;
    }
    if (next.line.length === prev.line.length) return;
    motion.value = undefined;
    if (
      next.line.length !== prev.line.length + 1 ||
      prev.busy ||
      (prev.seat !== undefined && prev.seats?.[prev.seat]?.offline) ||
      (typeof document !== "undefined" && document.hidden)
    )
      return;
    const move = next.line.at(-1);
    const start = board.value.findIndex((s) => s.label === move?.from);
    const end = board.value.findIndex((s) => s.label === move?.to);
    const origin = board.value[start],
      dest = board.value[end];
    if (!move || !origin || !dest) return;
    const old = prev.board[origin.index],
      moved = next.board[dest.index];
    if (
      !old ||
      !moved ||
      old.kind !== moved.kind ||
      old.color !== moved.color ||
      next.board[origin.index]
    )
      return;
    motion.value = {
      to: move.to,
      captured: prev.board[dest.index] ?? null,
      offset: {
        "--xv-dx": `${((start % 9) - (end % 9)) * 100}%`,
        "--xv-dy": `${(Math.floor(start / 9) - Math.floor(end / 9)) * 100}%`,
      },
    };
  },
);
function submit(a: ChessAction) {
  if (locked.value || props.view.seat === undefined) return;
  if (a.type === "move") {
    if (!legal.value.some((m) => m.from === a.from && m.to === a.to)) return;
  } else if (a.type === "reply") {
    if (
      !replyTime.value ||
      props.view.pending?.id !== a.requestId ||
      props.view.pending?.by === mine.value
    )
      return;
  } else if (!props.allowed.includes(a.type)) return;
  const id = Symbol();
  const seat = props.view.seat;
  sent.value = { id, seat, pending: props.view.pending?.id };
  from.value = "";
  confirm.value = undefined;
  emit("submit", a, () => {
    if (sent.value?.id === id && props.view.seat === seat && !offline.value && !stopped.value)
      sent.value = undefined;
  });
}
function tap(label: string) {
  if (locked.value || confirm.value) return;
  if (target(label)) {
    submit({ type: "move", from: from.value, to: label });
    return;
  }
  if (!origins.value.has(label)) return;
  from.value = from.value === label ? "" : label;
  emit("select");
}
</script>
<template>
<section class="surface xv2" aria-label="中国象棋">
<div class="xv-stage">
  <TableTools game="X1" :game-id="view.gameId" :player="!!mine" :urgent="urgent"
    v-bind="{scope:view.preferenceKey}" :seat="view.seat" />
  <div class="x-clocks">
    <div v-for="(c,i) in colors" :key="c" class="xv-player"
      :class="[i===0?'xv-top':'xv-bottom', {current:active(c),'xv-red':c==='red','xv-low':urgent&&active(c)}]">
      <TableSeat :seat="seatOf(c)" :label="mine===c?`${sideName[c]} · 我`:sideName[c]" :active="active(c)"
        :seconds="seconds(c)" :player="view.seats?.[seatOf(c)]" :duration="view.duration" />
      <time>{{clock(c)}}</time>
    </div>
  </div>
  <section class="x-table">
    <div class="xv-board">
      <XiangqiWood :prefix="prefix" />
      <section class="x-grid" aria-label="棋盘">
        <button type="button" v-for="s in board" :key="s.label"
          :class="[view.board[s.index]?.color,{target:target(s.label),origin:from===s.label,
          'xv-start':last?.from===s.label,'xv-end':last?.to===s.label,'xv-eat':target(s.label)&&view.board[s.index],
          'xv-arrival':motion?.to===s.label,'xv-check':view.check && view.board[s.index]?.kind==='K' && view.board[s.index]?.color===view.turn}]"
          :aria-label="`${s.label} ${piece(s.index)||'空位'}`" :aria-pressed="from===s.label"
          :disabled="!!confirm||(!origins.has(s.label)&&!target(s.label))" @click="tap(s.label)" @keydown.esc="clearSelection">
          <svg v-if="motion?.to===s.label && motion.captured" class="xv-fade" :class="motion.captured.color" aria-hidden="true" viewBox="0 0 100 100">
            <use :href="`#${prefix}${text[motion.captured.color][motion.captured.kind]}`"/>
          </svg>
          <span v-if="view.board[s.index]" class="xv-man" :style="motion?.to===s.label?motion.offset:undefined"
            @animationend.self="motion=undefined" aria-hidden="true">
            <svg aria-hidden="true" viewBox="0 0 100 100"><use :href="`#${prefix}${piece(s.index)}`"/></svg>
          </span>
        </button>
      </section>
    </div>
    <div class="x-panel">
      <div class="xv-message">
        <small>{{view.line.length}} 手<template v-if="last">　{{last.from}} → {{last.to}}</template></small>
        <p role="status" :class="{'xv-alert':view.check||review}">{{status}}</p>
      </div>
      <div class="moves" v-if="!locked">
        <template v-if="confirm"><button type="button" @click="confirm=undefined">取消</button><button class="xv-yes" type="button" @click="submit(confirm)">确认{{title[confirm.type]}}</button></template>
        <template v-else-if="view.pending&&replyTime">
          <span>{{view.pending.kind==='draw'?'对方求和':'对方申请悔棋'}} · {{replyTime}} 秒</span>
          <button v-for="accept in [false,true]" :key="String(accept)" type="button" :class="{'xv-yes':accept}" @click="submit({type:'reply',requestId:view.pending.id,accept})">{{accept?'同意':'拒绝'}}</button>
          <button v-if="allowed.includes('resign')" type="button" @click="confirm={type:'resign'}">认输</button>
        </template>
        <template v-else><button v-for="op in controls" :disabled="!allowed.includes(op)" :key="op" type="button" @click="confirm={type:op}">{{title[op]}}</button></template>
      </div>
    </div>
  </section>
</div>
</section>
</template>

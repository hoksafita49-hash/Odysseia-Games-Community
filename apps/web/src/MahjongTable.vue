<script setup lang="ts">
import { computed, inject, provide, ref, watch } from "vue";
import MahjongCounter from "./MahjongCounter.vue";
import MahjongPulse from "./MahjongPulse.vue";
import type { MahjongCue } from "./mahjong-action.js";
import SichuanFlow from "./SichuanFlow.vue";
import { useSound } from "./sound.js";
import TableSeat from "./TableSeat.vue";
import TableTools from "./TableTools.vue";
import TileFace from "./TileFace.vue";
import {
  exchangeable,
  faceOf,
  type MAction,
  type MahjongView,
  mahjongResponses,
  optionKey,
  suitOf,
  suits,
  tileName,
} from "./table-views.js";
import { tableSoundKey } from "./table-visual.js";
import "./tables.css";

const props = defineProps<{ view: MahjongView; entryWin?: MahjongCue | null }>();
const emit = defineEmits<{
  submit: [
    intent: { gameId: string; expectedVersion: number; action: MAction },
    onRejected: () => void,
  ];
  select: [];
}>();
const sound = inject(tableSoundKey, null) ?? (typeof window === "undefined" ? null : useSound());
if (sound) provide(tableSoundKey, sound);
const ids = ref<number[]>([]);
const picked = ref<string>();
const sent = ref<symbol | "sync">();
const rejected = ref(false);
// 只保留公开窗口标识。旧投影到达时整桌等待同步，不回放或缓存上一个人的牌。
const latest = ref<Pick<MahjongView, "gameId" | "version" | "variant" | "stage">>();
const windowFields = [
  () => props.view.gameId,
  () => props.view.version,
  () => props.view.variant,
  () => props.view.stage,
] as const;
watch(
  windowFields,
  ([gameId, version, variant, stage]) => {
    if (!gameId || !Number.isSafeInteger(version) || version < 1) return;
    const seen = latest.value;
    if (seen?.gameId === gameId && (seen.variant !== variant || version <= seen.version)) return;
    latest.value = { gameId, version, variant, stage };
    sent.value = undefined;
  },
  { immediate: true, flush: "sync" },
);
const stale = computed(() => {
  const seen = latest.value;
  const { gameId, variant, version, stage } = props.view;
  return (
    !seen ||
    seen.gameId !== gameId ||
    seen.variant !== variant ||
    seen.version !== version ||
    seen.stage !== stage
  );
});
const mine = computed(() => (stale.value ? null : props.view.mine));
// 只重排副本，同面保留原相对顺序。摸牌只认本次摸打投影指定的实体，吃碰后不猜末张。
const rack = computed(() => {
  const { variant, viewerSeat, missing, stage, actor } = props.view;
  const hand = mine.value?.hand.concealed ?? [];
  const tile = mine.value?.drawn;
  const drawn =
    stage === "turn" && actor === viewerSeat && tile != null && hand.includes(tile) ? tile : null;
  const suit =
    variant === "四川麻将" && viewerSeat !== undefined ? missing?.[viewerSeat] : undefined;
  const tiles = hand.filter((t) => t !== drawn);
  tiles.sort(
    (a, b) => Number(suitOf(a) === suit) - Number(suitOf(b) === suit) || faceOf(a) - faceOf(b),
  );
  const missingStart = tiles.find((t) => suitOf(t) === suit);
  if (drawn !== null) tiles.push(drawn);
  return { tiles, drawn, missingStart };
});
// 使用本人绝对席号，不能由当前行动者或画面下方的默认位置推定身份。
const offline = computed(() => {
  const { viewerSeat, seats } = props.view;
  return viewerSeat !== undefined && seats?.[viewerSeat]?.offline === true;
});
const locked = computed(() => mine.value?.locked !== undefined && mine.value.locked !== null);
const eligible = computed(
  () =>
    !!mine.value &&
    !offline.value &&
    !locked.value &&
    props.view.seconds !== null &&
    props.view.seconds > 0 &&
    props.view.stage !== "end",
);
// 临时弹窗只阻止点按，关闭后仍沿用本窗当前有效的选择。
const selectable = computed(() => eligible.value && !sent.value);
const enabled = computed(() => selectable.value && !props.view.busy);
// 失去本人视图、离线、已锁定或到时，旧回执不再有权释放同窗请求。
watch(
  [eligible, stale, () => !!props.view.mine, offline] as const,
  ([ok, oldFrame, hasSeat, disconnected]) => {
    // 旧帧只暂时隐藏操作。仍有本人权限时，保留原请求对应的拒绝通道。
    if (!ok && (!oldFrame || !hasSeat || disconnected)) {
      if (sent.value) sent.value = "sync";
      rejected.value = false;
    }
  },
  { flush: "sync" },
);
const exchange = computed(
  () => props.view.variant === "四川麻将" && props.view.stage === "exchange",
);
// 换账号或切座时丢弃旧选择，并让旧回调失效。权限切换不等于明确拒绝。
watch(
  [() => props.view.viewerSeat, () => props.view.preferenceKey],
  () => {
    if (sent.value) sent.value = "sync";
    picked.value = undefined;
    ids.value = [];
    rejected.value = false;
  },
  { flush: "sync" },
);
// 同窗投影的实体顺序变化不影响选择，具体动作是否仍获准在下方单独校验。
watch(
  [
    ...windowFields,
    () => props.view.actor,
    () => props.view.offer?.source,
    () => props.view.offer?.kind,
    () => props.view.offer?.face,
    () => !!mine.value,
  ],
  () => {
    ids.value = [];
    picked.value = undefined;
    rejected.value = false;
  },
  { flush: "sync" },
);
const responses = computed(() => mahjongResponses(props.view));
const options = computed<MAction[]>(() => {
  const m = mine.value;
  if (!selectable.value || !m) return [];
  if (exchange.value)
    return ids.value.length === 3 && ids.value.every((id) => m.hand.concealed.includes(id))
      ? [{ kind: "swap", tiles: ids.value.slice() }]
      : [];
  if (props.view.stage === "declare")
    return (m.suits ?? []).map((suit) => ({ kind: "missing", suit }));
  if (props.view.stage === "response") return distinctClaims(responses.value, m.hand.concealed);
  return (m.actions ?? []).filter(
    (a) => a.kind !== "respond" && (!("tile" in a) || m.hand.concealed.includes(a.tile)),
  );
});
// 同窗来牌固定，用动作和两张手牌的面码区分效果。只取投影中的完整动作，
// 同面优先用手牌靠右的实体，避免响应列表重排时改变高亮或确认对象。
function distinctClaims(moves: MAction[], hand: readonly number[]) {
  const groups = new Map<string, { index: number; rank: number }>();
  const result: MAction[] = [];
  for (const a of moves) {
    if (a.kind !== "respond" || (a.choice.kind !== "chi" && a.choice.kind !== "pong")) {
      result.push(a);
      continue;
    }
    const { kind, tiles } = a.choice;
    const [x, y] = tiles;
    if (x === undefined || y === undefined) continue;
    const i = hand.indexOf(x);
    const j = hand.indexOf(y);
    const key = `${kind}:${orderedFaces(tiles).join(",")}`;
    const rank =
      picked.value === optionKey(a) ? Infinity : Math.max(i, j) * hand.length + Math.min(i, j);
    const previous = groups.get(key);
    if (previous && previous.rank >= rank) continue;
    const index = previous?.index ?? result.length;
    result[index] = a;
    groups.set(key, { index, rank });
  }
  return result;
}
function orderedFaces(tiles: readonly number[]) {
  return tiles.map(faceOf).sort((a, b) => a - b);
}
function isChi(a: MAction) {
  return a.kind === "respond" && a.choice.kind === "chi";
}
function chiOrder(a: MAction) {
  return a.kind === "respond" && a.choice.kind === "chi"
    ? Math.min(...a.choice.tiles.map(faceOf))
    : Number.MAX_SAFE_INTEGER;
}
const buttons = computed(() =>
  options.value
    .filter((a) => a.kind !== "discard" && a.kind !== "swap")
    .sort((a, b) => chiOrder(a) - chiOrder(b)),
);
const runCount = computed(() => buttons.value.filter(isChi).length);
const current = computed(() =>
  exchange.value ? options.value[0] : options.value.find((a) => optionKey(a) === picked.value),
);
// 同窗秒数刷新可能替换全部对象。只按动作字段保留选择，提交仍取当前投影。
watch(
  [selectable, current, () => mine.value?.hand.concealed],
  () => {
    if (!selectable.value || !current.value) picked.value = undefined;
    if (!selectable.value || ids.value.some((id) => !mine.value?.hand.concealed.includes(id)))
      ids.value = [];
  },
  { flush: "sync" },
);

const highlighted = computed(() => {
  const a = current.value;
  if (!a) return [];
  if (a.kind === "respond" && "tiles" in a.choice) return a.choice.tiles;
  if ("tile" in a) return [a.tile];
  return [];
});
const offered = computed(() => {
  const { stage, offer } = props.view;
  return stage === "response" && offer
    ? `${offer.source + 1} 号${offer.kind === "rob" ? "补杠" : "打出"} ${tileName(offer.face)}`
    : "";
});
function seatInfo(seat: number) {
  const v = props.view;
  if (v.variant !== "四川麻将") return "";
  const batch = v.batches?.findIndex((b) => b.wins.some((w) => w.seat === seat)) ?? -1;
  const suit = v.missing?.[seat];
  return [suit === undefined ? "" : "缺" + suits[suit], batch < 0 ? "" : `第 ${batch + 1} 批胡`]
    .filter(Boolean)
    .join(" · ");
}
// 候选只取本人的两个实体和公开来牌。仅排序预览，选择和确认仍引用原动作。
function runPreview(a: MAction) {
  const offer = props.view.offer;
  if (a.kind !== "respond" || a.choice.kind !== "chi" || offer?.kind !== "discard") return [];
  return [...a.choice.tiles.map(faceOf), offer.face].sort((x, y) => x - y);
}
function groupName(a: MAction) {
  const name = caption(a);
  if (a.kind === "respond") return name;
  const same = buttons.value.filter((b) => caption(b) === name);
  return same.length <= 1 ? name : `${name} ${same.indexOf(a) + 1}`;
}
const status = computed(() => {
  if (stale.value) return "等待同步";
  const v = props.view;
  if (v.stage === "end") {
    const wins = v.variant === "大众麻将" ? v.result?.winners : undefined;
    if (!wins?.length) return "对局结束";
    return (
      (wins.length === 2 ? "一炮双响" : "胡牌") + " · " + wins.map((i) => i + 1 + " 号").join("、")
    );
  }
  if (!v.mine && offered.value) return offered.value;
  if (!v.mine) return "仅查看公开牌桌";
  if (offline.value) return "已离线，等待重连";
  if (locked.value) return "已锁定，等待统一揭晓";
  if (!enabled.value) return "等待同步";
  if (rejected.value && (exchange.value || options.value.length)) return "操作未获接受，请重新选择";
  if (exchange.value) return "换三张 · 同门 " + ids.value.length + " / 3";
  if (v.stage === "declare") return "请选择定缺花色";
  if (offered.value) return offered.value;
  return options.value.length ? "请选择操作" : "等待其他玩家";
});
function discard(tile: number) {
  return options.value.find((a) => a.kind === "discard" && a.tile === tile);
}
// 本人提示只读当前可操作投影。吃碰后没有摸牌，不把手牌末张当作新牌。
const guide = computed(() => {
  const v = props.view;
  const m = mine.value;
  if (v.variant !== "大众麻将" || !enabled.value || !m || rejected.value) return "";
  if (v.stage === "response" && v.offer) {
    if (runCount.value > 1) return `${runCount.value} 种吃法可选`;
    return buttons.value.length > 1 ? "确认后锁定" : "";
  }
  if (v.stage !== "turn" || v.actor !== v.viewerSeat) return "";
  const action = current.value;
  if (action?.kind === "discard") return `已选${tileName(faceOf(action.tile))} · 再点取消`;
  if (action || !options.value.some((a) => a.kind === "discard")) return "";
  return rack.value.drawn !== null
    ? `摸到${tileName(faceOf(rack.value.drawn))} · 选牌后确认`
    : "选一张手牌后确认";
});
function canPick(tile: number) {
  if (!enabled.value || !mine.value) return false;
  return exchange.value
    ? exchangeable(mine.value.hand.concealed, ids.value, tile)
    : !!discard(tile);
}
function select(a: MAction) {
  if (!enabled.value || !options.value.includes(a)) return;
  rejected.value = false;
  const key = optionKey(a);
  picked.value = picked.value === key ? undefined : key;
  emit("select");
}
function pickTile(tile: number) {
  if (!canPick(tile)) return;
  if (exchange.value) {
    rejected.value = false;
    ids.value = ids.value.includes(tile)
      ? ids.value.filter((x) => x !== tile)
      : [...ids.value, tile];
    emit("select");
    return;
  }
  const a = discard(tile);
  if (a) select(a);
}
function caption(a: MAction) {
  if (a.kind === "missing") return "缺" + suits[a.suit];
  if (a.kind === "swap") return "换牌";
  if (a.kind === "respond") {
    const c = a.choice;
    const name = { chi: "吃", pong: "碰", win: "胡", pass: "过", openKong: "杠" }[c.kind];
    return c.kind === "chi" ? `${name} ${orderedFaces(c.tiles).map(tileName).join(" ")}` : name;
  }
  if (a.kind === "self") return "自摸";
  return (
    { addedKong: "补杠", concealedKong: "暗杠", discard: "打" }[a.kind] + tileName(faceOf(a.tile))
  );
}
function submit() {
  const a = current.value;
  if (!enabled.value || !a) return;
  const attempt = Symbol();
  sent.value = attempt;
  // 第二个参数只供父层在本次请求明确被拒时调用，不随意图发送。
  emit(
    "submit",
    { gameId: props.view.gameId, expectedVersion: props.view.version, action: a },
    () => {
      if (sent.value !== attempt) return;
      sent.value = undefined;
      rejected.value = true;
    },
  );
}

const sichuan = computed(() => props.view.variant === "四川麻将");
const perspective = computed(() => props.view.viewerSeat ?? 0);
const session = computed(() =>
  JSON.stringify([
    props.view.gameId,
    props.view.variant,
    props.view.preferenceKey,
    props.view.viewerSeat,
  ]),
);
function side(seat: number) {
  return (4 + seat - perspective.value) % 4;
}
const freshWindow = ref(false);
// 仅相邻权威窗口反馈。重建初帧、跨局和切换视角均不追播。
watch(
  [session, () => props.view.version, () => !!mine.value] as const,
  ([key, version], [prior, previous, wasPlayer]) => {
    freshWindow.value = key === prior && wasPlayer && version === previous + 1 && !!mine.value;
    if (!freshWindow.value || !sound || !mine.value) return;
    if (props.view.offer?.kind === "discard") sound.tone(370);
    else if (rack.value.drawn != null) sound.tone(510);
  },
);
function direction(seat: number) {
  const dealer = props.view.dealer;
  return dealer === undefined ? String(seat + 1) : "东南西北"[(seat + 4 - dealer) % 4];
}
// 只有公开领取记录与明副露能唯一对应时才标来源。暗杠和仅有 taken 的记录不反推。
function originLabel(seat: number, faces: readonly number[]) {
  const { variant, river, melds } = props.view;
  if (variant !== "大众麻将") return "";
  const matches = river.filter(
    (r) => r.takenBy === seat && r.taken !== false && faces.includes(r.face),
  );
  const row = matches[0];
  if (!row || matches.length !== 1 || row.seat === seat) return "";
  const groups = melds?.[seat]?.filter(
    (m) => m.kind !== "concealedKong" && m.faces.includes(row.face),
  );
  return groups?.length === 1 ? `·${direction(row.seat)}` : "";
}
// 四边只是余量的等分示意，牌背无实体编号或摸牌次序。
const table = computed(() => {
  if (stale.value) return [];
  const view = props.view;
  return view.counts.map((count, seat) => {
    const pos = side(seat);
    const wall = Math.max(0, Math.floor((view.remaining + 3 - pos) / 4));
    const river = view.river.flatMap((entry, index) =>
      entry.seat === seat && !entry.taken && entry.takenBy == null
        ? [{ index, face: entry.face }]
        : [],
    );
    const across = pos === 0 || pos === 2;
    const limit = across ? (river.length > 9 ? 12 : 9) : 8;
    const columns = Math.max(1, Math.min(limit, river.length));
    const rows = Math.max(1, Math.ceil(river.length / columns));
    const finished = view.batches?.some((b) => b.wins.some((w) => w.seat === seat));
    return { count, seat, pos, wall, river, columns, rows, finished };
  });
});
const quiet = computed(() => props.view.stage === "response" && !options.value.length);
const urgent = computed(
  () =>
    !!mine.value &&
    !quiet.value &&
    (props.view.stage === "response" ||
      props.view.stage === "exchange" ||
      props.view.stage === "declare" ||
      (props.view.seconds !== null && props.view.seconds <= 5)),
);
</script>
<template>
<section v-if="stale" class="surface m-table m-v2" aria-busy="true">
  <p role="status">等待同步</p>
</section>
<section v-else class="surface m-table m-v2" :class="{'m-sichuan':sichuan, 'mj-fresh':freshWindow, 'mj-won':view.stage==='end' && view.result?.winners.length}"
  :data-stage="view.stage" :aria-label="view.variant">
  <div class="mj-rim" aria-hidden="true"></div>
  <MahjongPulse :key="session" :view="view" :entry-win="entryWin ?? null" />
  <div class="m-river">
    <div class="mj-plane" aria-hidden="true">
      <div v-for="{seat,pos,wall} in table" :key="seat" :class="'mj-pos-'+pos">
        <div v-if="pos!==0 || !mine" class="mj-wall">
          <span v-for="n in Math.ceil(wall/2)" :key="n" class="mj-back" :class="{'mj-double':n*2<=wall}"></span>
        </div>
      </div>
    </div>
    <div v-for="{seat,pos,count,wall,river,columns,rows,finished} in table" :key="session+seat"
      :class="['m-seat','side-'+seat,'mj-pos-'+pos,{current:view.actor===seat}]">
      <div class="mj-profile" :class="{'mj-dealer':view.dealer===seat}">
        <TableSeat :seat="seat" :player="view.seats?.[seat]" :duration="view.duration"
          :active="view.actor===seat" :seconds="!quiet && view.actor===seat ? view.seconds : null"
          :label="(view.dealer===seat?'庄 · ':'')+count+' 张'" />
        <small v-if="seatInfo(seat)" :class="{'mj-finished':finished}" :data-missing="view.missing?.[seat]">{{seatInfo(seat)}}</small>
      </div>
      <div class="discards mj-river-grid" :style="{'--mj-cols':columns,'--mj-rows':rows}" :class="{'mj-long':river.length>18, 'mj-dense':river.length>24}">
        <span v-for="{index,face} in river" :key="index"
          :class="{'mj-latest':index===view.river.length-1 && view.offer?.kind==='discard',
            'mj-claimed':index===view.river.length-1 && current && isChi(current) && view.offer?.source===seat && view.offer.face===face}">
          <TileFace :face="face"/>
        </span>
      </div>
      <div class="mj-edge-row">
        <div v-if="pos!==0 || !mine" class="mj-rack" aria-hidden="true">
          <span v-for="n in count" :key="n" class="mj-back"></span>
        </div>
        <div v-else class="mj-wall" aria-hidden="true">
          <span v-for="n in Math.ceil(wall/2)" :key="n" class="mj-back" :class="{'mj-double':n*2<=wall}"></span>
        </div>
        <div v-if="view.melds?.[seat]?.length" class="mj-melds">
        <div class="discards" v-for="(m,n) in view.melds?.[seat]" :key="n">
          <template v-if="m.kind==='concealedKong'">
            <span>暗杠</span><i v-for="k in 4" :key="k" class="mj-back" aria-hidden="true"></i>
          </template>
          <template v-else>
            <span>{{m.kind==='chi'?'吃':m.kind==='pong'?'碰':'杠'}}{{originLabel(seat,m.faces)}}</span>
            <TileFace v-for="(face,j) in m.faces" :key="j" :face="face"/>
          </template>
        </div>
        </div>
      </div>
    </div>
    <div class="m-tray">
      <div class="mj-dial">
        <b v-for="{seat,pos} in table" :key="seat" :class="['mj-pos-'+pos,{lit:view.actor===seat}]">{{direction(seat)}}</b>
        <span v-if="quiet">·</span>
        <time v-else-if="view.seconds!==null">{{view.seconds}}<small> 秒</small></time>
        <span v-else>终</span>
      </div>
      <span class="mj-legend">{{view.variant}}</span>
      <span class="mj-remain">余 {{view.remaining}} 张</span>
    </div>
  </div>
  <SichuanFlow v-if="sichuan" :key="session" :view="view" :selected="ids" :initial-win="!!entryWin"/>
  <TableTools :game="sichuan?'M2':'M1'" :game-id="view.gameId" :player="!!mine" :urgent="urgent"
    :preference-key="view.preferenceKey" :seat="view.viewerSeat">
    <MahjongCounter v-if="mine" :key="session" :view="view"/>
  </TableTools>
<section class="m-area" aria-label="操作">
<details :key="session" v-if="mine?.sent?.length&&mine.received?.length" class="m-exchange">
<summary>仅你可见 · 换牌记录</summary>
<p>给{{view.direction===1?'下家':view.direction===2?'对家':view.direction===3?'上家':'其他玩家'}} · {{mine.sent.map(t=>tileName(faceOf(t))).join('、')}}</p>
<p>收到 · {{mine.received.map(t=>tileName(faceOf(t))).join('、')}}</p></details>
<div class="m-bar">
<p :class="{'mj-rejected':rejected}">
  <span role="status">{{status}}<small v-if="mine?.passed"> · 过胡限制中</small></span>
  <span v-if="guide" class="mj-guide" aria-live="polite">{{guide}}</span>
</p>
<div v-if="enabled&&(buttons.length||options.length||exchange)" class="moves"
  :class="{'m-choices':runCount>0,'mj-many':buttons.length>5}"
  :style="runCount>1?{'--mj-runs':runCount}:undefined">
<template v-for="a in buttons" :key="optionKey(a)">
  <span v-if="isChi(a)" class="mj-run">
    <button class="m-chi" data-move="chi" type="button" :aria-pressed="current===a" @click="select(a)">{{groupName(a)}}</button>
    <span v-if="runCount>1 && buttons.length<=5 && view.offer?.kind==='discard'" class="mj-run-art" aria-hidden="true">
      <TileFace v-for="(face,j) in runPreview(a)" :key="j" :face="face" :class="{'mj-incoming':face===view.offer?.face}"/>
    </span>
  </span>
  <button v-else :data-suit="a.kind==='missing'?a.suit:undefined" :data-move="a.kind==='respond'?a.choice.kind:a.kind" type="button" :aria-pressed="current===a" @click="select(a)">{{groupName(a)}}</button>
</template>
<button v-if="exchange" type="button" :disabled="!ids.length" @click="ids=[]">重选</button>
<button type="button" :disabled="!current" @click="submit">{{current?`确认${caption(current)}`:'确认'}}</button>
</div></div>
<div class="m-hand" v-if="mine">
<button v-for="(t,i) in rack.tiles" :key="t" type="button" :disabled="!canPick(t)"
  :class="{marked:highlighted.includes(t), 'mj-drawn':rack.drawn===t, 'mj-missing-start':i>0 && rack.missingStart===t}"
  :aria-pressed="ids.includes(t)||highlighted.includes(t)" :aria-label="(i+1)+' · '+tileName(faceOf(t))"
  :title="rack.drawn===t?'新摸牌':undefined" @click="pickTile(t)"><TileFace :face="faceOf(t)"/></button>
</div>
</section>
</section>
</template>

<style src="./mahjong-v2.css"></style>
<style src="./sichuan-v2.css"></style>
<style src="./landscape/terrace.css"></style>

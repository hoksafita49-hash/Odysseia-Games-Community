<script setup lang="ts">
import { computed, defineAsyncComponent, provide, ref, watch } from "vue";

const DoudizhuTable = defineAsyncComponent(() => import("../src/DoudizhuTable.vue"));

import { useSound } from "../src/sound.js";
import type { DAction, DView } from "../src/table-views.js";
import { tableSoundKey } from "../src/table-visual.js";
import { projectionSample } from "./public-samples.js";
import { advanceD, chessFrame, exchangePair, opening, snapshotSeats } from "./visual-traces.js";

const sound = useSound();
provide(tableSoundKey, sound);
const { tone } = sound;
const params = new URLSearchParams(location.search);
const clean = params.get("clean") === "1";
const preferenceKey = params.get("profile") === "b" ? "preview-b" : "preview-a";
const seats = (n: number) => snapshotSeats(n, params.get("names"));
const scenarios = [
  "叫地主",
  "抢地主",
  "暗加倍",
  "已锁定",
  "首出",
  "跟牌",
  "农民手牌",
  "记录缺失",
  "发牌回放",
  "出牌回放",
  "炸弹回放",
  "火箭回放",
  "春天回放",
  "飞机回放",
  "已截止",
  "观战",
  "终局",
  "红方行棋",
  "将军",
  "将死",
  "协议和",
  "走子回放",
  "吃子回放",
  "黑方视角",
  "观棋",
  "待裁停钟",
  "悔棋请求",
  "申请到时",
  "大众打牌",
  "胡牌",
  "胡牌已锁",
  "抢杠",
  "换三张",
  "换牌回放",
  "大众牌河",
  "大众缺记录",
  "四川缺记录",
  "换牌已锁",
  "定缺",
  "已定缺",
  "四川打牌",
  "麻将观战",
  "同面吃牌",
  "三种吃法",
  "同面碰牌",
  "补杠观战",
  "一炮双响",
  "血战继续",
  "血战终局",
  "血战在席",
] as const;
const scene = ref<string>(scenarios.find((s) => s === params.get("scene")) ?? "首出");
// 回放键只切换预置快照；提交始终只展示本地意图，不模拟服务端确认。
const advanced = ref(false);
function advance() {
  if (advanced.value || result.value) return;
  advanced.value = true;
  tone(370);
}
const result = ref("");
const nonce = ref(1);
function reset() {
  advanced.value = false;
  result.value = "";
  nonce.value++;
}
watch(scene, reset);
const cards = [53, 52, 50, 49, 44, 41, 40, 37, 32, 31, 25, 22, 21, 20, 16, 12, 10, 8, 4, 0];
const d = computed<DView>(() => {
  const s = scene.value;
  const phase =
    s === "叫地主"
      ? "call"
      : s === "抢地主"
        ? "rob"
        : s === "暗加倍" || s === "已锁定"
          ? "double"
          : s === "终局"
            ? "finished"
            : "play";
  const bid = phase === "call" || phase === "rob";
  const finish = phase === "finished";
  const follow = s === "跟牌";
  const farmer = s === "农民手牌";
  const snapshot: DView = {
    seats: seats(3),
    preferenceKey,
    duration: phase === "play" ? 20 : 8,
    ...(s === "观战" || finish ? {} : { viewerSeat: farmer ? 1 : 0 }),
    ...(s === "记录缺失" || bid || finish ? {} : { played: follow ? [0, 5] : [] }),
    gameId: `demo-${s}`,
    seconds: finish ? null : s === "已截止" ? 0 : phase === "play" ? 20 : 8,
    busy: !!result.value,
    version: nonce.value,
    phase,
    actor: finish || phase === "double" ? null : 0,
    landlord: bid ? null : 0,
    bottom: bid ? null : cards.slice(0, 3),
    counts: [bid ? 17 : finish ? 0 : follow ? 19 : 20, 17, follow ? 16 : 17],
    table: follow ? { seat: 2, cards: [5] } : null,
    multipliers: bid
      ? []
      : phase === "double"
        ? [1, 2].map((farmer) => ({ farmer, raw: 1, capped: 1 }))
        : [
            { farmer: 1, raw: 4, capped: 4 },
            { farmer: 2, raw: 2, capped: 2 },
          ],
    self:
      s === "观战" || finish
        ? null
        : {
            seat: farmer ? 1 : 0,
            hand: farmer
              ? [51, 48, 47, 45, 42, 38, 34, 30, 26, 23, 19, 18, 14, 11, 7, 2, 1]
              : bid
                ? cards.slice(3)
                : follow
                  ? cards.slice(0, -1)
                  : cards,
            choice: s === "已锁定" ? false : null,
          },
  };
  return advanceD(snapshot, s, advanced.value);
});
function submitD({ action }: { action: DAction }) {
  result.value =
    action.type === "play"
      ? `已选 ${action.cards.length} 张`
      : action.type === "pass"
        ? "不出"
        : action.type === "double"
          ? "已锁定，等待统一揭晓"
          : action.type === "call"
            ? action.yes
              ? "叫地主"
              : "不叫"
            : action.yes
              ? "抢地主"
              : "不抢";
  tone(510);
}

import type { ChessAction, ChessView } from "../src/table-views.js";

const XiangqiTable = defineAsyncComponent(() => import("../src/XiangqiTable.vue"));

const chess = computed<ChessView>(() => {
  const capture = scene.value === "吃子回放";
  const moved = advanced.value && (capture || scene.value === "走子回放");
  const pieces = "RHEAKAEHR........." + ".C.....C." + "P.P.P.P.P" + ".........";
  const review = scene.value === "待裁停钟";
  const request = scene.value === "悔棋请求" || scene.value === "申请到时";
  const board: ChessView["board"] = Array.from({ length: 90 }, (_, pos) => {
    // 非等周期第 23 手，红车 a0→h4、黑炮 h7→h5。申请局首手 b2→e2。
    if ((review && (pos === 0 || pos === 70)) || (request && pos === 19)) return null;
    const src = capture ? 25 : 19;
    const dst = capture ? 88 : 22;
    if (moved && pos === src) return null;
    const i =
      moved && pos === dst
        ? src
        : review
          ? pos === 43
            ? 0
            : pos === 52
              ? 70
              : pos
          : request && pos === 22
            ? 19
            : pos;
    const kind = pieces[i < 45 ? i : 89 - i];
    if (
      kind === "K" ||
      kind === "A" ||
      kind === "E" ||
      kind === "H" ||
      kind === "R" ||
      kind === "C" ||
      kind === "P"
    )
      return { kind, color: i < 45 ? "red" : "black" };
    return null;
  });
  const frame = chessFrame(scene.value, board, seats(2), !!result.value);
  if (frame) return frame;
  const spectator = scene.value === "观棋";
  return {
    gameId: `chess-${scene.value}`,
    seats: seats(2),
    duration: 600,
    preferenceKey,
    busy: !!result.value,
    seconds: review ? null : request ? (scene.value === "申请到时" ? 589 : 599) : 600,
    turn: moved || review || request ? "black" : "red",
    red: review ? 1 : 0,
    now: moved ? 1000 : request ? (scene.value === "申请到时" ? 12000 : 2000) : 0,
    ruling: review ? { type: "review" } : null,
    board,
    line:
      moved && capture
        ? [{ from: "h2", to: "h9" }]
        : moved || request
          ? [{ from: "b2", to: "e2" }]
          : [],
    result: null,
    check: false,
    clocks: moved
      ? { red: 604000, black: 600000 }
      : review
        ? { red: 648000, black: 644000 }
        : request
          ? { red: 604000, black: scene.value === "申请到时" ? 589000 : 599000 }
          : { red: 600000, black: 600000 },
    ...(spectator
      ? {}
      : {
          seat: request || review || scene.value === "黑方视角" ? 1 : 0,
          legal: request
            ? [{ from: "h9", to: "g7" }]
            : review
              ? []
              : moved || scene.value === "黑方视角"
                ? []
                : opening,
          pending: request ? { kind: "undo", by: "red", id: 3, expires: 12000 } : null,
        }),
  };
});
function submitChess(a: ChessAction) {
  result.value =
    a.type === "move"
      ? `${a.from} → ${a.to}`
      : a.type === "reply"
        ? a.accept
          ? "已同意"
          : "已拒绝"
        : "已选择认输";
  tone(390);
}

const MahjongTable = defineAsyncComponent(() => import("../src/MahjongTable.vue"));

import type { MAction, MahjongView } from "../src/table-views.js";

const mahjong = computed<MahjongView>(() => {
  const s = scene.value;
  const base = { seats: seats(4), preferenceKey, dealer: 0, melds: [[], [], [], []] };
  if (s === "换牌回放") return exchangePair(base, advanced.value, !!result.value);
  if (s === "血战终局" || s === "血战在席") {
    const end = s === "血战终局";
    const hand = [0, 4, 8, 12, 16, 20, 36, 40, 44, 48, 52, 88, 92, 96];
    return {
      ...base,
      variant: "四川麻将",
      gameId: "blood",
      direction: 1,
      missing: [2, 2, 0, 1],
      version: end ? 6 : 4,
      stage: end ? "end" : "turn",
      busy: !!result.value,
      actor: end ? null : 1,
      seconds: end ? null : 15,
      duration: 20,
      remaining: 54,
      offer: null,
      batches: end
        ? [
            { kind: "self", wins: [{ seat: 0 }] },
            { kind: "discard", wins: [{ seat: 2 }, { seat: 3 }] },
          ]
        : [{ kind: "self", wins: [{ seat: 0 }] }],
      river: end ? [{ seat: 1, face: 22, taken: false }] : [],
      counts: [14, end ? 13 : 14, 13, 13],
      viewerSeat: 1,
      mine: end
        ? null
        : {
            hand: { concealed: hand },
            drawn: 96,
            actions: [88, 92, 96].map((tile) => ({ kind: "discard" as const, tile })),
          },
    };
  }
  const extra = projectionSample(s, !!result.value);
  if (extra)
    return {
      ...base,
      ...extra,
      // public-samples 的具名判例均给出了完整弃牌史。仅对这些已知判例明确未被领取的记录。
      river: extra.river.map((entry) => ({ takenBy: null, ...entry })),
      ...(extra.mine ? { viewerSeat: s === "同面碰牌" ? 2 : s.includes("吃") ? 1 : 0 } : {}),
      ...(s === "血战继续" ? { batches: [{ kind: "self" as const, wins: [{ seat: 0 }] }] } : {}),
      duration: extra.stage === "declare" ? 10 : 6,
    };
  const sc = ["换三张", "换牌已锁", "四川打牌", "四川缺记录"].includes(s);
  const response = s === "胡牌" || s === "胡牌已锁" || s === "抢杠";
  const stage = s.startsWith("换") ? "exchange" : response ? "response" : "turn";
  const initial = stage === "exchange";
  const rob = s === "抢杠";
  const crowded = s === "大众牌河";
  const hand = response
    ? [0, 4, 8, 12, 16, 20, 36, 40, 44, 72, 73, 84, 92]
    : [0, 4, 8, 12, 16, 20, 36, 40, 44, 72, 76, 80, 88];
  if (!response) hand.push(sc ? 92 : 124);
  return {
    seats: base.seats,
    preferenceKey,
    dealer: rob ? 2 : 0,
    duration: response ? 6 : 20,
    ...(s === "麻将观战" ? {} : { viewerSeat: 0 }),
    ...(sc && !initial ? { direction: 1 as const, missing: [0, 1, 1, 2] as const } : {}),
    ...(s.endsWith("缺记录")
      ? {}
      : rob
        ? { melds: [[], [], [], [{ kind: "pong" as const, faces: [22, 22, 22] }]] }
        : { melds: base.melds }),
    gameId: `demo-${s}`,
    variant: sc ? "四川麻将" : "大众麻将",
    version: nonce.value,
    busy: !!result.value,
    seconds: response ? 6 : initial ? 20 : 14,
    stage,
    actor: stage === "turn" ? 0 : null,
    remaining: initial ? 55 : sc ? 43 : crowded ? 3 : rob ? 79 : response ? 72 : 71,
    counts: [hand.length, 13, 13, rob ? 11 : 13],
    offer: response ? { kind: s === "抢杠" ? "rob" : "discard", source: 3, face: 22 } : null,
    river: initial
      ? []
      : rob
        ? [
            { seat: 2, face: 22, takenBy: 3 },
            { seat: 3, face: 27, takenBy: null },
            { seat: 0, face: 11, takenBy: null },
            { seat: 1, face: 11, takenBy: null },
            { seat: 2, face: 11, takenBy: null },
          ]
        : (crowded
            ? Array.from({ length: 80 }, (_, i) => (i * 13) % 34)
            : [1, 11, 15, 18, 16, 23, 2, 20, 19, 26, 9, response ? 22 : 21]
          ).map((face, i) => ({
            face,
            seat: i % 4,
            ...(sc ? { taken: false } : { takenBy: null }),
          })),
    mine:
      s === "麻将观战"
        ? null
        : {
            hand: { concealed: hand },
            drawn: stage === "turn" ? (hand.at(-1) ?? null) : null,
            locked: s === "换牌已锁" ? [0, 4, 8] : s === "胡牌已锁" ? { kind: "win" } : null,
            ...(stage === "response" && s !== "胡牌已锁"
              ? {
                  actions: [
                    { kind: "respond", choice: { kind: "pass" } },
                    { kind: "respond", choice: { kind: "win" } },
                  ],
                }
              : stage === "turn"
                ? {
                    actions: hand
                      .filter((id) => !sc || id < 36)
                      .map((tile) => ({ kind: "discard" as const, tile })),
                  }
                : {}),
          },
  };
});
function submitM({ action }: { action: MAction }) {
  if (action.kind === "respond" && action.choice.kind === "chi") {
    const hand = mahjong.value.mine?.hand.concealed ?? [];
    const positions = action.choice.tiles.map((t) => hand.indexOf(t) + 1);
    result.value = `已选第 ${positions.join("、")} 张`;
  } else {
    result.value = action.kind === "discard" ? "已选打牌" : "已提交，等待统一裁决";
  }
  tone(510);
}
const boardType = computed(() =>
  [
    "叫地主",
    "抢地主",
    "暗加倍",
    "已锁定",
    "首出",
    "跟牌",
    "农民手牌",
    "记录缺失",
    "发牌回放",
    "出牌回放",
    "炸弹回放",
    "火箭回放",
    "春天回放",
    "飞机回放",
    "已截止",
    "观战",
    "终局",
  ].includes(scene.value)
    ? "斗地主"
    : [
          "红方行棋",
          "将军",
          "将死",
          "协议和",
          "走子回放",
          "吃子回放",
          "黑方视角",
          "观棋",
          "待裁停钟",
          "悔棋请求",
          "申请到时",
        ].includes(scene.value)
      ? "中国象棋"
      : mahjong.value.variant,
);
</script>
<template>
<div class="lab" :class="{'lab-exchange':scene==='换牌回放'}">
<div v-if="!clean" class="lab-tools">
<label title="隔离样例 · 计时暂停">
<svg viewBox="0 0 24 24" aria-hidden="true" role="presentation"><path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z"/></svg>
<select v-model="scene" aria-label="场景"><option v-for="s in scenarios" :key="s">{{s}}</option></select>
</label>
</div>
<button v-if="scene.endsWith('回放') && !result" type="button" class="lab-advance" :aria-label="advanced ? '回放复位' : '回放下一帧'" @click="advanced ? reset() : advance()">{{advanced?'↶':'▶'}}</button>
<XiangqiTable v-if="boardType==='中国象棋'" :key="nonce" :view="chess" :allowed="['resign']" @select="tone(410)" @submit="submitChess"/>
<MahjongTable v-else-if="boardType!=='斗地主'" :key="nonce" :view="mahjong" @select="tone(440)" @submit="submitM"/>
<DoudizhuTable v-else :key="nonce" :view="d" @select="tone(430)" @submit="submitD"/>
<div v-if="result" class="lab-result"><small>样例意图</small><span role="status">{{result}}</span><button type="button" @click="reset">重置</button></div>
</div>
</template>
<style scoped>
.lab{height:100dvh;position:relative;display:flex;flex-direction:column;color:#fff8dd;background:#123e33;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)}
.lab-tools,.lab-advance,.lab-result{position:absolute;z-index:35;top:calc(3px + env(safe-area-inset-top));left:calc(3px + env(safe-area-inset-left));border-radius:14px;background:#09242bac;color:#fff6d7;box-shadow:inset 0 0 0 1px #fae3ab55}
.lab-tools label,.lab-advance,.lab-result button{display:grid;place-items:center;width:44px;height:44px;cursor:pointer}
.lab-tools svg{width:21px;fill:none;stroke:currentColor;stroke-width:1.6}
.lab-tools select{position:absolute;inset:0;opacity:0;cursor:pointer;width:100%;height:100%;font-size:16px}
.lab-tools:focus-within{outline:2px solid #fec}
.lab-advance{top:calc(49px + env(safe-area-inset-top))}
/* 换牌回放固定在记录与远端牌墙之间。窄屏改为独占一行，不侵入桌面。 */
.lab-exchange .lab-advance{top:calc(5px + env(safe-area-inset-top));left:calc(32% + 3px)}
.lab-exchange .lab-tools{top:calc(5px + env(safe-area-inset-top));left:calc(32% - 47px)}
@media (max-width:680px){
  .lab-exchange{padding-top:calc(54px + env(safe-area-inset-top))}
  .lab-exchange .lab-tools{left:calc(5px + env(safe-area-inset-left))}
  .lab-exchange .lab-advance{left:calc(55px + env(safe-area-inset-left))}
}
.lab-result{left:50%;transform:translateX(-50%);display:flex;align-items:center;gap:10px;white-space:nowrap;padding:0 8px 0 14px;background:#031b22ed;font-size:14px}
.lab-result small{color:#f8cf90}
.lab-result button{color:#a9f2d6}
</style>

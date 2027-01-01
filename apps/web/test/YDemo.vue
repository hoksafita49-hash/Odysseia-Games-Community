<script setup lang="ts">
import type { MemberView, RoomSeat } from "@odysseia/core/room";
import type { GameView } from "@odysseia/game-sdk";
import { computed, ref, shallowRef } from "vue";
import Club from "../src/Club.vue";
import { type Intent, present, type Room } from "../src/play.js";
import { useSound } from "../src/sound.js";

const { muted, toggle, tone } = useSound();
const members: MemberView[] = ([0, 1, 2, 3] as const).map((seat) => ({
  displayName: ["阿沐", "北岛", "橘子", "云川"][seat] ?? "",
  seat,
  ready: seat !== 0,
  online: true,
  reconnectUntil: null,
}));
const me = { displayName: "阿沐", avatarUrl: null };
const locator = "preview-only-free-table";
const link = `${location.origin}/invite#locator=${locator}`;
const room = shallowRef<Room | null>(null);
const scene = computed(() => present(room.value));
const error = ref("");
const offline = ref(false);
const pending = ref(false);
const menu = ref<HTMLDetailsElement>();
let next = 0;
let step = 0;
function reset() {
  window.clearTimeout(next);
  error.value = "";
  pending.value = false;
  offline.value = false;
  if (menu.value) menu.value.open = false;
}
function enter(seconds: number, host: RoomSeat) {
  reset();
  room.value = {
    roomId: "sample",
    readyEpoch: 1,
    version: 1,
    phase: "waiting",
    host,
    self: 0,
    members: members.slice(0, host === 0 ? 1 : 2),
    locator: host === 0 ? locator : null,
    turnMs: seconds === 40 ? 40000 : 20000,
    serverTime: Date.now(),
    deadline: null,
    gameId: null,
    stateVersion: 0,
    eventSeq: 0,
    game: null,
    result: null,
  };
}
// 逐帧演示投影，不实现洗牌、对手决策、风险抽取或对局裁决。
function frame(mode: "start" | "respond" | "forced" | "out" | "win" | "lose") {
  reset();
  if (!room.value) enter(20, 0);
  const r = room.value;
  if (!r) return;
  const forced = mode === "forced";
  const finished = mode === "win" || mode === "lose";
  const out = mode === "out" || mode === "lose";
  const first = mode === "start";
  const winner = mode === "win" ? 0 : 2;
  const game: GameView = {
    round: first ? 1 : finished ? 7 : forced ? 6 : 3,
    target: 8,
    actor: finished ? null : out ? 1 : 0,
    players: members.map(({ seat }) => ({
      seat,
      active: finished ? seat === winner : out ? seat !== 0 : !forced || seat === 0 || seat === 3,
      count:
        finished || (forced && seat !== 0) || (out && seat === 0)
          ? 0
          : forced
            ? 1
            : seat === 3 && !first
              ? 3
              : 5,
      risk: first ? 10 : seat === 3 ? 55 : 20,
    })),
    last: first || finished || out ? null : { seat: 3, count: 2 },
    reveal:
      finished || out
        ? {
            seat: out ? 0 : 3,
            cards: [8, 7],
            challenger: out ? 1 : 0,
            penalized: out ? 0 : 3,
            roll: 7,
            eliminated: true,
          }
        : null,
    hand:
      out || finished
        ? []
        : ([7, 8, 8, 9, "wild"] as const)
            .slice(0, forced ? 1 : 5)
            .map((rank, i) => ({ id: `p${i}`, rank })),
    legal: finished || out ? [] : first ? ["play"] : forced ? ["challenge"] : ["challenge", "play"],
  };
  const now = Date.now();
  room.value = {
    ...r,
    gameId: "example",
    readyEpoch: finished ? r.readyEpoch + 1 : r.readyEpoch,
    phase: finished ? "finished" : "playing",
    stateVersion: ++step,
    members,
    locator: null,
    serverTime: now,
    deadline: finished ? null : now + r.turnMs,
    game,
    result: finished
      ? { winner, reason: "last", placements: [[winner]], denominator: "1", netNumerators: [] }
      : null,
  };
}
function action(a: Intent) {
  error.value = "";
  if (a.kind === "refresh") {
    offline.value = false;
    return;
  }
  if (pending.value || offline.value) return;
  tone(480);
  if (a.kind === "create") enter(a.seconds, 0);
  if (a.kind === "join") {
    if (a.link !== link) {
      error.value = "邀请不可用或无权加入";
      return;
    }
    enter(20, 1);
  }
  if (a.kind === "leave") {
    reset();
    room.value = null;
  }
  if (a.kind === "again" && room.value?.readyEpoch === a.readyEpoch) enter(20, 0);
  const r = room.value;
  if (a.kind === "ready" && r && a.readyEpoch === r.readyEpoch) {
    if (r.members.length < 4) {
      room.value = {
        ...r,
        readyEpoch: r.readyEpoch + 1,
        members: members.map((p) => ({ ...p, ready: false })),
      };
      return;
    }
    room.value = { ...r, members: members.map((p) => ({ ...p, ready: p.seat !== 0 || a.value })) };
    window.clearTimeout(next);
    if (a.value) next = window.setTimeout(() => frame("start"), 1300);
  }
  if (a.kind === "act" && r?.game) {
    pending.value = true;
    if (a.action.type === "challenge") next = window.setTimeout(() => frame("win"), 450);
    else {
      const ids = a.action.cardIds;
      room.value = {
        ...r,
        stateVersion: ++step,
        game: {
          ...r.game,
          hand: r.game.hand.filter((c) => !ids.includes(c.id)),
          players: r.game.players.map((p) =>
            p.seat === 0 ? { ...p, count: p.count - ids.length } : p,
          ),
          last: { seat: 0, count: ids.length },
          actor: 1,
          legal: [],
        },
      };
      next = window.setTimeout(() => frame("respond"), 1250);
    }
  }
}
if (location.href === link) enter(20, 1);
if (location.hash === "#game") frame("respond");
</script>
<template>
<Club :user="me" :scene="scene" :muted="muted" :pending="pending" :error="error" :offline="offline" @tone="tone(520)" @sound="toggle" @action="action" @logout="error='独立预览不连接账户'"/>
<details ref="menu" class="demo" :class="{dark:scene.kind==='game'}"><summary>隔离预览 · 示例场景</summary>
<div>
<button type="button" @click="reset();room=null">大厅</button>
<button type="button" @click="enter(20,1)">受邀</button>
<button type="button" @click="frame('start')">首手</button>
<button type="button" @click="frame('respond')">跟牌</button>
<button type="button" @click="frame('forced')">强制质疑</button>
<button type="button" @click="frame('out')">出局</button>
<button type="button" @click="frame('lose')">落败</button>
<button type="button" @click="reset();offline=true">断线</button>
</div></details>
</template>
<style scoped>
.demo{position:relative;display:block;text-align:center;color:#52655e;margin-top:-28px;font-size:12px}
.demo.dark{background:#103f34;color:#fff9e8;margin-top:0}
.demo summary{cursor:pointer}
.demo div{position:absolute;bottom:100%;left:5%;width:90%;background:#fcfbf5;color:#125842;border:1px solid #aab9a4;border-radius:12px}
.demo button{min-height:44px;padding:0 12px;cursor:pointer;font-size:15px}
</style>

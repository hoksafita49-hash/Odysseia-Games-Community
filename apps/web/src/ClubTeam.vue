<script setup lang="ts">
import type { WebLobbyAction } from "@odysseia/core/web-lobby";
import { GameButton, GameDialog } from "@odysseia/ui";
import { computed, shallowRef, watch } from "vue";
import ClubInvitations from "./ClubInvitations.vue";
import type { LobbyClient } from "./club-lobby.js";
import type { FreeRoom } from "./free-room.js";

const props = defineProps<{ client: LobbyClient; room: FreeRoom; pending: boolean }>();
const { state, error, loading, busy, uncertain, now } = props.client;
const seat = computed(() => {
  const s = state.value?.seat;
  return s &&
    s.roomId === props.room.roomId &&
    s.game === props.room.game &&
    s.phase === props.room.phase &&
    !s.reserved
    ? s
    : null;
});
const host = computed(
  () => seat.value?.host && props.room.host === props.room.self && props.room.phase !== "playing",
);
const blocked = computed(() => props.pending || busy.value || uncertain.value);
const mode = { friends: "好友桌", public: "公开桌", mixed: "混合桌" };
const recruiting = computed(() =>
  Math.max(0, Math.ceil(((seat.value?.recruitUntil ?? 0) - now.value) / 1000)),
);
type Control =
  | "publishRoom"
  | "stopPublic"
  | "recruit"
  | "withdraw"
  | "lock"
  | "unlock"
  | "openWatch"
  | "closeWatch"
  | "disband";
const confirm = shallowRef<{ title: string; detail: string; op: WebLobbyAction }>();
watch([() => seat.value?.revision, () => state.value?.scope, host], () => {
  confirm.value = undefined;
});
function submit(op: WebLobbyAction) {
  if (!host.value || blocked.value || !("roomId" in op) || op.roomId !== seat.value?.roomId) return;
  if (props.room.phase !== "waiting" && op.type !== "transfer") return;
  if (op.type === "social" && seat.value.enabled !== !!props.room.socialEnabled) return;
  confirm.value = undefined;
  void props.client.request(op);
}
function manage(type: Control) {
  const s = seat.value;
  if (!s || blocked.value || !host.value) return;
  const op = { type, roomId: s.roomId };
  if (type === "disband")
    confirm.value = {
      title: "解散房间",
      detail: "所有人都会离开当前等待桌，未使用的邀请也会失效。",
      op,
    };
  else if (type === "recruit")
    confirm.value = {
      title: "发布招募",
      detail: "将在原 Discord 区域发布招募并公开空位。已有邀请保留，私人互动会关闭。",
      op,
    };
  else if (type === "publishRoom")
    confirm.value = {
      title: "公开补位",
      detail: "同区玩家可加入空位。已有邀请保留，私人互动会关闭。",
      op,
    };
  else submit(op);
}
function target(type: "kick" | "transfer", id: string) {
  const s = seat.value;
  const p = s?.seats.find((p) => p.id === id && !p.self);
  if (!s || !p || blocked.value || !host.value) return;
  confirm.value = {
    title: type === "kick" ? "移出成员" : "移交房主",
    detail:
      type === "kick"
        ? `确认将「${p.name}」移出当前等待桌？`
        : `确认将房主权限移交给「${p.name}」？`,
    op: { type, roomId: s.roomId, targetId: p.id },
  };
}
</script>

<template>
 <section class="club-team" :aria-label="room.phase==='finished'?'终局组队':'等待房组队'">
  <div v-if="error" class="team-error" role="alert">{{error}}
    <GameButton :busy="loading" variant="quiet" @click="client.refresh()">刷新进度</GameButton>
  </div>
  <p v-else-if="loading&&!seat" role="status">正在同步组队信息…</p>
  <template v-if="seat && state">
   <template v-if="seat.phase==='waiting'">
    <p class="team-state">
     {{mode[seat.mode]}} · {{seat.locked?'已锁房':seat.publicSlots ? `公开空位 ${seat.publicSlots}` : '无公开空位'}}
     · {{seat.watchable?'允许同区观战':'未开启观战'}}
    </p>
    <p v-if="recruiting" role="status">招募中 · 剩余 {{Math.floor(recruiting/60)}} 分 {{recruiting%60}} 秒</p>
    <ClubInvitations v-if="host || state.slots===undefined" :client="client" :pending="pending"/>
   </template>
   <details v-if="host" class="team-manage">
    <summary>房主设置</summary>
    <div v-if="seat.phase==='waiting'" class="team-buttons">
     <GameButton variant="quiet" :disabled="blocked" @click="manage(seat.locked?'unlock':'lock')">{{seat.locked?'解锁房间':'锁定房间'}}</GameButton>
     <GameButton variant="quiet" :disabled="blocked||seat.locked" @click="manage(seat.watchable?'closeWatch':'openWatch')">
      {{seat.watchable?'关闭观战':'允许观战'}}
     </GameButton>
     <GameButton v-if="seat.mode==='friends'" variant="quiet" :disabled="blocked||seat.enabled!==!!room.socialEnabled" @click="submit({type:'social',roomId:seat.roomId,enabled:!room.socialEnabled})">
      {{room.socialEnabled?'关闭局内互动':'允许局内互动'}}
     </GameButton>
     <GameButton v-if="seat.mode==='friends'" variant="quiet" :disabled="blocked||seat.locked" @click="manage('publishRoom')">公开补位</GameButton>
     <GameButton v-else variant="quiet" :disabled="blocked" @click="manage('stopPublic')">停止公开补位</GameButton>
     <GameButton v-if="recruiting" variant="quiet" :disabled="blocked" @click="manage('withdraw')">撤回招募</GameButton>
     <GameButton v-else-if="state.canRecruit" variant="quiet" :disabled="blocked || seat.locked || seat.members>=seat.capacity" @click="manage('recruit')">发布招募</GameButton>
    </div>
    <p v-if="seat.phase==='waiting'&&seat.mode==='friends'">局内互动指表情和快捷语。更改后需要重新准备。</p>
    <ul>
     <li v-for="p in seat.seats.filter(p=>!p.self)" :key="p.id">
      <bdi>{{p.name}}</bdi>
      <GameButton variant="quiet" :disabled="blocked||p.status==='offline'" @click="target('transfer',p.id)">移交房主</GameButton>
      <GameButton v-if="seat.phase==='waiting'" variant="quiet" :disabled="blocked" @click="target('kick',p.id)">移出</GameButton>
     </li>
    </ul>
    <GameButton v-if="seat.phase==='waiting'" variant="quiet" :disabled="blocked" @click="manage('disband')">解散房间</GameButton>
   </details>
  </template>
  <GameDialog v-if="confirm" :title="confirm.title" @close="confirm=undefined">
   <p>{{confirm.detail}}</p>
   <GameButton variant="quiet" @click="confirm=undefined">取消</GameButton>
   <GameButton :disabled="blocked" @click="submit(confirm.op)">确认{{confirm.title}}</GameButton>
  </GameDialog>
 </section>
</template>

<style scoped>
.club-team {margin-top:1rem;min-width:0}
.team-state {text-wrap:balance}
.team-manage {text-align:start}
.team-manage summary {min-height:44px;cursor:pointer;color:var(--green);padding:10px 8px;font-weight:700}
.team-buttons {display:grid;gap:8px;grid-template-columns:repeat(auto-fit,minmax(min(100%,9rem),1fr));margin-block:10px}
.team-manage ul {padding:0;list-style:none}
.team-manage li, .team-error {display:flex;align-items:center;gap:.5rem;flex-wrap:wrap}
.team-manage li {padding-block:8px;border-top:1px solid var(--line)}
.team-manage bdi {flex:1;min-width:4rem;overflow-wrap:anywhere}
.team-manage .game-button {min-height:44px;border:1px solid var(--line);padding-inline:.8rem}
.team-error {color:#943927;justify-content:center}
</style>

<script setup lang="ts">
import type { UserView } from "@odysseia/core";
import type { WebLobbyGame } from "@odysseia/core/web-lobby";
import { GameBrand, GameButton, GameDialog } from "@odysseia/ui";
import { computed, ref, watch } from "vue";
import ClubInvitations from "./ClubInvitations.vue";
import type { LobbyClient } from "./club-lobby.js";
import { lobbyView } from "./club-view.js";
import { tables } from "./free-room.js";
import Lobby from "./lobby/Lobby.vue";
import type { LobbyAction, LobbyState } from "./lobby/lobby.js";
import SourceLink from "./SourceLink.vue";

const props = defineProps<{
  client: LobbyClient;
  user: UserView;
  muted: boolean;
  pending: boolean;
  offline: boolean;
  error: string;
}>();
const emit = defineEmits<{ logout: []; sound: []; recheck: [] }>();
const model = defineModel<LobbyState | undefined>("state");
const { areas, selected, state, loading, busy, error, uncertain } = props.client;
const view = computed(() =>
  state.value ? lobbyView(state.value, areas.value, selected.value) : null,
);
const disabled = computed(() => props.offline || props.pending || busy.value || uncertain.value);
const creating = ref<WebLobbyGame>();
const recruit = ref(false);
const settings = ref(false);
const transfer = ref<{ roomId: string; game: WebLobbyGame; switchFrom: string }>();
const leaving = ref<string>();
watch(
  () => state.value?.scope,
  () => {
    creating.value = undefined;
    transfer.value = undefined;
    leaving.value = undefined;
  },
);
async function join(roomId: string, game: WebLobbyGame, switchFrom?: string) {
  const result = await props.client.request({
    type: "join",
    roomId,
    game,
    ...(switchFrom ? { switchFrom } : {}),
  });
  if (
    result &&
    !result.ok &&
    result.code === "CONFIRM_SWITCH" &&
    result.switchFrom &&
    result.roomId === roomId &&
    result.game === game
  )
    transfer.value = { roomId, game, switchFrom: result.switchFrom };
}
function confirmJoin() {
  const choice = transfer.value;
  if (disabled.value || !choice || choice.switchFrom !== state.value?.seat?.roomId) return;
  transfer.value = undefined;
  void join(choice.roomId, choice.game, choice.switchFrom);
}
function create() {
  const game = creating.value;
  if (!game || disabled.value) return;
  creating.value = undefined;
  void props.client.request({
    type: "create",
    game,
    mode: "public",
    ...(state.value?.canRecruit && recruit.value ? { recruit: true } : {}),
  });
}
function leave() {
  const roomId = leaving.value;
  if (disabled.value || !roomId || state.value?.seat?.roomId !== roomId) return;
  leaving.value = undefined;
  void props.client.request({ type: "leave", roomId });
}
async function act(op: LobbyAction) {
  if (disabled.value || !state.value) return;
  if (op.type === "region") {
    props.client.choose(op.region);
    return;
  }
  if (op.type === "settings") {
    settings.value = true;
    return;
  }
  if (
    !("game" in op) ||
    op.region !== selected.value ||
    (op.type !== "join" &&
      op.type !== "resume" &&
      !state.value.games.some((g) => g.game === op.game))
  )
    return;
  switch (op.type) {
    case "friends":
      await props.client.request({ type: "create", game: op.game, mode: "friends" });
      break;
    case "create":
      recruit.value = false;
      creating.value = op.game;
      break;
    case "quick": {
      const result = await props.client.request({ type: "quick", game: op.game });
      if (
        result &&
        !result.ok &&
        result.code === "CONFIRM_SWITCH" &&
        result.switchFrom &&
        result.roomId &&
        result.game
      )
        transfer.value = {
          roomId: result.roomId,
          game: result.game,
          switchFrom: result.switchFrom,
        };
      break;
    }
    case "resume":
      if (state.value.seat?.roomId === op.roomId && state.value.seat.game === op.game)
        await props.client.request({ type: "enter", roomId: op.roomId });
      break;
    case "join":
      if (
        state.value.rooms.some(
          (r) =>
            r.roomId === op.roomId &&
            r.game === op.game &&
            r.mode !== "friends" &&
            r.publicSlots > 0,
        )
      )
        await join(op.roomId, op.game);
      break;
    case "watch": {
      const match = state.value.spectating.find(
        (r) => r.roomId === op.roomId && r.game === op.game,
      );
      if (match)
        await props.client.request({
          type: "watch",
          roomId: op.roomId,
          game: op.game,
          watchId: match.watchId,
        });
      break;
    }
  }
}
</script>
<template>
 <Lobby v-if="view && state" v-model:state="model" :lobby="view" :user="user"
   :pending="disabled" :offline="offline" :error="error || props.error"
   @browse="client.browse" @action="act" @logout="emit('logout')">
   <template #invitations>
    <div v-if="error" class="club-refresh">
      <GameButton variant="quiet" :busy="loading" @click="client.refresh()">刷新进度</GameButton>
    </div>
    <ClubInvitations :client="client" :pending="pending || offline"/>
    <div v-if="state.seat?.reserved" class="club-reserved">
      <span>已为你预留席位，返回房间后请亲自准备。</span>
      <GameButton variant="quiet" :disabled="disabled" @click="leaving=state.seat.roomId">退出队伍</GameButton>
    </div>
   </template>
 </Lobby>
 <main v-else class="club club-areas">
   <header class="club-bar"><GameBrand/><GameButton variant="quiet" :disabled="offline||pending" @click="emit('logout')">登出</GameButton></header>
   <section class="waiting">
    <h1>{{loading?'正在同步大厅':'选择游戏区域'}}</h1>
    <SourceLink/>
    <p v-if="error || props.error" role="alert">{{error||props.error}}</p>
    <div v-if="!loading" class="club-area-list">
     <GameButton v-for="area in areas" :key="area.id" :disabled="disabled" variant="quiet"
      @click="area.id===selected ? client.refresh() : client.choose(area.id)">
       <bdi>{{area.guild}}</bdi> · <bdi>{{area.name}}</bdi>
     </GameButton>
     <GameButton v-if="!areas.length || error" :disabled="disabled && !uncertain" @click="client.refresh()">重新读取</GameButton>
     <GameButton v-if="error && !areas.length" variant="quiet" @click="emit('recheck')">重新核验资格</GameButton>
    </div>
   </section>
 </main>
 <GameDialog v-if="creating" title="创建公开房间" @close="creating=undefined">
   <p>{{tables[creating].name}} · {{creating==='fuse'?'2–5':tables[creating].size}} 人。当前区域的玩家可从大厅加入空位。</p>
   <label v-if="state?.canRecruit" class="club-check"><input type="checkbox" v-model="recruit"/>同时在 Discord 原区域发布招募</label>
   <GameButton :disabled="disabled" @click="create">创建免费房间</GameButton>
 </GameDialog>
 <GameDialog v-if="transfer" title="确认换桌" @close="transfer=undefined">
   <p>确认离开原等待桌，加入{{tables[transfer.game].name}}房间？</p>
   <GameButton variant="quiet" @click="transfer=undefined">留在原桌</GameButton>
   <GameButton :disabled="disabled" @click="confirmJoin">确认换桌</GameButton>
 </GameDialog>
 <GameDialog v-if="leaving" title="退出队伍" @close="leaving=undefined">
   <p>确认放弃当前预留的席位？</p>
   <GameButton :disabled="disabled" @click="leave">确认退出</GameButton>
 </GameDialog>
 <GameDialog v-if="settings" title="游戏设置" @close="settings=false">
   <GameButton :aria-pressed="!muted" @click="emit('sound')">{{muted?'开启声音':'关闭声音'}}</GameButton>
   <p>进入房间后，可在聊天设置中关闭聊天、表情或屏蔽单个玩家。</p>
 </GameDialog>
</template>
<style scoped>
.club-areas .waiting {margin-inline:auto;max-width:34rem}
.club-area-list {display:grid;gap:.75rem;margin-block:1.2rem}
.club-area-list .game-button {border:1px solid var(--line);min-height:48px;white-space:normal}
.club-reserved,.club-check,.club-refresh {display:flex;align-items:center;gap:12px;flex-wrap:wrap;min-height:48px}
.club-reserved {justify-content:space-between}
.club-refresh {justify-content:flex-end}
.club-check input {height:20px;width:20px;accent-color:var(--green)}
</style>

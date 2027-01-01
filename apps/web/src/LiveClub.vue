<script setup lang="ts">
import type { UserView } from "@odysseia/core";
import { GameBrand, GameButton, GameDialog } from "@odysseia/ui";
import {
  computed,
  defineAsyncComponent,
  inject,
  onMounted,
  onUnmounted,
  provide,
  ref,
  watch,
} from "vue";
import Club from "./Club.vue";
import DoudizhuFinishPulse, { doudizhuFinishStep } from "./DoudizhuFinishPulse.vue";
import {
  createFree,
  type FreeRequest,
  type FreeRoom,
  freeSessionKey,
  matchesRoom,
} from "./free-room.js";
import { allFreeGames, freeRoomKey } from "./free-rooms.js";
import { useRoom } from "./live.js";
import type { LobbyState } from "./lobby/lobby.js";
import MahjongFinishPulse from "./MahjongFinishPulse.vue";
import { mahjongFinishStep } from "./mahjong-action.js";
import { turnWindow } from "./social/turn.js";
import { useSound } from "./sound.js";
import { mahjongResponses } from "./table-views.js";
import { tableSoundKey } from "./table-visual.js";
import XiangqiMate from "./XiangqiMate.vue";

const props = defineProps<{
  user: UserView | null;
  checkSeat?: ((occupied: boolean, sync: () => void) => void) | undefined;
}>();
const emit = defineEmits<{ logout: []; recheck: [] }>();
const sound = useSound();
const { muted, toggle, tone } = sound;
provide(tableSoundKey, sound);
// 牌桌可以延后加载，终局组件需从首个在局帧开始监听，才能分清即时获胜和恢复旧局。
const FreeTableRoom = defineAsyncComponent(() => import("./FreeTableRoom.vue"));
const ClubLobby = defineAsyncComponent(() => import("./ClubLobby.vue"));
const SocialDrawer = defineAsyncComponent(() => import("./social/SocialDrawer.vue"));
const lobbyState = ref<LobbyState>();
const WatchTable = defineAsyncComponent(() => import("./WatchTable.vue"));
const connect = inject(freeSessionKey, null);
const recheck = () => {
  if (props.user) emit("recheck");
};
const free = connect ? connect(recheck, props.user === null) : null;
const current = computed(() => free?.room.value ?? null);
const watching = computed(() => free?.watching?.value ?? null);
const viaDiscord = computed(() => free?.viaDiscord.value === true);
const originalOnly = computed(() => !props.user || free?.scope.value !== "full");
const epoch = computed(() => free?.epoch.value ?? -1);
const offers = computed(() => free?.offers.value ?? []);
// 有截止的短响应优先收起聊天。牌桌本身从不读取聊天面板的发送锁。
function priorityInput(room: FreeRoom) {
  if (room.phase !== "playing") return false;
  const f = room.frame;
  switch (f.game) {
    case "m1":
    case "m2":
      return mahjongResponses(f.view).length > 0;
    case "x1":
      return !!f.view.pending && f.view.pending.by !== (f.view.red === room.self ? "red" : "black");
    case "fuse":
      return f.view.actor === room.self && f.view.stage !== "turn";
    case "fh5":
    case "fh8":
      return !!f.view.self?.actions.length && f.view.stage !== "play";
    case "fog":
      return f.view.game.actor === room.self && f.view.game.phase === "cut";
    case "d1":
      return f.view.phase === "double" && f.view.self?.choice === null;
  }
}
const {
  scene,
  error,
  offline,
  pending,
  identityWait,
  reconnecting,
  inputEpoch,
  confirmationWait,
  sending,
  uncertain,
  start,
  stop,
  send,
  conflict,
  takeover,
} = free ?? useRoom(recheck, props.user === null);

// 牌桌按阶段重建，终局提示仅跨同一订阅的本次换页，断线时一并卸载。
const rocketStep = computed(() =>
  current.value && !offline.value ? doudizhuFinishStep(current.value) : null,
);
const finishStep = computed(() =>
  current.value && !offline.value ? mahjongFinishStep(current.value) : null,
);

// 恢复终局只显示结果。要播放末次喷漆，本端必须亲眼见到同一局的待剪状态。
const livePaint = ref(false);
watch([current, offline], ([now, away], [prev, wasAway]) => {
  if (away || wasAway || !now || now.phase !== "finished" || now.game !== "fog") {
    livePaint.value = false;
    return;
  }
  if (prev?.phase === "finished" && prev.gameId === now.gameId && prev.epoch === now.epoch) return;
  livePaint.value =
    prev?.phase === "playing" &&
    prev.frame.game === "fog" &&
    prev.gameId === now.gameId &&
    prev.roomId === now.roomId &&
    prev.epoch === now.epoch &&
    prev.self === now.self &&
    prev.frame.view.game.phase === "cut" &&
    prev.frame.view.game.actor === now.partyResult?.paint &&
    !document.hidden;
});

function writable() {
  return (
    !pending.value &&
    !offline.value &&
    !uncertain.value &&
    !conflict.value &&
    scene.value.kind === "lobby"
  );
}
if (free)
  provide(freeRoomKey, {
    get createWait() {
      return identityWait.value;
    },
    get createError() {
      return error.value;
    },
    get available() {
      if (originalOnly.value) return [];
      return allFreeGames
        .filter((item) =>
          offers.value.some(
            (o) => o.mode === "free" && o.preset === "standard" && o.game === item.id.toLowerCase(),
          ),
        )
        .map((item) => item.id);
    },
    async open(id) {
      if (viaDiscord.value || originalOnly.value || current.value || !writable()) return "declined";
      const choice = offers.value.find(
        (o) => o.game === id.toLowerCase() && o.preset === "standard",
      );
      const request = choice && createFree(offers.value, choice);
      return request ? free.openFree(request) : "declined";
    },
  });
function requestFree(room: FreeRoom, request: FreeRequest, reject?: () => void) {
  if (!free || !writable() || room !== current.value || !matchesRoom(room, epoch.value))
    return reject?.();
  if (originalOnly.value && request.type !== "act" && request.type !== "leave") return reject?.();
  free.sendFree(request, reject);
}
const recovery = ref<HTMLHeadingElement>();
watch([() => props.checkSeat, offline, pending], ([check]) => {
  if (!check || !free?.scope.value || offline.value || pending.value) return;
  if (!free.room.value && (free.room.value !== null || originalOnly.value)) return recheck();
  check(!!free.room.value || !!watching.value, () => free.sendFree({ type: "sync" }));
});
watch([offline, pending, uncertain, conflict], () => recovery.value?.focus(), { flush: "post" });
function visibility() {
  if (document.hidden) free?.background();
  else free?.foreground();
}
function cached(event: PageTransitionEvent) {
  if (event.persisted) free?.foreground(true);
}
function online() {
  free?.foreground(true);
}
onMounted(() => {
  document.addEventListener("visibilitychange", visibility);
  window.addEventListener("pageshow", cached);
  window.addEventListener("online", online);
  void start();
});
onUnmounted(() => {
  document.removeEventListener("visibilitychange", visibility);
  window.removeEventListener("pageshow", cached);
  window.removeEventListener("online", online);
  stop();
});
watch(
  () => [scene.value.kind, current.value, !!watching.value] as const,
  ([kind, room, observing]) => {
    if (observing) {
      document.title = "观战 · Odysseia Games";
      return;
    }
    if (room) {
      document.title = free?.lobby?.enabled.value
        ? "免费房间 · Odysseia Games"
        : "免费私人房间 · Odysseia Games";
      return;
    }
    document.title =
      {
        lobby: props.user ? "游戏大厅" : "恢复原对局",
        room: "私人房间",
        game: "骗子酒馆",
        result: "对局结果",
      }[kind] + " · Odysseia Games";
  },
  { immediate: true },
);
watch(scene, (s, old) => {
  if (
    s.kind === "game" &&
    s.table.game.actor === s.table.self &&
    (old.kind !== "game" || s.table.stateVersion !== old.table.stateVersion)
  )
    tone(590);
  else if (s.kind === "result" && old.kind === "game") tone(s.won ? 760 : 340);
  else if (s.kind !== old.kind) tone(480);
});
</script>
<template>
<GameDialog v-if="uncertain" title="操作结果未知" @close="emit('recheck')">
  <p role="alert">{{error}}</p>
  <GameButton @click="start">重新同步</GameButton>
  <GameButton variant="quiet" @click="emit('recheck')">返回</GameButton>
</GameDialog>
<GameDialog v-else-if="conflict" title="原席已在其他端连接" @close="emit('recheck')">
  <p>接管后，这台设备将继续游戏，另一台设备将停止操作。</p>
  <GameButton :busy="pending" @click="takeover">接管原席</GameButton>
  <GameButton variant="quiet" @click="emit('recheck')">返回</GameButton>
</GameDialog>
<main v-else-if="reconnecting && !current && !watching && !offers.length" class="waiting recovery">
  <GameBrand/>
  <p>正在连接游戏…</p>
</main>
<GameDialog v-else-if="!user&&!current&&scene.kind!=='game'&&scene.kind!=='result'" title="恢复原对局" @close="emit('recheck')">
  <p role="status">{{pending?'正在核验原席…':'无法恢复原对局。请确认资格后再试。'}}</p>
  <GameButton @click="emit('recheck')">返回</GameButton>
</GameDialog>
<div v-else-if="user && offline && !reconnecting" class="club">
  <header class="club-bar"><GameBrand/></header>
  <main class="waiting recovery">
    <h1 ref="recovery" tabindex="-1">{{ pending ? "正在连接" : "连接中断" }}</h1>
    <p v-if="pending" role="status">正在同步房间进度…</p>
    <p v-else role="alert">{{error}}</p>
    <div class="club-actions">
      <GameButton v-if="!pending" :disabled="!!identityWait" @click="start">重新同步</GameButton>
      <GameButton variant="quiet" @click="emit('recheck')">返回</GameButton>
    </div>
  </main>
</div>
<main v-else-if="checkSeat" class="waiting recovery" role="status">正在确认本人席位…</main>
<main v-else-if="watching && !current && user" class="club-watch" data-watch-table
  :data-watch-epoch="watching.epoch" :data-watch-version="watching.version">
  <header>
    <span v-if="error && !reconnecting" role="alert">{{ error }}</span>
    <span v-else>Odysseia Games</span>
    <button type="button" :disabled="offline || pending"
      @click="free?.sendFree({ type:'watchExit' })">退出观战</button>
  </header>
  <WatchTable :key="`${epoch}-${watching.epoch}`" v-bind="watching" />
</main>
<GameDialog v-else-if="current && (scene.kind !== 'lobby' || !matchesRoom(current, epoch))"
  title="房间需要重新同步" @close="emit('recheck')">
  <GameButton :busy="pending" @click="start">重新同步</GameButton>
</GameDialog>
<div v-else-if="current" class="club-stage" :class="{'with-social':!!free?.social?.feed.value && !originalOnly}" :inert="offline || undefined">
  <FreeTableRoom :key="JSON.stringify([epoch,current.roomId,current.game,current.self,current.gameId,current.phase,inputEpoch])"
    :lobby="free?.lobby"
    :restored-frame="free?.restoredFrame.value ?? false"
    :offers="offers" :live-paint="livePaint" :confirmation-wait="confirmationWait" :via-discord="viaDiscord"
    :room="current" :original-only="originalOnly" :my-avatar="originalOnly ? null : user?.avatarUrl ?? null" :epoch="epoch" :pending="pending && !reconnecting" :error="reconnecting ? '' : error" @select="tone(520)" @request="requestFree" />
  <DoudizhuFinishPulse v-if="rocketStep" :key="rocketStep.scope" :step="rocketStep" />
  <MahjongFinishPulse v-if="finishStep" :key="finishStep.scope" :step="finishStep" />
  <XiangqiMate v-if="current.game === 'x1' && !offline" :key="epoch" :room="current" />
  <SocialDrawer v-if="free?.social?.feed.value && !originalOnly" :feed="free.social.feed.value"
    :send="free.social.send" :urgent="priorityInput(current)" :turn-window="turnWindow(current)" />
</div>
<ClubLobby v-else-if="free?.lobby?.enabled.value && user && !originalOnly" v-model:state="lobbyState"
  :client="free.lobby" :user="user" :muted="muted" :pending="pending" :offline="offline" :error="error"
  @sound="toggle" @logout="emit('logout')" @recheck="emit('recheck')" />
<div v-else style="display:contents" :inert="reconnecting || undefined">
<Club :key="viaDiscord ? `discord-${epoch}` : epoch" :via-discord="viaDiscord" :user="user" :scene="scene" :muted="muted" :sending="sending" :pending="pending" :error="error" :offline="offline" @tone="tone(520)" @sound="toggle" @action="send" @logout="emit('logout')"/>
</div>
<div v-if="reconnecting" class="link-recovery" role="status">
  <template v-if="identityWait">连接繁忙，<span role="timer">{{ identityWait }} 秒</span>后自动重连。</template>
  <template v-else>{{ error }}</template>
</div>
</template>
<style scoped>
.club-stage {display:contents}
.club-stage.with-social {position:relative;display:flex;align-items:stretch;min-width:0}
.club-stage.with-social > :deep(.club) {min-width:0;flex:1 1 0}
.club-stage.with-social > :deep(.club:not(.playing)) {padding-bottom:calc(80px + env(safe-area-inset-bottom))}
.club-stage.with-social :deep(.social-drawer:not(.social-open)) {--social-bottom:18px}
/* 对局时把入口留在标题栏末端。牌桌和限时应答控件有独立的触控区。 */
.club-stage.with-social:has(> .social-drawer:not(.social-open)) :deep(.playing .club-bar) {padding-inline-end:54px;min-height:48px}
/* 身份桌自带标题栏，聊天收起时仍为图鉴和首排武将留出触控区。 */
.club-stage.with-social :deep(.identity-room) {--fh-header-min:46px}
.club-stage.with-social:has(> .social-drawer:not(.social-open)) :deep(.identity-room .fh-header) {padding-inline-end:60px}
/* 横屏交流使用并排布局，让手牌、计时及技能始终可见。 */
@media (orientation:landscape) {
  .club-stage.with-social:has(> .identity-room) {
    --fh-discussion:clamp(214px,calc(100vw - 560px),320px);
    background:#071e25;
  }
  .club-stage.with-social:has(> .social-drawer.social-open) :deep(.identity-room) {
    min-height:0;
    max-height:calc(100vw - var(--fh-discussion) - 1px);
    align-self:center;
  }
  .club-stage.with-social:has(> .identity-room) :deep(.social-drawer.social-open) {
    position:relative;
    inset:auto;
    width:var(--fh-discussion);
    pointer-events:auto;
  }
  .club-stage.with-social:has(> .identity-room) :deep(.social-pane) {
    height:min(100dvh,var(--social-visible,100dvh));
    bottom:auto;
    padding-left:0;
    border-radius:0;
  }
  .club-stage.with-social:has(> .identity-room) :deep(.social-drawer.social-open .social-pane header button) {padding-inline:2px}
}
.club-stage.with-social :deep(.social-drawer.social-playing:not(.social-open)) {
  position:absolute;
  top:calc(env(safe-area-inset-top) + 2px);
  bottom:auto;
  right:max(10px,env(safe-area-inset-right));
}
.club-stage.with-social :deep(.social-playing .social-launch) {
  padding:0;
  justify-content:center;
  min-width:44px;
  min-height:44px;
}
.club-stage.with-social :deep(.social-playing .social-launch span) {display:none}
.club-stage.with-social :deep(.social-playing .social-badge) {position:absolute;right:-4px;top:-2px}
@media(max-width:480px) {
  .club-stage.with-social:has(> .social-drawer:not(.social-open)) :deep(.playing .club-bar .game-brand) {display:none}
  .club-stage.with-social :deep(.playing .club-bar) {justify-content:space-between}
}
</style>
<style>
.club-watch {display:flex;flex-direction:column;height:100dvh;min-width:0;background:#0b332e;color:#fff9e8;box-sizing:border-box;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)}
.club-watch>header{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:0 3%;font-size:.9rem}
.club-watch>header>button{flex:none;min-height:44px;font-size:.94rem;font-weight:600;color:inherit;background:transparent;border:0;padding:0 .65rem;cursor:pointer;text-decoration:underline;text-underline-offset:4px}
.club-watch>header>button:disabled{opacity:.62;cursor:default}
.link-recovery {position:fixed; top: max(12px,env(safe-area-inset-top)); left:50%; transform:translateX(-50%); z-index:1000; padding:.55rem .95rem; border-radius:1rem; max-width:92vw; width:max-content; color:#fff; background:rgb(23 52 45 / 96%); font-size:.92rem; box-shadow:0 3px 12px #0002; pointer-events:none}
</style>

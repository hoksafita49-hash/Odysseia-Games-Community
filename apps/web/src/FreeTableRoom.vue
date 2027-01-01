<script setup lang="ts">
import type { FenghuoAction } from "@odysseia/fenghuo-sanguo/protocol";
import { GameBrand, GameButton, GameDialog, GameIcon } from "@odysseia/ui";
import { computed, defineAsyncComponent, inject, onBeforeUnmount, ref, useId, watch } from "vue";
import type { LobbyClient } from "./club-lobby.js";
import { useFenghuoSeconds } from "./fenghuo/room-clock.js";
import {
  audience,
  changeFree,
  changeGames,
  type FreeIntent,
  type FreeRequest,
  type FreeRoom,
  fenghuoOutcomeKey,
  fenghuoTableKey,
  isFenghuo,
  isParty,
  minimumPlayers,
  type Offer,
  partyOutcomeKey,
  partyTableKey,
  playFree,
  tables,
} from "./free-room.js";
import GameTable from "./GameTable.js";
import Portrait from "./Portrait.vue";
import { invitationUrl } from "./play.js";
import { type TableFrame, underReview } from "./table-frame.js";

const props = defineProps<{
  room: FreeRoom;
  epoch: number;
  pending: boolean;
  confirmationWait?: number;
  error: string;
  originalOnly: boolean;
  offers?: readonly Offer[];
  viaDiscord?: boolean;
  lobby?: LobbyClient | undefined;
  restoredFrame?: boolean;
  livePaint?: boolean;
  myAvatar?: string | null;
}>();
const PartyTable = inject(partyTableKey, null);
const PartyOutcome = inject(partyOutcomeKey, null);
const ClubTeam = defineAsyncComponent(() => import("./ClubTeam.vue"));
const web = computed(() => !props.originalOnly && props.lobby?.enabled.value);
const FenghuoTable = inject(fenghuoTableKey, null);
const FenghuoOutcome = inject(fenghuoOutcomeKey, null);
const identity = computed(() => {
  const r = props.room;
  return r.phase === "playing" && isFenghuo(r.frame) ? r.frame : null;
});
const identitySeconds = identity.value
  ? useFenghuoSeconds(() => identity.value?.clock ?? null)
  : ref(null);
const dead = computed(() => identity.value?.view.players[props.room.self]?.dead === true);
// 本机的 Discord 头像仅补给本人的席位，其他席只能用服务器已公开的展示字段。
const presented = computed<TableFrame | null>(() => {
  const r = props.room;
  if (r.phase !== "playing") return null;
  const f = r.frame;
  if (isParty(f) || isFenghuo(f)) return null;
  const url = props.myAvatar;
  if (
    f.game === "x1" ||
    !url ||
    props.originalOnly ||
    f.view.viewerSeat !== r.self ||
    !f.view.seats?.[r.self] ||
    r.epoch !== props.epoch
  )
    return f;
  const seats = f.view.seats.map((player, seat) =>
    seat === r.self ? { ...player, avatar: url } : player,
  );
  if (f.game === "d1") return { ...f, view: { ...f.view, seats } };
  if (f.game === "m1") return { ...f, view: { ...f.view, seats } };
  return { ...f, view: { ...f.view, seats } };
});
const emit = defineEmits<{
  request: [room: FreeRoom, request: FreeRequest, reject?: () => void];
  select: [];
}>();
const leaving = ref(false);
const title = computed(() => tables[props.room.game]);
const review = computed(() => presented.value !== null && underReview(presented.value));
const chessAway = computed(() => {
  const r = props.room;
  return (
    r.phase === "playing" &&
    r.game === "x1" &&
    !review.value &&
    r.members.some((m) => m.seat !== r.self && !m.online)
  );
});
const seats = computed(() =>
  Array.from({ length: title.value.size }, (_, i) => props.room.members.find((p) => p.seat === i)),
);
const me = computed(() => seats.value[props.room.self]);
const wait = computed(() => !props.originalOnly && !me.value?.ready && !!props.confirmationWait);
const reserved = computed(() => props.room.members.filter((p) => p.reserved).length);
const missing = computed(() => minimumPlayers(props.room.game) - props.room.members.length);
const host = computed(() => props.room.self === props.room.host);
const away = computed(() => props.room.members.filter((p) => !p.online && !p.reserved).length);
const ready = computed(() => props.room.members.filter((p) => p.ready).length);
const ruleId = useId();
const rule = computed(() => {
  const room = props.room;
  const round = room.phase === "finished" ? "下局" : "本局";
  const fixed = room.socialEnabled ? "表情和快捷语已开启" : "表情和快捷语已关闭";
  if (room.game === "fh5" || room.game === "fh8")
    return `${round}${fixed}。发牌后存活玩家可全桌聊天，救援期间暂停，整局结束后全员恢复。`;
  return `${round}${fixed}。${room.game === "x1" ? "" : "局内不能发送自由文字。"}`;
});
const inviteAfterReturn = computed(() => {
  if (web.value) return "在等待房邀请好友或公开补位。";
  if (!props.viaDiscord) return "再分享新邀请链接。";
  return host.value
    ? "再到原 Discord 面板的「我的房间」点「邀请好友」。"
    : "请房主在原 Discord 面板补邀好友。";
});

const choosing = ref(false);
const cancelled = ref(false);
const choices = computed(() => changeGames(props.offers ?? [], props.room.game));
const canPropose = computed(
  () =>
    !props.originalOnly &&
    host.value &&
    props.room.phase === "finished" &&
    !props.room.change &&
    choices.value.some((game) => tables[game].size >= props.room.members.length),
);
const proposal = computed(() => {
  const r = props.room;
  if (props.originalOnly || r.phase !== "finished" || !r.change) return null;
  const { game, approved } = r.change;
  if (!choices.value.includes(game)) return null;
  return {
    name: tables[game].name,
    game,
    count: approved.length,
    agreed: approved.includes(r.self),
    missing: minimumPlayers(game) - r.members.length,
    waitForReturn: away.value > 0 && approved.length + 1 === r.members.length,
  };
});
// 换人或确认轮次变化后，不能在旧名单上继续选游戏。普通在线状态更新保留选择器。
watch([canPropose, () => props.room.readyEpoch], () => {
  choosing.value = false;
});
watch(
  () => props.room,
  (now, previous) => {
    if (now.phase !== "finished" || now.change || now.gameId !== previous.gameId)
      cancelled.value = false;
    else if (previous.phase === "finished" && previous.change) cancelled.value = true;
  },
);
function decide(accept: boolean, choice?: Offer["game"]) {
  if (props.originalOnly || props.pending || leaving.value) return;
  if (choice && (!choosing.value || !canPropose.value)) return;
  const game = choice ?? proposal.value?.game;
  if (!game) return;
  const request = changeFree(props.room, props.epoch, props.offers ?? [], game, accept);
  if (!request) return;
  choosing.value = false;
  emit("request", props.room, request);
}
const link = computed(() => {
  const r = props.room;
  if (
    props.originalOnly ||
    props.viaDiscord ||
    web.value ||
    r.phase !== "waiting" ||
    r.self !== r.host ||
    !r.locator ||
    r.members.length >= title.value.size ||
    typeof location === "undefined"
  )
    return null;
  const path = invitationUrl(`${location.origin}/invite#locator=${r.locator}`, location.origin);
  return path && location.origin + path;
});
const inviteId = useId();
const copyStatus = ref("");
const copying = ref<symbol>();
// 旧房或已撤下的链接即使再次出现，也不接收上次复制的结果。
function clearCopy() {
  copying.value = undefined;
  copyStatus.value = "";
}
watch([link, () => props.room.roomId, () => props.room.self, () => props.epoch], clearCopy, {
  flush: "sync",
});
onBeforeUnmount(clearCopy);

async function copyInvite() {
  const value = link.value;
  if (!value || copying.value) return;
  const request = Symbol();
  copying.value = request;
  let status: string;
  try {
    await navigator.clipboard.writeText(value);
    status = "已复制邀请链接";
  } catch {
    status = "请选中链接手动复制";
  }
  if (copying.value !== request) return;
  copyStatus.value = status;
  copying.value = undefined;
}
function act(intent: FreeIntent, reject: () => void) {
  if (props.pending || leaving.value) return reject();
  const request = playFree(props.room, props.epoch, intent);
  if (request) emit("request", props.room, request, reject);
  else reject();
}
function submitFenghuo(action: FenghuoAction, reject: () => void) {
  const f = identity.value;
  if (!f || !identitySeconds.value || f.view.self?.seat !== props.room.self) return reject();
  act({ game: f.game, gameId: f.view.gameId, expectedVersion: f.clock.version, action }, reject);
}
function send(type: "leave" | "ready" | "again") {
  const r = props.room;
  if (review.value || props.pending || !me.value?.online || r.epoch !== props.epoch) return;
  if (type !== "leave" && (props.originalOnly || wait.value || leaving.value || choosing.value))
    return;
  const base = { actionId: crypto.randomUUID(), roomId: r.roomId, gameId: r.gameId };
  if (type === "leave") return emit("request", r, { ...base, type });
  const confirmation = r.socialEnabled && !me.value.ready ? { socialEnabled: true as const } : {};
  if (type === "ready" && r.phase === "waiting")
    emit("request", r, {
      ...base,
      type,
      readyEpoch: r.readyEpoch,
      ready: !me.value.ready,
      ...confirmation,
    });
  if (type === "again" && r.phase === "finished" && !me.value.ready) {
    cancelled.value = false;
    emit("request", r, { ...base, type, readyEpoch: r.readyEpoch, ...confirmation });
  }
}
</script>
<template>
  <div class="club" :class="{ playing: room.phase === 'playing', 'identity-room': !!identity && !!FenghuoTable }">
    <header v-if="!identity || !FenghuoTable" class="club-bar" :class="{ 'chess-bar': room.game === 'x1' }">
      <GameBrand />
      <span v-if="chessAway" role="status">对手离线 · 棋钟继续</span>
      <span v-else>{{ title.name }} · {{web?'免费房间':'免费私房'}}</span>
      <span v-if="review" role="status">等待裁决，当前仅可查看</span>
      <GameButton v-else variant="quiet" :disabled="pending" @click="leaving = true">离开</GameButton>
    </header>
    <p v-if="error" role="alert" class="notice">{{ error }}</p>
    <p v-else-if="wait" class="notice">
      Discord 身份核验暂缓。请在 <span role="timer">{{ confirmationWait }} 秒</span>后手动点击“{{ room.phase === 'waiting' ? '准备' : '再来一局' }}”。
    </p>
    <main v-if="room.phase === 'waiting'" class="waiting">
      <h1>{{ title.name }}</h1>
      <p role="status">
        {{ room.timing }} · 已入座 {{ room.members.length - reserved }} / {{ title.size }}
        <span v-if="reserved"> · {{ reserved }} 人待入座</span>
      </p>
      <p v-if="!originalOnly && room.game === 'fuse'">2–5 人都能开局。请等好友到齐再准备，全员准备后立即发牌。</p>
      <p v-if="room.game === 'fh5' || room.game === 'fh8'">全员到齐并准备后开局。请横屏游玩，长按武将或卡牌可查看详情。</p>
      <ol class="chairs" :class="{ 'eight-seats': room.game === 'fh8' }">
        <li v-for="(player, i) in seats" :key="i">
          <template v-if="player">
            <Portrait :player="player" />
            <strong><bdi>{{ player.displayName }}</bdi>{{ i === room.self ? '（我）' : '' }}</strong>
            <small>
              {{ i === room.host ? '房主 · ' : '' }}
              <template v-if="player.reserved">已入队 · 待入座</template>
              <template v-else>{{ !player.online ? '暂时离线 · ' : '' }}{{ player.ready ? '已准备' : '未准备' }}</template>
            </small>
          </template>
          <span v-else>{{ i + 1 }} 号位 · 等待入座</span>
        </li>
      </ol>
      <p v-if="!web && !originalOnly && viaDiscord && reserved">
        已入队的好友在 Discord 点「进入游戏」，入座后各自点「准备」。
      </p>
      <p v-if="!web && !originalOnly && viaDiscord && host && room.members.length < title.size">
        在原 Discord 面板打开「我的房间」，查看邀请进度或点「邀请好友」。
      </p>
      <div v-else-if="link" class="invite-area">
        <div class="invite-caption">
          <label :for="inviteId">私下分享邀请链接</label>
          <span role="status" aria-atomic="true">{{ copying ? '正在复制…' : copyStatus }}</span>
        </div>
        <input :id="inviteId" class="club-field" readonly :value="link"
          @focus="($event.target as HTMLInputElement).select()" />
        <GameButton class="invite-copy" variant="quiet" :busy="!!copying" @click="copyInvite">
          <GameIcon name="copy" />复制邀请链接
        </GameButton>
      </div>
      <p v-if="!originalOnly" :id="ruleId" role="status">{{rule}}</p>
      <div v-if="!originalOnly" class="club-actions">
        <GameButton :key="room.readyEpoch" :aria-describedby="ruleId" :busy="pending" :disabled="!me?.online || wait" @click="send('ready')">
          {{ me?.ready ? '取消准备' : '准备' }}
        </GameButton>
      </div>
      <ClubTeam v-if="web && lobby" :client="lobby" :room="room" :pending="pending || leaving"/>
    </main>
    <template v-else-if="room.phase === 'playing' && identity">
      <FenghuoTable v-if="FenghuoTable" :view="identity.view" :viewer-seat="room.self"
        :names="identity.seats.map(p => p.name)" :seconds="identitySeconds" :recovered="!!restoredFrame"
        :busy="pending || leaving || !me?.online || !!identity.seats[room.self]?.offline" @act="submitFenghuo">
        <template #back>
          <button class="identity-leave" type="button" :disabled="pending" @click="leaving = true">离开</button>
        </template>
      </FenghuoTable>
      <p v-else role="alert">此入口尚未开放该牌桌。</p>
    </template>
    <template v-else-if="room.phase === 'playing' && isParty(room.frame)">
      <PartyTable v-if="PartyTable" :room-id="room.roomId" :game-id="room.gameId"
        :frame="room.frame" :self="room.self" :blocked="pending || leaving"
        @submit="act" @select="emit('select')" />
      <p v-else role="alert">此入口尚未开放该牌桌。</p>
    </template>
    <GameTable v-else-if="room.phase === 'playing'" :audience="audience(room)"
      :frame="presented" :blocked="review || pending || leaving" @submit="act" @select="emit('select')" />
    <main v-else class="waiting outcome">
      <h1>对局结束</h1>
      <FenghuoOutcome v-if="FenghuoOutcome && room.fenghuoResult"
        :result="room.fenghuoResult" :viewer-seat="room.self" :names="seats.map(p => p?.displayName ?? '')" />
      <PartyOutcome v-if="PartyOutcome && room.partyResult && (room.game === 'fog' || room.game === 'fuse')"
        :game="room.game" :self="room.self" :winner="room.partyResult.winner" :paint="room.partyResult.paint" :reveal="room.partyResult.reveal"
        :animate="!!livePaint" :winner-name="room.partyResult.winner === null ? '' : seats[room.partyResult.winner]?.displayName ?? ''" />
      <p v-if="!FenghuoOutcome || !room.fenghuoResult">{{ room.summary }}</p>
      <template v-if="!originalOnly">
        <section v-if="proposal" :key="room.readyEpoch" class="proposal" aria-label="换游戏提议">
          <h2>房主提议换到「{{ proposal.name }}」</h2>
          <p role="status">
            已同意 {{ proposal.count }} / {{ room.members.length }}。<template v-if="proposal.agreed && !host">你已同意。</template>
            <template v-if="away">{{ away }} 人暂时离线，等大家都在线才能换游戏。</template>
            <template v-if="proposal.missing > 0">还差 {{ proposal.missing }} 人，换好后在原房补位。</template>
            <template v-else>全员同意后，在原房重新准备。</template>
          </p>
          <div class="club-actions">
            <GameButton v-if="!proposal.agreed" :busy="pending" :disabled="!me?.online || proposal.waitForReturn" @click="decide(true)">同意</GameButton>
            <GameButton variant="quiet" :busy="pending" :disabled="!me?.online" @click="decide(false)">
              {{ host ? '撤销提议' : proposal.agreed ? '取消换游戏' : '拒绝' }}
            </GameButton>
          </div>
        </section>
        <p v-else-if="cancelled" role="status">换游戏已取消，队伍留在原桌。</p>
        <p v-if="missing > 0" role="status">
          {{ room.game === 'x1' ? '对手已离席。' : `本桌还差 ${missing} 人。` }}
          {{ room.members.length === 1 ? '点' : '在房玩家都点' }}「再来一局」回到等待房，{{ inviteAfterReturn }}
        </p>
        <p v-if="!proposal && (ready || away)" role="status">
          再来一局 · 已确认 {{ ready }} / {{ room.members.length }}<span v-if="away"> · {{ away }} 人暂时离线</span>
        </p>
        <p v-if="proposal && !me?.ready">选「再来一局」会取消提议，继续玩{{ title.name }}。</p>
        <p v-if="host && !room.change && choices.length && !canPropose">队伍有 {{ room.members.length }} 人，其他游戏都坐不下。可以留在本桌再玩一局。</p>
        <p :id="ruleId" role="status">{{rule}}</p>
        <div class="club-actions">
          <GameButton :key="room.readyEpoch" :aria-describedby="ruleId" :variant="proposal ? 'quiet' : 'primary'" :busy="pending" :disabled="!me?.online || me.ready || wait" @click="send('again')">
            {{ me?.ready ? '等待其他玩家' : '再来一局' }}
          </GameButton>
          <GameButton v-if="canPropose" variant="quiet" :disabled="pending || !me?.online" @click="choosing = true">换游戏</GameButton>
        </div>
        <ClubTeam v-if="web && lobby && host && room.members.length>1" :client="lobby" :room="room" :pending="pending || leaving || choosing"/>
      </template>
    </main>
    <GameDialog v-if="choosing && canPropose" title="换游戏" @close="choosing = false">
      <p>队伍有 {{ room.members.length }} 人。{{ room.members.length === 1 ? '选好后直接回原房等候。' : '选好后向队友提议，全员同意才会在原房切换。' }}</p>
      <ul class="change-games">
        <li v-for="game in choices" :key="game">
          <GameButton v-if="room.members.length <= tables[game].size" variant="quiet" :disabled="pending || !me?.online" @click="decide(true, game)">
            {{ tables[game].name }}
            <small>
              {{ game === 'fuse' ? '2–5' : tables[game].size }} 人
              <span v-if="minimumPlayers(game) > room.members.length"> · 还差 {{ minimumPlayers(game) - room.members.length }} 人</span>
            </small>
          </GameButton>
          <span v-else>{{ tables[game].name }}<small>最多 {{ tables[game].size }} 人，座位不足</small></span>
        </li>
      </ul>
    </GameDialog>
    <GameDialog v-if="leaving && !review" title="离开房间" @close="leaving = false">
      <p v-if="dead">你已阵亡。离桌后不能再回到本局，本局结束后自动结算。确认离开？</p>
      <p v-else>{{ room.phase === 'playing' ? '对局中离开可能影响本局结果。确认离开？' : '离开后将让出座位。' }}</p>
      <p v-if="error" role="alert">{{ error }}</p>
      <GameButton :busy="pending" :disabled="!me?.online" @click="send('leave')">确认离开</GameButton>
    </GameDialog>
  </div>
</template>
<style scoped>
.club.playing {
  height: 100vh;
}
.club.playing.identity-room {
  padding: 0;
  background: #071e25;
  overflow: hidden;
}
.identity-room > .notice {
  margin: 0;
  padding: 4px max(12px, env(safe-area-inset-right)) 4px max(12px, env(safe-area-inset-left));
}
.identity-leave {
  min-width: 44px;
  padding: 0 4px;
}
@supports (height: 100dvh) {
  .club.playing {
    height: 100dvh;
  }
}
.chairs {
  grid-template-columns: repeat(auto-fit, minmax(min(8rem, 45%), 1fr));
}
.chairs.eight-seats {
  row-gap: 16px;
}
@media (min-width: 640px) {
  .chairs.eight-seats {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
}
.proposal {
  margin-top: 18px;
  padding: 14px;
  border-radius: 16px;
  background: var(--soft);
}
.proposal h2 {
  font: 700 1.25rem / 1.4 var(--serif);
}
.proposal p,
.proposal .club-actions {
  margin-top: 8px;
}
.outcome .game-button.quiet,
.change-games .game-button {
  border: 1px solid var(--line);
  background: var(--paper);
}
.change-games {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 10rem), 1fr));
  gap: 10px;
  padding: 0;
  list-style: none;
}
.change-games .game-button,
.change-games li > span {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: 100%;
  min-height: 64px;
  padding: 8px;
  align-items: center;
  justify-content: center;
}
.change-games li > span,
.change-games small {
  color: var(--muted);
  font-weight: 400;
  text-align: center;
}
.outcome .game-button.quiet:disabled,
.change-games .game-button:disabled {
  background: var(--line);
  color: var(--muted);
}
.change-games .game-button:enabled:hover {
  background: var(--soft);
}
.invite-area {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 4px 8px;
  max-width: 34rem;
  margin-inline: auto;
}
.invite-caption {
  grid-column: 1 / -1;
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 0 8px;
  font-size: 0.875rem;
  color: var(--muted);
}
.invite-caption [role="status"] {
  color: var(--green);
}
.invite-area .club-field {
  box-sizing: border-box;
  min-width: 0;
  min-height: 44px;
  margin: 0;
  padding-block: 6px;
}
.invite-area .invite-copy {
  border: 1px solid var(--line);
  font-size: 0.9375rem;
}
.invite-area .invite-copy:disabled {
  color: white;
}
@media (max-width: 410px) {
  .chess-bar > span {
    text-align: center;
    text-wrap: balance;
  }
  .chess-bar .game-button {
    white-space: nowrap;
  }
}
@media (min-width: 640px) and (max-height: 510px) {
  .waiting:has(.invite-area) {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 24%;
    column-gap: 12px;
    align-items: end;
  }
  .waiting :is(h1, p, .chairs) {
    grid-column: 1 / -1;
  }
  .invite-area,
  .invite-area + .club-actions {
    margin: 0;
    max-width: none;
  }
  .invite-area + .club-actions .game-button {
    min-height: 44px;
    padding-block: 6px;
  }
}
</style>

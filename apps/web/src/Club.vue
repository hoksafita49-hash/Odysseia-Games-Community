<script setup lang="ts">
import type { UserView } from "@odysseia/core";
import { GameBrand, GameButton, GameDialog, GameIcon } from "@odysseia/ui";
import { computed, inject, nextTick, onMounted, ref, watch } from "vue";
import BluffTable from "./BluffTable.vue";
import FreeRoomEntries from "./FreeRoomEntries.vue";
import { freeRoomKey } from "./free-rooms.js";
import Portrait from "./Portrait.vue";
import { type Intent, invitationUrl, leaveHint, type Scene, shareLink } from "./play.js";
import "./club.css";

const props = defineProps<{
  user: UserView | null;
  scene: Scene;
  viaDiscord?: boolean;
  muted: boolean;
  pending: boolean;
  sending?: string;
  error: string;
  offline: boolean;
}>();
const emit = defineEmits<{ action: [intent: Intent]; logout: []; sound: []; tone: [] }>();
const freeRooms = inject(freeRoomKey, null);
const games = ["骗子酒馆", "炸弹猫", "斗地主", "中国象棋", "大众麻将", "四川麻将"];
const dialog = ref<
  "个人资料" | "创建私人房间" | "加入房间" | "游戏规则" | "邀请好友" | "离开房间" | "退出对局"
>();
const root = ref<HTMLElement>();
const field = ref<HTMLInputElement>();
const invalid = ref(false);
const syncing = computed(() => props.pending && !props.sending);
function focusScene() {
  root.value?.querySelector<HTMLElement>("main h1")?.focus({ preventScroll: true });
}
onMounted(focusScene);
const changed = ref(false);
const seconds = ref<20 | 40>(20);
const input = ref("");
const copy = ref("");
const locked = computed(() => props.pending || props.offline);
const room = computed(() => (props.scene.kind === "room" ? props.scene.room : null));
const seats = computed(() =>
  Array.from({ length: 4 }, (_, i) => room.value?.members.find((p) => p.seat === i)),
);
const mine = computed(() => room.value?.members.find((p) => p.seat === room.value?.self));
const link = computed(() => (room.value ? shareLink(room.value) : null));
watch(
  () => props.scene,
  (s, old) => {
    if (s.kind !== old.kind) {
      changed.value = false;
      return;
    }
    if (s.kind === "room" && old.kind === "room") {
      if (s.room.readyEpoch !== old.room.readyEpoch) changed.value = true;
      else if (mine.value?.ready) changed.value = false;
    }
    if (s.kind === "result" && old.kind === "result") {
      if (s.readyEpoch !== old.readyEpoch) changed.value = true;
      else if (s.confirmed) changed.value = false;
    }
  },
);
watch(link, (value) => {
  if (!value && dialog.value === "邀请好友") {
    dialog.value = undefined;
    void nextTick(() => root.value?.querySelector<HTMLElement>(".seat-status")?.focus());
  }
  copy.value = "";
});
watch(
  () => props.scene.kind,
  () => {
    dialog.value = undefined;
    window.scrollTo(0, 0);
    void nextTick(() => {
      if (!props.error) focusScene();
    });
  },
);
watch(
  () => props.error,
  (error) => {
    if (error && !dialog.value) root.value?.querySelector<HTMLElement>("[role=alert]")?.focus();
  },
  { flush: "post" },
);
watch(dialog, (value) => {
  invalid.value = false;
  if (value === "加入房间") void nextTick(() => field.value?.focus());
  input.value = "";
  copy.value = "";
  if (value) emit("tone");
});
function send(intent: Intent) {
  if (!locked.value) emit("action", intent);
}
function join() {
  if (!invitationUrl(input.value, location.origin)) {
    invalid.value = true;
    field.value?.focus();
    field.value?.select();
    return;
  }
  send({ kind: "join", link: input.value });
}
async function share() {
  const value = link.value;
  if (!value) return;
  try {
    await navigator.clipboard.writeText(value);
    if (value === link.value) copy.value = "已复制邀请链接";
  } catch {
    if (value === link.value) copy.value = "请选中链接手动复制";
  }
}
</script>
<template>
<div ref="root" class="club" :class="{playing:scene.kind==='game'}">
<header class="club-bar">
  <GameBrand/>
  <span v-if="scene.kind!=='game'" class="current">{{scene.kind==='lobby'?'游戏大厅':room?'私人房间':'对局结果'}}</span>
  <GameButton v-if="scene.kind==='game'" variant="quiet" @click="dialog='游戏规则'">规则</GameButton>
  <GameButton variant="icon" :aria-label="muted?'取消静音':'静音'" @click="emit('sound')"><GameIcon :name="muted?'volume-x':'volume-2'"/></GameButton>
  <button type="button" v-if="scene.kind==='lobby'&&user" class="person" aria-label="个人资料" @click="dialog='个人资料'"><Portrait :player="user"/><bdi>{{user.displayName}}</bdi></button>
  <GameButton v-else-if="scene.kind!=='result'" variant="quiet" @click="dialog=room?'离开房间':'退出对局'">离开</GameButton>
</header>
<p v-if="syncing&&!dialog" class="awaiting" role="status">正在同步房间进度…</p>
<div v-else-if="(error||offline)&&!dialog&&scene.kind!=='result'" class="notice" role="alert" tabindex="-1">{{error||'连接中断，请重新同步。'}} <GameButton variant="quiet" :busy="pending" @click="emit('action',{kind:'refresh'})">重新同步</GameButton></div>
<p v-if="sending&&!dialog&&scene.kind!=='game'" class="awaiting" role="status">{{sending}}请求已发送，等待确认…</p>
<main v-if="scene.kind==='lobby'" class="catalog">
  <div class="club-heading">
    <h1 tabindex="-1">{{freeRooms ? (viaDiscord ? '正式服大厅' : '首发游戏') : '选择游戏'}}</h1>
    <span v-if="freeRooms?.preview">免费私房 · 本地预览</span>
    <GameButton v-else-if="!viaDiscord" variant="quiet" class="outline-btn" @click="dialog='加入房间'"><GameIcon name="log-in"/>加入房间</GameButton>
  </div>
  <div v-if="viaDiscord" class="team-guide">
    <p><strong>已组队？</strong>回到 Discord 原区域的常驻面板，点「我的房间」，再点「进入游戏」。</p>
    <p><strong>还没组队？</strong>在获准区域的面板选游戏邀请好友，或在邀请卡上点「接受邀请」。</p>
    <p>进入等待房后，请各自点「准备」。</p>
    <details>
      <summary>个人入口与备用指令</summary>
      <p>如果卡片显示「获取入口」，请先点它。个人链接仅限本人使用，请勿转发。</p>
      <p>房主可用「/游戏 创建」建房、用「/游戏 邀请」邀请好友。受邀者在原区域用「/游戏 加入」。</p>
    </details>
  </div>
  <div class="shelf">
    <article v-for="(name,i) in (freeRooms ? [] : games)" :key="name">
      <component :is="i===0?'button':'div'" class="art" :style="{'--col':i%2,'--row':Math.floor(i/2)}" :aria-label="i===0?'查看骗子酒馆规则':undefined" @click="i===0&&(dialog='游戏规则')">
        <span v-if="i===0">四人 · 免费试玩</span>
      </component>
      <div class="caption">
        <div><h2>{{name}}</h2>
        <button type="button" v-if="i===0" class="book" @click="dialog='游戏规则'"><svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M10 5Q6 2 2 4V16Q6 14 10 17Q14 14 18 16V4Q14 2 10 5V17"/></svg>游戏规则</button>
        <small v-else>筹备中</small></div>
        <GameButton v-if="i===0" @click="dialog='创建私人房间'"><span aria-hidden="true">＋</span>创建房间</GameButton>
      </div>
    </article>
    <FreeRoomEntries v-if="freeRooms && user" :via-discord="viaDiscord" :host="freeRooms" :locked="locked" @tone="emit('tone')" />
  </div>
</main>
<main v-else-if="room" class="waiting">
  <div class="room-art art"></div>
  <div class="room-title"><h1 tabindex="-1">骗子酒馆</h1><p>免费私房 · 每手 {{room.turnMs/1000}} 秒</p></div>
  <div class="club-heading"><h2>已入座 {{room.members.length}} / 4</h2><GameButton variant="quiet" @click="dialog='游戏规则'">游戏规则</GameButton></div>
  <ol class="chairs">
    <li v-for="(player,i) in seats" :key="i">
      <template v-if="player"><Portrait :player="player"/><strong><bdi>{{player.displayName}}</bdi>{{i===room.self?'（我）':''}}</strong>
      <small>{{room.host===i?'房主 · ':''}}{{!player.online?'离线':player.ready?'已准备':'未准备'}}</small></template>
      <template v-else><span class="portrait vacant">{{i+1}}</span><span>等待入座</span></template>
    </li>
  </ol>
  <p class="seat-status" role="status" tabindex="-1"><span v-if="room.members.length===4">本桌已满。<br v-if="changed"/></span><span>{{changed?'座位有变动，请核对名单后重新准备。':'四人全部准备后开始，不涉及金币和排名。'}}</span></p>
  <div class="club-actions">
    <GameButton v-if="room.members.length<4&&link" variant="quiet" class="outline-btn" :disabled="locked" @click="dialog='邀请好友'">邀请好友</GameButton>
    <GameButton :key="room.readyEpoch" :busy="pending" :disabled="!mine||offline||!room.readyEpoch" @click="send({kind:'ready',value:!mine?.ready,readyEpoch:room.readyEpoch})">{{mine?.ready?'取消准备':'准备'}}</GameButton>
  </div>
</main>
<main v-else-if="scene.kind==='result'" class="waiting outcome">
  <div class="art"></div><h1 tabindex="-1">{{scene.won?'你赢了':scene.winner?'对局结束':'本局无胜者'}}</h1>
  <p v-if="scene.reveal">{{scene.reveal}}</p><h2 v-if="scene.winner">胜者 · <bdi>{{scene.winner}}</bdi></h2><p>骗子酒馆<template v-if="scene.rounds"> · 共 {{scene.rounds}} 轮</template> · 免费私房</p>
  <p v-if="error" role="alert" tabindex="-1" class="notice">{{error}}</p>
  <p v-if="user&&scene.selfOnline" role="status">
    已确认再开 {{scene.confirmedCount}} / 4 人
    <span v-if="changed&&!scene.confirmed&&!error"> · 座位有变动，请重新确认是否再来一局。</span>
    <span v-if="scene.vacancies>0"><br/>还缺 {{scene.vacancies}} 人。选择「再来一局」将返回等待房。新玩家入座后，全桌需重新准备。</span>
  </p>
  <div class="club-actions"><GameButton variant="quiet" :disabled="locked" @click="send({kind:'leave'})">{{user?'返回大厅':'离开对局'}}</GameButton>
  <GameButton v-if="user&&scene.selfOnline" :key="scene.readyEpoch" :busy="pending" :disabled="locked||scene.confirmed||!scene.readyEpoch" @click="send({kind:'again',readyEpoch:scene.readyEpoch})">{{scene.confirmed?'等待其他玩家':'再来一局'}}</GameButton></div>
</main>
<BluffTable v-else-if="scene.kind==='game'" :table="scene.table" :sending="sending??''" :locked="locked" :pending="pending" @action="send" @tone="emit('tone')"/>
<GameDialog v-if="dialog" v-slot="{close}" :title="dialog" @close="dialog=undefined">
  <div v-if="dialog==='个人资料'&&user" class="member">
    <Portrait :player="user"/><bdi>{{user.displayName}}</bdi>
    <span v-if="freeRooms?.preview">本地演示身份 · 未连接 Discord</span>
    <GameButton v-else variant="quiet" @click="emit('logout')"><GameIcon name="log-out"/>退出登录</GameButton>
  </div>
  <template v-else-if="dialog==='游戏规则'">
    <p>骗子酒馆 · Y-0.3 试玩</p><p>每人五张。选 1～3 张暗扣，统一声明为本轮目标。★ 可当任意目标。</p>
    <p>首家只能出牌。下一位有牌者可跟牌盖过声明，或质疑上一手。只剩一人有牌时必须质疑。超时自动出第一张或执行强制质疑。</p>
    <p>翻出的牌有假，出牌人受罚。全部属实，质疑人受罚。每轮只判一次，个人出局风险跨轮累积，最后一人获胜。</p>
    <GameButton @click="close()">知道了</GameButton>
  </template>
  <template v-else-if="dialog==='创建私人房间'">
    <div class="art"></div><h3>骗子酒馆 · 四人</h3><p>免费休闲，不涉及金币和排名。</p>
    <fieldset><legend>每手时限</legend><div class="limits"><label v-for="s in [20,40]" :key="s"><input v-model="seconds" type="radio" name="limit" :value="s"/>{{s===20?'标准':'宽松'}} {{s}} 秒</label></div></fieldset>
    <GameButton :busy="pending" :disabled="offline" @click="send({kind:'create',seconds})">创建免费房间</GameButton>
  </template>
  <template v-else-if="dialog==='加入房间'">
    <label>粘贴好友发来的邀请链接<input ref="field" v-model.trim="input" :aria-invalid="invalid" :aria-describedby="invalid?'link-error':undefined" @input="invalid=false" @keydown.enter.prevent="join" class="club-field" type="url" autocomplete="off" spellcheck="false" maxlength="512" /></label>
    <p v-if="invalid" role="alert" id="link-error">请粘贴完整的本站邀请链接，或联系房主索取新链接。</p>
    <GameButton :busy="pending" :disabled="offline||!input" @click="join">接受邀请</GameButton>
  </template>
  <template v-else-if="dialog==='邀请好友'">
    <p>将链接私下发给好友，请勿公开分享。</p>
    <input v-if="link" class="club-field" aria-label="邀请链接" readonly :value="link" @focus="($event.target as HTMLInputElement).select()"/>
    <p role="status">{{copy}}</p><GameButton :busy="pending" :disabled="offline" @click="share"><GameIcon name="copy"/>复制邀请链接</GameButton>
  </template>
  <template v-else><p>{{leaveHint(scene)}}</p><GameButton :busy="pending" :disabled="offline" @click="send({kind:'leave'})">确认离开</GameButton></template>
  <p v-if="sending" role="status">{{sending}}请求已发送，等待确认…</p>
  <p v-if="error||offline" role="alert">{{error||'连接中断，请稍后重试'}}</p>
</GameDialog>
</div>
</template>

<style scoped>
.team-guide {
  margin-bottom: 1rem;
  color: var(--muted);
}
.team-guide strong,
.team-guide summary {
  color: var(--green);
  font-weight: 600;
}
.team-guide summary {
  width: fit-content;
  min-height: 44px;
  padding-block: .55rem;
  cursor: pointer;
}
</style>

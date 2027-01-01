<script setup lang="ts">
import { GameBrand, GameButton, GameDialog, GameIcon } from "@odysseia/ui";
import { computed, inject, onUnmounted, ref, watch } from "vue";
import { useAccess } from "./access.js";
import { freeSessionKey } from "./free-room.js";
import type { Gateway } from "./gateway.js";
import LiveClub from "./LiveClub.vue";
import SourceLink from "./SourceLink.vue";
import { useSound } from "./sound.js";

const props = defineProps<{ gateway: Gateway }>();
const freeRooms = !!inject(freeSessionKey, null);
const {
  checkSeat,
  enterClub,
  originalSeat,
  recheck,
  user,
  phase,
  busy,
  invite,
  title,
  summary,
  label,
  countdown,
  act,
  leaveInvite,
} = useAccess(props.gateway, freeRooms);
const { saved, muted, toggle } = useSound();
const canRecover = computed(
  () =>
    !invite.value &&
    (phase.value === "ROLE_REQUIRED" ||
      phase.value === "interrupted" ||
      phase.value === "AUTH_UNAVAILABLE" ||
      (freeRooms && phase.value === "RATE_LIMITED")),
);
const help = ref<"授权说明" | "在外部浏览器打开">();
const copied = ref<"ok" | "manual">();
const external = `${location.origin}/`;
const broken = ref(false);
const embedded = /Discord|; wv\)/i.test(navigator.userAgent);
const privateFailure = computed(() => phase.value === "ROOM_UNAVAILABLE");
const showHelp = computed(
  () => !privateFailure.value && phase.value !== "communityClosed" && !user.value && !busy.value,
);
const primaryIcon = computed(() => {
  if (privateFailure.value) return "arrow-right";
  if (user.value || phase.value === "logoutFailed") return "log-out";
  if (
    ["BANNED", "RATE_LIMITED", "AUTH_UNAVAILABLE", "interrupted", "communityClosed"].includes(
      phase.value,
    )
  )
    return "refresh-cw";
  return "log-in";
});
watch(user, () => {
  broken.value = false;
});
watch(phase, () => {
  if (phase.value !== "ready" && phase.value !== "checking") enterClub.value = false;
  document.title = `${title.value} · Odysseia Games`;
  if (privateFailure.value || phase.value === "communityClosed") help.value = undefined;
});
watch(
  privateFailure,
  (failed) => {
    if (failed) document.querySelector<HTMLButtonElement>(".entry .action")?.focus();
  },
  { flush: "post" },
);
async function copyHome() {
  try {
    await navigator.clipboard.writeText(external);
    copied.value = "ok";
  } catch {
    copied.value = "manual";
  }
}
const full = ref(false);
const canExpand = ref(!!document.fullscreenEnabled && !!document.documentElement.requestFullscreen);
function syncFull() {
  full.value = !!document.fullscreenElement;
}
document.addEventListener("fullscreenchange", syncFull);
onUnmounted(() => document.removeEventListener("fullscreenchange", syncFull));
async function fullscreen() {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch {
    canExpand.value = false;
  }
}
</script>

<template>
  <LiveClub v-if="user && enterClub" :user="user" :check-seat="checkSeat" @logout="act" @recheck="recheck"/>
  <LiveClub v-else-if="originalSeat && canRecover" :user="null" @logout="originalSeat=false" @recheck="originalSeat=false"/>
  <div v-else class="page-shell">
    <header class="mast flex items-center justify-between">
      <GameBrand />
      <div class="flex items-center">
        <GameButton variant="icon" :aria-label="muted?'取消静音':'静音'" :title="muted?'取消静音':'静音'" @click="toggle">
          <GameIcon :name="muted?'volume-x':'volume-2'" />
        </GameButton>
        <GameButton v-if="canExpand" variant="icon" :aria-label="full?'退出全屏':'全屏'" :title="full?'退出全屏':'全屏'" @click="fullscreen">
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path :d="full?'M7 2v5H2m11-5v5h5M7 18v-5H2m11 5v-5h5':'M2 7V2h5m6 0h5v5M2 13v5h5m6 0h5v-5'" />
          </svg>
        </GameButton>
      </div>
    </header>
    <p v-if="!saved" class="storage" role="status">声音偏好仅在本页有效</p>
    <main class="spread">
      <div class="folio" aria-hidden="true">
        <div class="fan">
          <div v-for="card in ['crane','panda','fox']" :key="card" :class="['print',card]">
            <div class="etching"></div>
            <span class="suit">{{card==='fox'?'♠':card==='crane'?'♦':'♣'}}</span>
          </div>
          <i class="star one"></i><i class="star two"></i><i class="star three"></i>
        </div>
      </div>
      <section class="entry" aria-labelledby="heading">
        <div class="ornament" aria-hidden="true"><i></i></div>
        <div role="status" aria-atomic="true">
          <h1 id="heading">{{title}}</h1>
          <div v-if="user" class="identity flex items-center">
            <img v-if="user.avatarUrl && !broken" :src="user.avatarUrl" alt="" referrerpolicy="no-referrer" @error="broken=true"/>
            <span v-else class="initial" aria-hidden="true">{{Array.from(user.displayName)[0]}}</span>
            <bdi dir="auto">{{user.displayName}}</bdi>
          </div>
          <p class="summary">{{summary}}</p>
        </div>
        <p v-if="embedded && showHelp" class="hint">内置浏览器可能无法完成授权。遇到问题时，请用 Safari 或 Chrome 打开。</p>
        <GameButton v-if="user" class="action" @click="enterClub=true">进入大厅<GameIcon name="arrow-right"/></GameButton>
        <GameButton :variant="user?'quiet':'primary'" :class="user?'cancel':'action'" :busy="busy" :disabled="countdown>0" @click="act">
          <span v-if="busy" class="spinner" aria-hidden="true"></span>
          <GameIcon v-else :name="primaryIcon" />
          {{label}}
        </GameButton>
        <GameButton v-if="canRecover" class="cancel" variant="quiet" @click="originalSeat=true">尝试恢复原对局</GameButton>
        <div v-if="showHelp" class="links flex items-center justify-center">
          <GameButton variant="quiet" @click="help='授权说明'"><GameIcon name="shield-check"/>授权说明</GameButton>
          <GameButton variant="quiet" @click="help='在外部浏览器打开'">在外部浏览器打开<GameIcon name="arrow-up-right"/></GameButton>
        </div>
        <GameButton v-if="invite && !busy && !privateFailure && !countdown" variant="quiet" class="cancel" @click="leaveInvite">{{freeRooms?'返回首页':'取消邀请'}}</GameButton>
    <SourceLink/>
      </section>
    </main>
    <GameDialog v-if="help" v-slot="{close}" :title="help" @close="help=undefined;copied=undefined">
      <template v-if="help==='授权说明'">
        <p>首次登录会前往 Discord。请确认当前账号，再选择「授权」。</p>
        <p>我们会读取你的昵称、头像和指定社区的成员信息，用于显示身份和核验身份组。无需提供密码、邮箱或好友列表。</p>
        <p>授权后自动返回。你也可以在 Discord 取消授权。</p>
        <GameButton @click="close()">知道了</GameButton>
      </template>
      <template v-else-if="freeRooms && invite">
        <p>回到 Discord，在「我的房间」里用系统浏览器打开「进入游戏」。已组队无需重新邀请。</p>
        <p>当前页地址不含个人入口。请勿转发入桌链接或授权地址。</p>
        <GameButton @click="close()">知道了</GameButton>
      </template>
      <template v-else>
        <p>点浏览器菜单中的「在浏览器中打开」，再用原来的 Discord 账号继续。找不到这个选项时，可以复制下方首页地址。</p>
        <p v-if="freeRooms">已组队可在 Discord 面板点「我的房间」→「进入游戏」回到原桌。无需重新邀请。请勿转发个人入口或授权地址。</p>
        <p v-else>如需加入好友的房间，请在外部浏览器重新打开原邀请链接。请勿转发授权地址。</p>
        <input aria-label="安全首页地址" class="address" :value="external" readonly @focus="($event.target as HTMLInputElement).select()" />
        <p v-if="copied" role="status">{{copied==='ok'?'首页地址已复制。':'无法自动复制，请选中上方地址手动复制。'}}</p>
        <GameButton @click="copyHome"><GameIcon name="copy"/>复制安全入口</GameButton>
      </template>
    </GameDialog>
  </div>
</template>

<script setup lang="ts">
import type { UserView } from "@odysseia/core";
import { GameBrand, GameButton, GameDialog, GameIcon } from "@odysseia/ui";
import { computed, inject, nextTick, onMounted, ref, watch } from "vue";
import { fenghuoCatalogKey, fenghuoCoverKey } from "../free-room.js";
import { isIdentityGame } from "../free-rooms.js";
import Portrait from "../Portrait.vue";
import SourceLink from "../SourceLink.vue";
import LobbyIcon from "./LobbyIcon.vue";
import {
  catalog,
  type Entry,
  initialState,
  type LobbyAction,
  type LobbyFilter,
  type LobbyGameId,
  type LobbyState,
  type LobbyView,
  matches,
  pageRows,
  type Row,
  tableRows,
} from "./lobby.js";
import { lobbyRules } from "./rules.js";

defineOptions({ name: "GameLobby" });
const props = defineProps<{
  user: UserView;
  lobby: LobbyView;
  pending?: boolean;
  offline?: boolean;
  error?: string;
}>();
const model = defineModel<LobbyState | undefined>("state");
const emit = defineEmits<{
  action: [action: LobbyAction];
  logout: [];
  browse: [game: LobbyGameId | undefined, page: number];
}>();
const cover = inject(fenghuoCoverKey, "");
const FenghuoCatalog = inject(fenghuoCatalogKey, null);
const pane = ref<HTMLElement>();
const title = ref<HTMLElement>();
const region = computed(() => props.lobby.regions.find((r) => r.id === props.lobby.region));
const games = computed(() => catalog(props.lobby));
const state = computed(() =>
  model.value?.region === props.lobby.region ? model.value : initialState(props.lobby),
);
const current = computed(
  () => games.value.find((g) => g.game === state.value.selected) ?? games.value[0],
);
const mine = computed(() => games.value.find((g) => g.game === props.lobby.resume?.game));
const blocked = computed(() => !!(props.offline || props.pending));
const playing = computed(() => props.lobby.resume?.phase === "playing");
const canBrowse = computed(() => choices.value.length > 0);
const browsing = computed(() => canBrowse.value && state.value.view === "rooms");
const guide = computed(() => {
  const game = current.value;
  return game?.actions.includes("rules") && game.game !== "fh5" && game.game !== "fh8"
    ? lobbyRules[game.game]
    : undefined;
});
const gallery = computed(
  () =>
    isIdentityGame(current.value?.id) && current.value?.actions.includes("rules") && FenghuoCatalog,
);
const reading = ref(false);
const choices = computed(() =>
  games.value.filter((g) => g.actions.includes("browse") || g.actions.includes("watch")),
);
watch([() => props.lobby.region, guide, gallery, browsing], () => {
  reading.value = false;
});
const allRows = computed(() => tableRows(props.lobby.rooms, games.value));
const filterGame = computed(() => choices.value.find((g) => g.game === state.value.game));
const filterNames = {
  all: "全部",
  open: "有空位",
  near: "即将满员",
  waiting: "等待中",
  playing: "对局中",
  watchable: "可观战",
} as const;
const filters = computed(() => {
  const list = filterGame.value ? [filterGame.value] : choices.value;
  const join = list.some((g) => g.actions.includes("browse"));
  const observe = list.some((g) => g.actions.includes("watch"));
  return (Object.keys(filterNames) as LobbyFilter[]).filter(
    (key) => key === "all" || (key === "watchable" || key === "playing" ? observe : join),
  );
});
const filter = computed(() =>
  filters.value.includes(state.value.filter) ? state.value.filter : "all",
);
const rows = computed(() =>
  allRows.value.filter((row) => matches(row, filterGame.value?.game ?? "all", filter.value)),
);
const slice = computed(() => pageRows(props.lobby, state.value.page, rows.value));
const page = computed(() => slice.value.page);
const pages = computed(() => slice.value.pages);
const shown = computed(() => slice.value.shown);
const remote = computed(() => slice.value.remote);
const readBlocked = computed(() => remote.value && blocked.value);
const metrics = {
  online: "在线",
  waiting: "等待中",
  playing: "对局中",
  joinable: "可加入",
  watchable: "可观战",
} as const;

function update(patch: Partial<LobbyState>) {
  model.value = { ...state.value, ...patch };
}
function remember() {
  if (!pane.value || !games.value.length || (browsing.value && !shown.value.length)) return;
  const key = browsing.value ? "roomsTop" : "gamesTop";
  const top = Math.max(0, pane.value.scrollTop);
  if (top !== state.value[key]) update({ [key]: top });
}
function restore(focus = false) {
  if (!pane.value) return;
  pane.value.scrollTop = browsing.value ? state.value.roomsTop : state.value.gamesTop;
  if (focus) title.value?.focus({ preventScroll: true });
}
onMounted(() => restore());
// 观战返回可能先挂载空列表。等房间到齐再恢复，不能用空页的 0 覆盖原位置。
watch(
  () => browsing.value && shown.value.length > 0,
  (ready) => {
    if (ready) restore();
  },
  { flush: "post" },
);
watch(
  () => props.lobby.region,
  () => {
    update(initialState(props.lobby));
    void nextTick().then(() => restore(true));
  },
);
function navigate(patch: Partial<LobbyState>, focus = true) {
  update(patch);
  void nextTick().then(() => restore(focus));
}
// state 请求只支持游戏和页码。状态筛选限定本页，空页也保留服务端的翻页入口。
function requestPage(index: number, patch: Partial<LobbyState> = {}, focus = true) {
  if (readBlocked.value) return;
  const game = patch.game ?? filterGame.value?.game ?? "all";
  navigate({ roomsTop: 0, ...patch, view: "rooms", game, page: index }, focus);
  if (remote.value) emit("browse", game === "all" ? undefined : game, index);
}
function browse(game?: LobbyGameId, next?: LobbyFilter) {
  if (game === undefined || (game === state.value.game && (!next || next === filter.value))) {
    requestPage(page.value, { roomsTop: state.value.roomsTop });
  } else {
    requestPage(1, { game, filter: next ?? "all" });
  }
}
function changeGame(event: Event) {
  const id = (event.target as HTMLSelectElement).value;
  const game = choices.value.find((entry) => entry.game === id)?.game ?? "all";
  requestPage(1, { game, filter: filter.value }, false);
}
function changeRegion(event: Event) {
  const select = event.target as HTMLSelectElement;
  const next = select.value;
  // 权威区域回执到达前，选项和下方统计始终同属原区域。
  select.value = props.lobby.region;
  if (next !== props.lobby.region && props.lobby.regions.some((r) => r.id === next)) {
    send({ type: "region", region: next });
  }
}

// 宿主收到意图即置 pending，直至权威回执；同一轮事件内的重复点击也不能穿透。
let dispatched = false;
function send(action: LobbyAction | "logout") {
  if (dispatched || blocked.value) return;
  remember();
  dispatched = true;
  void nextTick().then(() => {
    dispatched = false;
  });
  if (action === "logout") emit("logout");
  else emit("action", action);
}
function choose(entry: Entry) {
  if (games.value.includes(entry)) update({ selected: entry.game });
}
function gameAction(type: "quick" | "friends" | "create") {
  const g = current.value;
  if (playing.value) return;
  if (g?.actions.includes(type)) send({ type, game: g.game, region: props.lobby.region });
}
function resume() {
  if (mine.value && props.lobby.resume) {
    const { roomId, game } = props.lobby.resume;
    send({ type: "resume", roomId, game, region: props.lobby.region });
  }
}
function enter(row: Row) {
  if (playing.value || !shown.value.includes(row)) return;
  const { roomId, game } = row.room;
  send({ type: row.join ? "join" : "watch", roomId, game, region: props.lobby.region });
}
</script>

<template>
  <div class="og-lobby" ref="pane" @scroll.passive="remember">
    <header class="og-bar">
      <div class="og-mark"><LobbyIcon name="boat" /><GameBrand /></div>
      <nav v-if="canBrowse" aria-label="大厅导航">
        <button type="button" :aria-current="!browsing ? 'page' : undefined" @click="navigate({ view: 'games' })">大厅</button>
        <button type="button" :disabled="readBlocked" :aria-current="browsing ? 'page' : undefined" @click="browse()">浏览房间</button>
      </nav>
      <div v-if="lobby.regions.length" class="og-region">
        <span>{{ region?.server ?? lobby.server }}</span>
        <strong>{{ region?.name ?? '选择区域' }}</strong>
        <template v-if="lobby.regions.length > 1 || !region">
          <LobbyIcon name="down"/>
          <select aria-label="选择区服和区域" :value="lobby.region" :disabled="blocked" @change="changeRegion">
            <option v-for="r in lobby.regions" :key="r.id" :value="r.id">{{ r.server ?? lobby.server }} · {{ r.name }}</option>
          </select>
        </template>
      </div>
      <button v-if="lobby.profile" type="button" class="og-person" :disabled="blocked" :aria-label="`个人资料，${user.displayName}`" @click="send({ type: 'profile' })">
        <Portrait :player="user"/><bdi>{{ user.displayName }}</bdi>
      </button>
      <span v-else class="og-person"><Portrait :player="user"/><bdi>{{ user.displayName }}</bdi></span>
      <button v-if="lobby.settings" type="button" class="og-icon" aria-label="设置" title="设置" :disabled="blocked" @click="send({ type: 'settings' })"><LobbyIcon name="settings" /></button>
      <button type="button" class="og-icon" aria-label="登出" title="登出" :disabled="blocked" @click="send('logout')"><GameIcon name="log-out"/></button>
    </header>
    <main class="og-main" :aria-busy="pending">
      <p v-if="offline" role="status" class="og-message">连接中断，恢复后可继续操作。</p>
      <p v-else-if="error" role="alert" class="og-message">{{ error }}</p>
    <SourceLink/>
      <slot name="invitations" />
      <div v-if="region && mine && lobby.resume" class="og-return">
        <strong>{{ mine.name }}</strong>
        <span>{{ { waiting: "等待中", playing: "对局中", finished: "已结束" }[lobby.resume.phase] }}</span>
        <button class="og-btn og-primary" type="button" :disabled="blocked" @click="resume">
          {{ lobby.resume.phase === 'playing' ? '继续对局' : '返回房间' }}<GameIcon name="arrow-right"/>
        </button>
      </div>
      <div class="og-head">
        <h1 ref="title" tabindex="-1">{{ browsing ? '浏览房间' : '选择游戏' }}</h1>
        <button v-if="canBrowse" class="og-mobile og-btn" type="button" :disabled="readBlocked && !browsing" @click="browsing ? navigate({ view: 'games' }) : browse()">
          {{ browsing ? '返回大厅' : '浏览房间' }}<GameIcon name="arrow-right"/>
        </button>
        <dl v-if="region" class="og-metrics" aria-label="本区域可见统计">
          <div v-for="(label, key) in metrics" :key="key">
            <dt>{{ label }}</dt>
            <dd v-if="lobby.counts[key] != null">{{ lobby.counts[key] }}<span>{{key === 'online' ? '人' : '桌'}}</span></dd>
            <dd v-else class="og-unknown">未知</dd>
          </div>
        </dl>
      </div>
      <div v-if="!games.length" class="og-empty" role="status">
        {{ pending ? '正在同步大厅…' : region ? '当前区域暂无开放的游戏' : '暂无可用区域' }}
      </div>
      <template v-else-if="browsing">
        <div class="og-filters">
          <label>
            <select aria-label="筛选游戏" :disabled="readBlocked" :value="filterGame?.game ?? 'all'" @change="changeGame">
              <option value="all">全部游戏</option>
              <option v-for="g in choices" :key="g.game" :value="g.game">{{g.name}}</option>
            </select>
            <LobbyIcon name="down"/>
          </label>
          <button v-for="f in filters" :key="f" type="button" :disabled="readBlocked" :aria-pressed="filter===f" @click="requestPage(1,{filter:f},false)">
            {{filterNames[f]}}
          </button>
          <span role="status" :class="{'og-local':!remote}">{{remote ? '本页 ' : ''}}{{rows.length}} 桌</span>
        </div>
        <ul class="og-rooms">
          <li v-for="row in shown" :key="row.room.roomId">
            <span class="og-print" :style="{ '--col': row.entry.col, '--row': row.entry.row }" aria-hidden="true"><img v-if="isIdentityGame(row.entry.id)" :src="cover" alt=""/></span>
            <div class="og-owner">
              <strong>{{row.entry.name}}</strong>
              <small v-if="row.room.mode !== 'watch' && row.room.host">房主 · <bdi>{{row.room.host}}</bdi></small>
            </div>
            <div v-if="row.room.mode === 'watch'" class="og-mode">观战</div>
            <div v-else class="og-mode">{{row.room.mode === "mixed" ? "混合" : "公开"}} · 免费</div>
            <div class="og-fill">
              <template v-if="row.room.mode === 'watch'">
                <strong>{{row.room.members}} 人局</strong>
                <small>对局中</small>
              </template>
              <template v-else>
                <strong>{{row.room.members}} / {{row.room.capacity}} 人</strong>
                <small>{{row.join ? `等待中 · 余 ${row.room.publicSlots} 席` : '对局中'}}</small>
              </template>
            </div>
            <button type="button" class="og-btn" :class="row.join ? 'og-primary' : 'og-soft'" :disabled="blocked || playing" :aria-label="(row.join?'加入':'观战')+row.entry.name+(row.room.mode!=='watch' && row.room.host?`，房主${row.room.host}`:'')" @click="enter(row)">
              <LobbyIcon v-if="row.watch" name="eye" />{{row.join ? '加入' : '观战'}}
            </button>
          </li>
        </ul>
        <div v-if="!shown.length" role="status" class="og-empty">
          <p>{{pending ? '正在同步房间…' : remote && pages>1 ? '本页没有符合条件的房间' : '暂无符合条件的房间'}}</p>
          <button v-if="filterGame || filter !== 'all'" type="button" class="og-btn og-soft" :disabled="readBlocked" @click="requestPage(1,{ game:'all',filter:'all' })">清除筛选</button>
          <button type="button" class="og-btn" @click="navigate({view:'games'})">返回大厅</button>
        </div>
        <nav v-if="pages > 1" class="og-pages" aria-label="房间分页">
          <button type="button" class="og-btn" :disabled="readBlocked || page===1" @click="requestPage(page-1)">上一页</button>
          <span>{{page}} / {{pages}}</span>
          <button type="button" class="og-btn" :disabled="readBlocked || page===pages" @click="requestPage(page+1)">下一页</button>
        </nav>
      </template>
      <div v-else class="og-grid">
        <button v-for="g in games" :key="g.game" class="og-card" type="button" :aria-pressed="current?.game===g.game" @click="choose(g)">
          <span class="og-print" :style="{ '--col': g.col, '--row': g.row }" aria-hidden="true">
            <img v-if="isIdentityGame(g.id)" :src="cover" alt=""/>
            <span v-if="current?.game===g.game" class="og-check"><LobbyIcon name="check" /></span>
          </span>
          <strong>{{g.name}}</strong>
          <small>{{g.seats}} 人<span v-if="g.actions.includes('browse')"> · {{g.counts.joinable == null ? '可加入未知' : `${g.counts.joinable} 桌可加入`}}</span></small>
          <span class="og-go" aria-hidden="true"><GameIcon name="arrow-up-right" /></span>
        </button>
      </div>
    </main>
    <footer v-if="!browsing && current" class="og-dock" :aria-label="`${current.name}操作`">
      <div class="og-summary" aria-live="polite">
        <strong>{{current.name}}</strong>
        <small>在线 {{current.counts.online ?? '未知'}} · 等待 {{current.counts.waiting ?? '未知'}} · 对局中 {{current.counts.playing ?? '未知'}}</small>
      </div>
      <button v-if="gallery" type="button" class="og-btn" :disabled="blocked" aria-haspopup="dialog" @click="reading=true"><LobbyIcon name="book"/>图鉴与规则</button>
      <button v-else-if="guide" type="button" class="og-btn" :disabled="blocked" aria-haspopup="dialog" @click="reading=true"><LobbyIcon name="book"/>规则</button>
      <button v-if="current.actions.includes('watch')" type="button" class="og-btn" :disabled="readBlocked" @click="browse(current.game,'watchable')"><LobbyIcon name="eye"/>观战 {{current.counts.watchable ?? "未知"}}</button>
      <button v-if="current.actions.includes('browse')" type="button" class="og-btn" :disabled="readBlocked" @click="browse(current.game,'all')">浏览</button>
      <div v-if="!playing" class="og-actions">
        <button v-if="current.actions.includes('create')" type="button" class="og-btn og-outline" :disabled="blocked" @click="gameAction('create')"><LobbyIcon name="plus"/>创建房间</button>
        <button v-if="current.actions.includes('friends')" type="button" class="og-btn og-soft" :disabled="blocked" @click="gameAction('friends')"><LobbyIcon name="friends"/>和好友玩</button>
        <button v-if="current.actions.includes('quick')" type="button" class="og-btn og-primary" :disabled="blocked" @click="gameAction('quick')"><LobbyIcon name="flash"/>快速加入</button>
      </div>
    </footer>
  </div>
  <FenghuoCatalog v-if="reading && gallery && FenghuoCatalog" @close="reading=false"/>
  <GameDialog v-if="reading && guide && current" v-slot="{ close }" :title="`${current.name}规则`" @close="reading=false">
    <p>{{ current.seats }} 人 · 免费局</p>
    <p v-for="[label, text] in guide" :key="label"><strong>{{ label }}</strong>　{{ text }}</p>
    <GameButton @click="close">返回大厅</GameButton>
  </GameDialog>
</template>

<style scoped src="./lobby.css"></style>
<style scoped>
.og-person :deep(img) {width:100%;height:100%;object-fit:cover}
</style>

<script lang="ts">
import type { WebInviteVia } from "@odysseia/core/web-lobby";
import { computed, nextTick, reactive, ref, watch } from "vue";

const routes: readonly { id: WebInviteVia; label: string; hint: string }[] = [
  { id: "web", label: "仅游戏内", hint: "只在游戏内通知，不发 Discord 消息。" },
  { id: "channel", label: "频道点名", hint: "在原频道公开点名所选玩家。" },
  { id: "dm", label: "私信", hint: "私信未送达时不会改用其他方式。" },
];
const rooms = { friends: "私人桌", public: "公开桌", mixed: "混合桌" };
const states = {
  pending: "待回应",
  accepted: "已接受",
  declined: "已拒绝",
  cancelled: "已取消",
  expired: "已过期",
  failed: "发送失败",
};

type Player = { id: string; name: string; retryAt?: number };
type Choice = Player & ({ query: string } | { inviteId: string });
type Sent = Player & {
  inviteId: string;
  status: keyof typeof states;
  expiresAt: number;
  canCancel?: boolean;
  canReinvite?: boolean;
};
type Received = {
  inviteId: string;
  inviter: string;
  game: string;
  mode: keyof typeof rooms;
  members: number;
  capacity: number;
  expiresAt: number;
};
export interface InvitationProps {
  // 本人、授权区域或当前桌变化时，宿主更换 scope 并撤下上一范围的名单。
  scope: string;
  // now、expiresAt、retryAt 均为服务端毫秒时间戳。名额只取扣除预留后的可邀数。
  now: number;
  inbox: readonly Received[];
  slots?: number | undefined;
  via?: readonly WebInviteVia[] | undefined;
  results?: { query: string; players: readonly Player[] } | undefined;
  outgoing?: readonly Sent[] | undefined;
  switchFrom?: string | undefined;
  playing?: boolean | undefined;
  busy?: boolean | undefined;
  searching?: boolean | undefined;
  error?: string | undefined;
}

export type InvitationAction =
  | { type: "invite"; targetIds: string[]; via: WebInviteVia }
  | { type: "cancel"; inviteId: string }
  | { type: "accept"; inviteId: string; switchFrom?: string }
  | { type: "decline"; inviteId: string };

// 只有本次未提交的选择留在组件内。名额、投递结果和重邀资格均取宿主的最新投影。
export function useInvitationDraft(
  props: Readonly<InvitationProps>,
  search: (query: string) => void,
  act: (action: InvitationAction) => void,
) {
  const query = ref("");
  const requested = ref("");
  const channels = computed(() =>
    routes.filter(({ id }) => (props.via === undefined ? id === "web" : props.via.includes(id))),
  );
  const via = ref<WebInviteVia | undefined>("web");
  const route = computed(() => channels.value.find((item) => item.id === via.value));
  // 授权收回后不代选其他方式，重新开放也不恢复先前的外部通知。
  watch(
    [channels, via],
    () => {
      if (!route.value) via.value = undefined;
    },
    { immediate: true, flush: "sync" },
  );
  const chosen = ref<Choice[]>([]);
  const switching = ref<string>();
  const submitting = ref(false);
  const locked = computed(() => !props.scope || props.busy || submitting.value);
  const slots = computed(() =>
    !props.playing && Number.isSafeInteger(props.slots) ? Math.max(0, props.slots ?? 0) : 0,
  );
  const candidates = computed(() => new Map(props.results?.players.map((p) => [p.id, p])));
  const results = computed(() => {
    const text = query.value.trim();
    if (!text || text !== requested.value || props.searching || props.results?.query !== text)
      return [];
    return [...candidates.value.values()];
  });
  const canSearch = computed(
    () =>
      !locked.value &&
      !!channels.value.length &&
      !props.searching &&
      slots.value > 0 &&
      !!query.value.trim(),
  );
  function find() {
    if (!canSearch.value) return;
    requested.value = query.value.trim();
    search(requested.value);
  }

  function left(until: number) {
    const seconds = Math.ceil((until - props.now) / 1000);
    if (!(seconds > 0)) return "已过期";
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  }
  function status(row: Sent) {
    return row.status === "pending" && !(row.expiresAt > props.now) ? "expired" : row.status;
  }
  function reason(player: Player) {
    let retry = Math.max(player.retryAt ?? 0, candidates.value.get(player.id)?.retryAt ?? 0);
    let denied = false;
    for (const row of props.outgoing ?? []) {
      if (row.id !== player.id) continue;
      const state = status(row);
      if (state === "pending" || state === "accepted") return states[state];
      if (row.canReinvite === false) denied = true;
      retry = Math.max(retry, row.retryAt ?? 0);
    }
    if (retry > props.now) return `${left(retry)} 后可邀`;
    return denied ? "暂不可邀" : "";
  }
  function selected(id: string) {
    return chosen.value.some((p) => p.id === id);
  }
  function remove(id: string) {
    if (!locked.value) chosen.value = chosen.value.filter((p) => p.id !== id);
  }
  function canPick(player: Player) {
    return (
      !locked.value &&
      channels.value.length > 0 &&
      (selected(player.id) || (!reason(player) && chosen.value.length < slots.value))
    );
  }
  function pick(id: string) {
    if (locked.value) return;
    if (selected(id)) return remove(id);
    const player = results.value.find((p) => p.id === id);
    if (player) {
      if (canPick(player)) chosen.value.push({ id, name: player.name, query: requested.value });
      return;
    }
    const row = props.outgoing?.find((p) => p.id === id && p.canReinvite);
    if (row && canPick(row)) chosen.value.push({ id, name: row.name, inviteId: row.inviteId });
  }
  function validChoice(p: Choice) {
    if (reason(p)) return false;
    if ("inviteId" in p)
      return props.outgoing?.some(
        (row) => row.inviteId === p.inviteId && row.id === p.id && row.canReinvite,
      );
    // 换关键词保留已选，同一查询刷新时按新名单核对。
    return props.results?.query !== p.query || candidates.value.has(p.id);
  }
  const canSend = computed(
    () =>
      !locked.value &&
      !!route.value &&
      chosen.value.length > 0 &&
      chosen.value.length <= slots.value &&
      chosen.value.every(validChoice),
  );
  function submit(action: InvitationAction) {
    if (locked.value) return;
    // 防同一更新周期内的连点。宿主在处理期间保持 busy，结果未知时不重发。
    submitting.value = true;
    void nextTick().then(() => {
      submitting.value = false;
    });
    act(action);
  }
  function send() {
    if (!canSend.value || !route.value) return;
    submit({ type: "invite", targetIds: chosen.value.map((p) => p.id), via: route.value.id });
  }
  function cancel(inviteId: string) {
    const row = props.outgoing?.find((p) => p.inviteId === inviteId);
    if (props.slots !== undefined && !props.playing && row?.canCancel && status(row) === "pending")
      submit({ type: "cancel", inviteId });
  }
  function active(inviteId: string) {
    return props.inbox.some((p) => p.inviteId === inviteId && p.expiresAt > props.now);
  }
  function respond(inviteId: string, accept: boolean, confirm = false) {
    if (locked.value || !active(inviteId)) return;
    if (!accept) {
      switching.value = undefined;
      return submit({ type: "decline", inviteId });
    }
    if (props.playing) return;
    if (confirm) {
      if (switching.value !== inviteId || !props.switchFrom) return;
      switching.value = undefined;
      return submit({ type: "accept", inviteId, switchFrom: props.switchFrom });
    }
    if (props.switchFrom) switching.value = inviteId;
    else submit({ type: "accept", inviteId });
  }

  watch(
    [() => props.scope, () => props.slots === undefined, () => props.playing],
    () => {
      query.value = requested.value = "";
      via.value = "web";
      chosen.value = [];
      switching.value = undefined;
    },
    { flush: "sync" },
  );
  watch(
    () => props.switchFrom,
    () => {
      switching.value = undefined;
    },
    { flush: "sync" },
  );
  watch(
    () => switching.value && active(switching.value),
    (valid) => {
      if (!valid) switching.value = undefined;
    },
    { flush: "sync" },
  );
  watch(
    [() => props.outgoing, () => props.results],
    () => {
      if (!chosen.value.length) return;
      chosen.value = chosen.value.filter(validChoice);
      if (!chosen.value.length) via.value = "web";
    },
    { deep: true },
  );

  return reactive({
    query,
    requested,
    channels,
    route,
    via,
    switching,
    chosen,
    results,
    slots,
    locked,
    canSearch,
    canPick,
    canSend,
    find,
    pick,
    selected,
    remove,
    send,
    cancel,
    respond,
    status,
    left,
    reason,
  });
}
</script>

<script setup lang="ts">
import { GameButton, GameDialog } from "@odysseia/ui";
import { useId } from "vue";

const props = defineProps<InvitationProps>();
const emit = defineEmits<{ search: [query: string]; action: [action: InvitationAction] }>();
const draft = useInvitationDraft(props, (q) => emit("search", q), (a) => emit("action", a));
const routeGroup = useId();
</script>

<template>
  <section v-if="scope" class="invitations" aria-label="牌桌邀请">
    <section aria-label="收到的邀请">
      <h2>收到的邀请</h2>
      <p v-if="!inbox.length" class="hint">暂无邀请</p>
      <p v-else-if="playing" class="hint">对局进行中，暂时不能换桌。</p>
      <article v-for="item in inbox" :key="item.inviteId" class="offer">
        <div class="line">
          <strong>{{ item.game }}</strong>
          <span>{{ rooms[item.mode] }} · {{ item.members }}/{{ item.capacity }} 人</span>
          <span class="time">{{ item.expiresAt > now ? '剩余 ' : '' }}{{ draft.left(item.expiresAt) }}</span>
        </div>
        <p><bdi>{{ item.inviter }}</bdi> 邀请你加入</p>
        <template v-if="item.expiresAt > now">
          <GameDialog v-if="draft.switching === item.inviteId" title="确认换桌" @close="draft.switching = undefined">
            <p>加入 <bdi>{{ item.inviter }}</bdi> 的{{ item.game }}桌后，将离开当前等待桌。</p>
            <div class="pair">
              <GameButton variant="quiet" :disabled="draft.locked" @click="draft.switching = undefined">留在原桌</GameButton>
              <GameButton :disabled="draft.locked || playing" @click="draft.respond(item.inviteId, true, true)">确认换桌</GameButton>
            </div>
          </GameDialog>
          <div class="pair">
            <GameButton variant="quiet" :disabled="draft.locked" @click="draft.respond(item.inviteId, false)">拒绝</GameButton>
            <GameButton :disabled="draft.locked || playing" @click="draft.respond(item.inviteId, true)">接受</GameButton>
          </div>
        </template>
      </article>
    </section>
    <section v-if="slots !== undefined && !playing" aria-label="邀请玩家">
      <div class="line">
        <h2>邀请玩家</h2>
        <span v-if="draft.channels.length" class="count">还可邀请 {{ draft.slots }} 人</span>
      </div>
      <p v-if="!draft.channels.length" class="hint">当前服务器暂未开放邀请。</p>
      <template v-else>
        <form aria-label="查找玩家" class="find" @submit.prevent="draft.find">
          <input v-model="draft.query" type="search" aria-label="搜索可邀请的玩家" placeholder="输入玩家昵称"
            autocomplete="off" :disabled="draft.locked || !draft.slots" />
          <button type="submit" class="game-button primary" :disabled="!draft.canSearch">搜索</button>
        </form>
        <p v-if="searching" role="status">正在查找可邀请的玩家…</p>
        <p v-else-if="!draft.slots" class="hint">暂无可邀请的空位。</p>
        <p v-else-if="draft.requested && results?.query === draft.requested && draft.query.trim() === draft.requested && !draft.results.length" role="status">没有找到可邀请的玩家。</p>
        <ul v-if="draft.results.length && draft.slots" class="matches" aria-label="搜索结果">
          <li v-for="p in draft.results" :key="p.id">
            <button type="button" class="candidate line" :aria-pressed="draft.selected(p.id)"
              :disabled="!draft.canPick(p)"
              @click="draft.pick(p.id)">
              <bdi>{{ p.name }}</bdi>
              <span>{{ draft.reason(p) || (draft.selected(p.id) ? '已选' : '选择') }}</span>
            </button>
          </li>
        </ul>
        <div v-if="draft.chosen.length" class="picks">
          <button v-for="p in draft.chosen" :key="p.id" type="button" :disabled="draft.locked"
            :aria-label="`移除 ${p.name}`" @click="draft.remove(p.id)">
            <bdi>{{ p.name }}</bdi><span aria-hidden="true">×</span>
          </button>
        </div>
        <p v-if="draft.chosen.length > draft.slots" role="status">剩余名额有变，请减少选择。</p>
        <fieldset v-if="draft.slots" :disabled="draft.locked">
          <legend>通知方式</legend>
          <div class="routes">
            <label v-for="item in draft.channels" :key="item.id">
              <input v-model="draft.via" type="radio" :name="routeGroup" :value="item.id" />
              {{ item.label }}
            </label>
          </div>
          <p class="hint">{{ draft.route?.hint ?? '请选择通知方式。' }}</p>
        </fieldset>
        <GameButton v-if="draft.slots" :disabled="!draft.canSend" @click="draft.send">
          {{ draft.chosen.length ? `邀请 ${draft.chosen.length} 人` : '发送邀请' }}
        </GameButton>
      </template>
      <section v-if="outgoing?.length" aria-label="邀请进度">
        <h3>邀请进度</h3>
        <ul>
          <li v-for="p in outgoing" :key="p.inviteId" class="line sent">
            <div>
              <bdi>{{ p.name }}</bdi>
              <p class="hint">{{ states[draft.status(p)] }}
                <span v-if="draft.status(p) === 'pending'" class="time"> · 剩余 {{ draft.left(p.expiresAt) }}</span>
                <span v-else-if="p.canReinvite && draft.reason(p)"> · {{ draft.reason(p) }}</span>
              </p>
            </div>
            <GameButton v-if="draft.status(p) === 'pending' && p.canCancel"
              variant="quiet" :disabled="draft.locked" @click="draft.cancel(p.inviteId)">取消邀请</GameButton>
            <GameButton v-else-if="draft.channels.length && p.canReinvite && draft.status(p) !== 'accepted' && draft.status(p) !== 'pending'"
              variant="quiet" :aria-pressed="draft.selected(p.id)"
              :disabled="!draft.canPick(p)"
              @click="draft.pick(p.id)">{{ draft.selected(p.id) ? '已选' : '重新邀请' }}</GameButton>
          </li>
        </ul>
      </section>
    </section>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-else-if="busy" role="status">正在确认操作结果…</p>
  </section>
</template>

<style scoped>
.invitations {
  display: grid;
  gap: 20px;
  color: var(--ink);
  overflow-wrap: anywhere;
  min-width: 0;
}
.invitations :is(section, article, li, div, fieldset, input) {
  min-width: 0;
}
.invitations h2 {
  font: 800 1.35rem/1.4 var(--serif);
}
.invitations h3 {
  margin-top: 20px;
  font-weight: 700;
}
.hint,
.time,
.count {
  color: var(--muted);
  font-size: .9rem;
}
.time,
.count {
  font-variant-numeric: tabular-nums;
  margin-inline-start: auto;
}
.count,
.candidate[aria-pressed="true"],
.picks button {
  background: var(--soft);
  color: var(--green);
}
.count {
  padding: 2px 10px;
  border-radius: 99px;
}
.offer {
  background: var(--paper);
  border: 1px solid var(--line);
  border-radius: 16px;
  padding: 14px;
  margin-top: 10px;
}
.offer strong {
  color: var(--green);
  font-size: 1.05rem;
}
.line,
.picks,
.routes {
  display: flex;
  gap: 4px 12px;
  align-items: center;
  flex-wrap: wrap;
}
.pair,
.find {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
  margin-top: 12px;
}
.find {
  grid-template-columns: minmax(0, 1fr) auto;
  margin-bottom: 8px;
}
.find input {
  padding: 8px 12px;
  border-radius: 12px;
  border: 1px solid var(--line);
  background: white;
  font-size: 1rem;
}
.invitations .game-button {
  min-height: 44px;
  padding-block: 8px;
  font-size: 1rem;
}
.invitations .quiet:disabled {
  background: transparent;
  color: var(--muted);
}
.matches {
  max-height: 12rem;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 6px;
}
.candidate,
.picks button,
.routes label {
  min-height: 44px;
  cursor: pointer;
  border-radius: 10px;
  touch-action: manipulation;
}
.candidate {
  width: 100%;
  padding-inline: 10px;
  text-align: start;
  justify-content: space-between;
}
.candidate span {
  color: var(--green);
  font-size: .9rem;
}
.picks {
  margin-block: 8px;
}
.picks button,
.routes label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.picks button {
  max-width: 100%;
  padding-inline: 10px;
}
.invitations fieldset {
  margin-block: 12px;
}
.invitations legend {
  font-weight: 700;
}
.routes {
  justify-content: space-between;
}
.routes input {
  width: 1rem;
  height: 1rem;
  accent-color: var(--green);
}
.sent {
  padding-block: 8px;
  border-bottom: 1px solid var(--line);
}
.sent > div {
  flex: 1 1 7rem;
}
.invitations [role="alert"] {
  color: #912e30;
}
.invitations button:disabled {
  cursor: default;
  opacity: .75;
}
</style>

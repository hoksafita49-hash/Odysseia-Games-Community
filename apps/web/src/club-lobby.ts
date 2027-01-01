import type {
  WebLobbyAction,
  WebLobbyCode,
  WebLobbyGame,
  WebLobbyReceipt,
  WebLobbyReply,
  WebLobbyRequest,
  WebLobbyState,
} from "@odysseia/core/web-lobby";
import type { Socket } from "socket.io-client";
import { computed, ref, shallowRef } from "vue";
import { clubChannel, count, label, record } from "./club-channel.js";
import type { FreeRoom } from "./free-room.js";

export type ClubArea = { id: string; name: string; guild: string };
type Areas = { areas: ClubArea[]; selected?: string };
type Browse = Extract<WebLobbyRequest, { type: "state" }>;
type Operation = Exclude<WebLobbyRequest, { type: "receipt" }> | WebLobbyAction;
type Pending = { actionId: string; scope: string; type: WebLobbyAction["type"]; attempts: number };

function waitingOwner(snapshot: WebLobbyState) {
  const seat = snapshot.seat;
  return seat?.phase === "waiting" &&
    seat.host &&
    !seat.reserved &&
    seat.seats.some((person) => person.self && person.host)
    ? seat
    : null;
}

const errors: Record<WebLobbyCode, string> = {
  BAD_COMMAND: "操作未获接受，请核对后再试。",
  UNAUTHORIZED: "当前资格已失效，请重新核验。",
  UNAVAILABLE: "大厅暂时不可用，请稍后再试。",
  PAUSED: "此区域暂时停止组队。",
  NO_ROOM: "房间已关闭或不在当前区域。",
  NOT_HOST: "房主已变更，操作未生效。",
  FULL: "座位已满，请选择其他房间。",
  EXPIRED: "邀请或入口已到期。",
  COOLDOWN: "暂时不能再次邀请，请查看剩余时间。",
  OCCUPIED: "你已有房间，请先回到原桌。",
  CONFIRM_SWITCH: "请确认是否离开原桌。",
  WRONG_AREA: "请在原房间所在的区域操作。",
  FORBIDDEN: "当前没有此操作权限。",
  DELIVERY_FAILED: "Discord 投递未确认，请查看房间进度，勿重复发送。",
  STALE: "房间状态已更新，请查看最新进度。",
  RATE_LIMITED: "操作太频繁，请稍后再试。",
};

function validAreas(raw: unknown): raw is Areas {
  return (
    record(raw) &&
    Array.isArray(raw.areas) &&
    raw.areas.every((a) => record(a) && label(a.id) && label(a.name) && label(a.guild)) &&
    new Set(raw.areas.map((a) => a.id)).size === raw.areas.length &&
    (raw.selected === undefined || raw.areas.some((a) => a.id === raw.selected))
  );
}
const game = (value: unknown, seven: boolean) =>
  label(value) &&
  (["x1", "d1", "m1", "m2", "fuse", "fog"].includes(value) ||
    (seven && (value === "fh5" || value === "fh8")));
function room(raw: unknown, seven: boolean) {
  return (
    record(raw) &&
    label(raw.roomId) &&
    game(raw.game, seven) &&
    label(raw.owner) &&
    label(raw.mode) &&
    ["friends", "mixed", "public"].includes(raw.mode) &&
    count(raw.members) &&
    count(raw.capacity) &&
    count(raw.publicSlots) &&
    raw.members <= raw.capacity
  );
}
function counts(value: unknown) {
  return (
    record(value) &&
    count(value.online) &&
    count(value.waiting) &&
    count(value.playing) &&
    count(value.available) &&
    count(value.watching)
  );
}
function validState(raw: unknown, seven: boolean): raw is WebLobbyState {
  if (
    !record(raw) ||
    !label(raw.scope) ||
    (raw.receiptScope !== undefined && !label(raw.receiptScope)) ||
    !count(raw.now) ||
    !count(raw.page) ||
    !count(raw.pages) ||
    raw.page < 1 ||
    raw.page > raw.pages ||
    !counts(raw.counts) ||
    typeof raw.canRecruit !== "boolean" ||
    !Array.isArray(raw.via) ||
    !raw.via.every((v) => ["web", "channel", "dm"].includes(v)) ||
    !Array.isArray(raw.games) ||
    !raw.games.every((g) => record(g) && game(g.game, seven) && count(g.capacity) && counts(g)) ||
    !Array.isArray(raw.rooms) ||
    !raw.rooms.every((r) => room(r, seven)) ||
    !Array.isArray(raw.spectating) ||
    !raw.spectating.every(
      (s) =>
        record(s) && game(s.game, seven) && label(s.roomId) && label(s.watchId) && count(s.count),
    ) ||
    !Array.isArray(raw.inbox) ||
    !raw.inbox.every(
      (i) =>
        record(i) &&
        label(i.inviteId) &&
        label(i.inviter) &&
        label(i.game) &&
        count(i.expiresAt) &&
        count(i.members) &&
        count(i.capacity),
    )
  )
    return false;
  const seat = raw.seat;
  if (
    seat !== null &&
    (!record(seat) ||
      !room(seat, seven) ||
      ![seat.host, seat.locked, seat.watchable, seat.reserved, seat.enabled].every(
        (v) => typeof v === "boolean",
      ) ||
      !label(seat.phase) ||
      !["waiting", "playing", "finished"].includes(seat.phase) ||
      !count(seat.revision) ||
      !Array.isArray(seat.seats) ||
      !seat.seats.every(
        (p) =>
          record(p) &&
          label(p.id) &&
          label(p.name) &&
          typeof p.host === "boolean" &&
          typeof p.self === "boolean" &&
          label(p.status),
      ))
  )
    return false;
  const player = (p: unknown) =>
    record(p) && label(p.id) && label(p.name) && (p.retryAt === undefined || count(p.retryAt));
  const results = raw.results;
  return (
    (raw.slots === undefined || count(raw.slots)) &&
    (raw.playing === undefined || typeof raw.playing === "boolean") &&
    (raw.switchFrom === undefined || label(raw.switchFrom)) &&
    (results === undefined ||
      (record(results) &&
        typeof results.query === "string" &&
        Array.isArray(results.players) &&
        results.players.every(player))) &&
    (raw.outgoing === undefined ||
      (Array.isArray(raw.outgoing) &&
        raw.outgoing.every(
          (p) => player(p) && label(p.inviteId) && label(p.status) && count(p.expiresAt),
        )))
  );
}
function validReply(
  raw: unknown,
  seven: boolean,
): raw is Exclude<WebLobbyReply, { receipt: WebLobbyReceipt }> {
  if (!record(raw)) return false;
  if (raw.ok === true) return validState(raw.state, seven);
  return (
    raw.ok === false &&
    label(raw.code) &&
    Object.hasOwn(errors, raw.code) &&
    (raw.state === undefined || validState(raw.state, seven)) &&
    (raw.switchFrom === undefined || label(raw.switchFrom)) &&
    (raw.roomId === undefined || label(raw.roomId)) &&
    (raw.game === undefined || game(raw.game, seven))
  );
}
function validReceipt(
  raw: unknown,
  actionId: string,
): raw is { ok: true; receipt: WebLobbyReceipt } {
  if (!record(raw) || raw.ok !== true || !record(raw.receipt) || raw.state !== undefined)
    return false;
  const r = raw.receipt;
  return (
    r.actionId === actionId &&
    label(r.status) &&
    ["pending", "missing", "rejected", "confirmed", "delivery-pending", "delivery-failed"].includes(
      r.status,
    ) &&
    (r.scope === undefined || label(r.scope)) &&
    (r.invites === undefined || (Array.isArray(r.invites) && r.invites.every(label)))
  );
}

type Host = {
  seven?: boolean;
  room: () => FreeRoom | null;
  watching: () => boolean;
  sync: () => void;
};
const changedSeat = new Set([
  "enter",
  "create",
  "join",
  "quick",
  "accept",
  "watch",
  "leave",
  "disband",
]);

export function clubLobby(host: Host) {
  const channel = clubChannel();
  const enabled = ref(false);
  const areas = shallowRef<readonly ClubArea[]>([]);
  const selected = ref("");
  const state = shallowRef<WebLobbyState | null>(null);
  const error = ref("");
  const loading = ref(false);
  const busy = ref(false);
  const uncertain = ref(false);
  const searching = ref(false);
  const now = ref(0);
  let clockStart = 0;
  let clock: ReturnType<typeof setTimeout> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let dirty = false;
  let serial = 0;
  // 仅留在当前页面的内存中。套接字和房间可以换，重新取证前绝不带出原号或操作内容。
  const pending = new Map<string, Pending>();
  let retry: ReturnType<typeof setTimeout> | undefined;
  // 入桌推送会换掉大厅请求序号。只允许当时在途的那笔建桌请求补充投递结果。
  let arrival = 0;
  const delivery = shallowRef<{
    scope: string;
    roomId: string;
    game: WebLobbyGame;
    invites?: string[];
    withdraw?: boolean;
    until?: number;
  }>();
  const visibleError = computed(() => {
    const notice = delivery.value;
    if (error.value || !notice) return error.value;
    const current = host.room();
    if (
      current?.phase !== "waiting" ||
      current.roomId !== notice.roomId ||
      current.game !== notice.game ||
      current.self !== current.host
    )
      return "";
    const snapshot = state.value;
    if (notice.invites) {
      const pending = snapshot?.outgoing?.some(
        (row) =>
          notice.invites?.includes(row.inviteId) &&
          row.status === "pending" &&
          row.expiresAt > now.value,
      );
      return pending ? "邀请名额已保留。Discord 邀请投递未确认，请查看邀请进度，勿重复发送。" : "";
    }
    const until = snapshot?.seat?.recruitUntil;
    if (notice.withdraw) return until === undefined ? "Discord 招募撤回未确认，请核对原消息。" : "";
    if (notice.until !== undefined && notice.until !== until) return "";
    return until !== undefined && until <= now.value
      ? ""
      : "房间已创建。Discord 招募投递未确认，请勿重复发布。";
  });
  let page: Browse = { type: "state" };
  let inflight: Promise<unknown> | undefined;

  function paused() {
    return (
      host.room()?.phase === "playing" ||
      host.watching() ||
      (typeof document !== "undefined" && document.hidden)
    );
  }
  function tick() {
    clearTimeout(clock);
    const snapshot = state.value;
    if (!snapshot || paused()) return;
    now.value = snapshot.now + Math.floor(Math.max(0, performance.now() - clockStart));
    if (
      snapshot.inbox.length ||
      snapshot.outgoing?.length ||
      snapshot.seat?.recruitUntil ||
      snapshot.results?.players.some((p) => p.retryAt)
    )
      clock = setTimeout(tick, 1000);
  }
  function clearState(keepPage = false) {
    serial++;
    clearTimeout(retry);
    arrival = 0;
    delivery.value = undefined;
    dirty = false;
    clearTimeout(timer);
    timer = undefined;
    clearTimeout(clock);
    if (!keepPage) page = { type: "state" };
    state.value = null;
    error.value = "";
    loading.value = false;
    searching.value = false;
    busy.value = false;
    uncertain.value = false;
  }
  function close() {
    clearState();
    channel.close();
    inflight = undefined;
    areas.value = [];
    selected.value = "";
    enabled.value = false;
  }
  // 一批通知只取一次最新整帧。在局或后台先记标志，不在牌桌上持续拉大厅。
  function changed() {
    if (!enabled.value) return;
    dirty = true;
    if (paused() || timer !== undefined || loading.value || busy.value || searching.value) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (dirty && !paused() && !loading.value && !busy.value && !searching.value) void refresh();
    }, 300);
  }
  function completeRead() {
    loading.value = false;
    searching.value = false;
    busy.value = false;
    if (dirty) changed();
  }
  function revoke() {
    pending.delete(selected.value);
    clearState();
    selected.value = "";
    areas.value = [];
  }
  async function reconcile(areaId: string, snapshot: WebLobbyState, id: number) {
    const op = pending.get(areaId);
    if (op && op.scope !== (snapshot.receiptScope ?? snapshot.scope)) pending.delete(areaId);
    uncertain.value = pending.has(areaId);
    if (!op || !uncertain.value) return;
    if (paused()) {
      dirty = true;
      return;
    }
    clearTimeout(retry);
    const sent = channel.ask("web:lobby", {
      areaId,
      input: { type: "receipt", actionId: op.actionId },
    });
    inflight = sent;
    const reply = await sent;
    if (inflight === sent) inflight = undefined;
    if (id !== serial || pending.get(areaId) !== op || selected.value !== areaId) return;
    if (
      validReply(reply, host.seven === true) &&
      !reply.ok &&
      ["UNAUTHORIZED", "FORBIDDEN", "WRONG_AREA"].includes(reply.code)
    ) {
      revoke();
      error.value = errors[reply.code];
      return;
    }
    const receipt = validReceipt(reply, op.actionId) ? reply.receipt : undefined;
    const status = receipt?.status;
    const seat = waitingOwner(snapshot);
    if (
      (status === "delivery-pending" || status === "delivery-failed") &&
      seat &&
      receipt?.scope === snapshot.scope
    ) {
      if (op.type === "invite" && receipt.invites?.length) {
        delivery.value = {
          scope: snapshot.scope,
          roomId: seat.roomId,
          game: seat.game,
          invites: receipt.invites,
        };
      } else if (op.type === "recruit" || op.type === "create" || op.type === "withdraw") {
        delivery.value = {
          scope: snapshot.scope,
          roomId: seat.roomId,
          game: seat.game,
          ...(op.type === "withdraw"
            ? { withdraw: true }
            : seat.recruitUntil
              ? { until: seat.recruitUntil }
              : {}),
        };
      }
    }
    if (status === "confirmed" || status === "rejected" || status === "delivery-failed") {
      pending.delete(areaId);
      uncertain.value = false;
      if (status !== "delivery-failed") delivery.value = undefined;
      error.value = status === "rejected" ? "上次操作未获接受，请查看当前进度。" : "";
      return;
    }
    if (!visibleError.value) error.value = "操作结果尚未确认，请稍后刷新进度，勿重复提交。";
    if (op.attempts < 4) {
      retry = setTimeout(
        () => {
          if (id === serial && pending.get(areaId) === op) changed();
        },
        1000 * 2 ** op.attempts++,
      );
    }
  }
  async function request(op: Operation, background = false): Promise<WebLobbyReply | undefined> {
    const areaId = selected.value;
    if (!enabled.value || !areaId || busy.value || paused()) return;
    const writing = op.type !== "state" && op.type !== "search";
    if (writing && (!state.value || uncertain.value)) return;
    if (op.type === "invite" && !state.value?.via.includes(op.via)) {
      error.value = "当前区域暂不支持这种邀请方式。";
      return;
    }
    const input: WebLobbyRequest =
      op.type === "state" || op.type === "search" || "actionId" in op
        ? op
        : { ...op, actionId: crypto.randomUUID() };
    const id = ++serial;
    if (op.type === "recruit" || op.type === "withdraw") delivery.value = undefined;
    busy.value = writing;
    searching.value = op.type === "search" && !background;
    loading.value = op.type === "state" || background;
    if (op.type === "state" && !host.room()) page = op;
    if (!writing) dirty = false;
    error.value = "";
    // 同一连接的服务端只受理一笔大厅请求。切区或连续筛选只排最后一次，
    // 已提交的写入仅等待结果，进桌推送先到也不能与它抢同一通道。
    if (inflight) {
      await inflight;
      if (id !== serial) return;
      if (paused()) {
        dirty = true;
        completeRead();
        return;
      }
    }
    if ("actionId" in input && state.value) {
      pending.set(areaId, {
        actionId: input.actionId,
        scope: state.value.receiptScope ?? state.value.scope,
        type: input.type,
        attempts: 0,
      });
    }
    const sent = channel.ask("web:lobby", { areaId, input });
    inflight = sent;
    const reply = await sent;
    if (inflight === sent) inflight = undefined;
    if (
      "actionId" in input &&
      pending.get(areaId)?.actionId === input.actionId &&
      (id === serial || id === arrival) &&
      validReply(reply, host.seven === true) &&
      (reply.ok || reply.code !== "UNAVAILABLE")
    )
      pending.delete(areaId);
    if (
      id === arrival &&
      enabled.value &&
      selected.value === areaId &&
      op.type === "create" &&
      op.recruit === true &&
      validReply(reply, host.seven === true) &&
      !reply.ok &&
      reply.code === "DELIVERY_FAILED" &&
      reply.state
    ) {
      const seat = waitingOwner(reply.state);
      if (seat?.game === op.game && seat.roomId === host.room()?.roomId)
        delivery.value = {
          scope: reply.state.scope,
          roomId: seat.roomId,
          game: seat.game,
          ...(seat.recruitUntil ? { until: seat.recruitUntil } : {}),
        };
      // 不采纳旧名单、计时或锁状态，也不结束已在等待的刷新。
      return;
    }
    if (id !== serial) return;
    if (
      !validReply(reply, host.seven === true) ||
      (writing && !reply.ok && reply.code === "UNAVAILABLE")
    ) {
      error.value = writing ? "操作结果尚未确认，正在同步进度。请勿重复提交。" : errors.UNAVAILABLE;
      if (writing) {
        uncertain.value = true;
        if (changedSeat.has(op.type)) host.sync();
        dirty = true;
      }
      completeRead();
      return;
    }
    if (reply.state) {
      const notice = delivery.value;
      const seat = waitingOwner(reply.state);
      if (
        notice &&
        (reply.state.scope !== notice.scope ||
          seat?.roomId !== notice.roomId ||
          seat.game !== notice.game)
      )
        delivery.value = undefined;
      state.value = reply.state;
      clockStart = performance.now();
      tick();
    }
    if (!reply.ok) {
      if (
        reply.code === "UNAUTHORIZED" ||
        (!reply.state && (reply.code === "FORBIDDEN" || reply.code === "WRONG_AREA"))
      ) {
        revoke();
      }
      error.value = errors[reply.code];
      if (reply.code === "DELIVERY_FAILED") {
        const s = reply.state;
        if (op.type === "invite" && op.via !== "web" && s) {
          const seat = waitingOwner(s);
          const invites = s.outgoing
            ?.filter(
              (row) =>
                op.targetIds.includes(row.id) && row.status === "pending" && row.expiresAt > s.now,
            )
            .map((row) => row.inviteId);
          if (seat?.roomId === op.roomId && invites?.length) {
            delivery.value = { scope: s.scope, roomId: seat.roomId, game: seat.game, invites };
            error.value = "";
          }
        }
        if (op.type === "withdraw") error.value = "Discord 招募撤回未确认，请核对原消息。";
      }
    }
    completeRead();
    if (!writing && reply.state && id === serial) void reconcile(areaId, reply.state, id);
    if (reply.ok && changedSeat.has(op.type)) {
      const current = host.room();
      const update =
        op.type === "watch"
          ? !host.watching()
          : op.type === "leave" || op.type === "disband"
            ? !!current
            : !current || current.roomId !== reply.state.seat?.roomId;
      if (update) host.sync();
    }
    return reply;
  }
  async function discover() {
    if (!enabled.value || busy.value || loading.value || paused()) return;
    const id = ++serial;
    dirty = false;
    loading.value = true;
    const reply = await channel.ask("web:areas", {});
    if (id !== serial) return;
    if (!validAreas(reply)) {
      error.value = "暂时无法读取可用区域，请稍后重试。";
      completeRead();
      return;
    }
    // 只有服务器确认过的当前区域可以接续。没有凭据且可选项多于一个时由玩家选择。
    areas.value = reply.areas;
    for (const areaId of pending.keys())
      if (!reply.areas.some((a) => a.id === areaId)) pending.delete(areaId);
    selected.value = reply.selected ?? (reply.areas.length === 1 ? reply.areas[0]?.id : "") ?? "";
    error.value = reply.areas.length ? "" : "当前没有可进入的游戏区域。";
    completeRead();
    if (!selected.value) return;
    if (paused()) dirty = true;
    else await request(host.room() ? { type: "state" } : page);
  }
  function refresh() {
    if (!selected.value) return discover();
    if (searching.value) return;
    // 搜索回执已含最新桌况。后续推送继续按本桌的搜索词读，名单由服务器重新核实。
    const room = host.room();
    const snapshot = state.value;
    const query = snapshot?.results?.query;
    if (
      room &&
      query &&
      snapshot?.slots &&
      !uncertain.value &&
      waitingOwner(snapshot)?.roomId === room.roomId
    )
      return request({ type: "search", query }, true);
    return request(room ? { type: "state" } : page);
  }
  function choose(areaId: string) {
    if (
      !enabled.value ||
      busy.value ||
      host.room() ||
      host.watching() ||
      !areas.value.some((a) => a.id === areaId) ||
      selected.value === areaId
    )
      return;
    clearState();
    selected.value = areaId;
    void refresh();
  }
  function browse(game?: WebLobbyGame, index?: number) {
    return request({
      type: "state",
      ...(game ? { game } : {}),
      ...(index === undefined ? {} : { page: index }),
    });
  }
  function bind(client: Socket, allowed: boolean) {
    if (!allowed) {
      pending.clear();
      if (enabled.value) close();
      return;
    }
    if (!channel.open(client)) return;
    enabled.value = true;
    if (paused()) dirty = true;
    else void discover();
  }
  function transition(before: FreeRoom | null, next: FreeRoom | null) {
    if (!enabled.value) return;
    if (before && (before.host !== next?.host || before.epoch !== next?.epoch)) {
      arrival = 0;
      delivery.value = undefined;
    }
    if (
      before?.roomId === next?.roomId &&
      before?.phase === next?.phase &&
      before?.self === next?.self
    )
      return;
    // 区域证明尚在途中时，入席推送不重复取证。回执按最新房态决定是否读取。
    if (!selected.value && loading.value) return;
    const joining = !before && next?.phase === "waiting" && next.self === next.host && busy.value;
    const requestId = serial;
    clearState(true);
    if (joining) arrival = requestId;
    if (paused()) dirty = true;
    else void refresh();
  }
  function foreground(refreshAll = true) {
    if (!enabled.value || paused()) return;
    tick();
    if (dirty || refreshAll) changed();
  }
  return {
    enabled,
    areas,
    selected,
    state,
    error: visibleError,
    loading,
    searching,
    busy,
    uncertain,
    now,
    choose,
    request,
    browse,
    refresh,
    changed,
    bind,
    close,
    transition,
    foreground,
  };
}

export type LobbyClient = ReturnType<typeof clubLobby>;

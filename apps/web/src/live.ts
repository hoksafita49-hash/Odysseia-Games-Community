import { type RoomReply, roomEvents } from "@odysseia/core/room";
import type { GameView, Theory } from "@odysseia/game-sdk";
import { io, type Socket } from "socket.io-client";
import { hasInjectionContext, inject, ref, shallowRef } from "vue";
import { clubLobby } from "./club-lobby.js";
import { clubSocial } from "./club-social.js";
import {
  type FreeRequest,
  type FreeRoom,
  invitationIntentKey,
  isFenghuo,
  isParty,
  matchesRoom,
  type Offer,
} from "./free-room.js";
import { CommunityClosed, csrf, gateway, Unavailable } from "./gateway.js";
import { command, type Intent, invitationUrl, present, type Room, type Scene } from "./play.js";
import { isWatchPacket, type WatchPacket } from "./watch-table.js";

type WatchUpdate = { epoch: number; version: number; packet: WatchPacket };
function publicUpdate(raw: unknown): raw is WatchUpdate {
  if (!raw || typeof raw !== "object" || Object.keys(raw).length !== 3) return false;
  const { epoch, version, packet } = raw as WatchUpdate;
  return (
    Number.isSafeInteger(epoch) &&
    epoch > 0 &&
    Number.isSafeInteger(version) &&
    version > 0 &&
    isWatchPacket(packet)
  );
}

type Reply = RoomReply<GameView, Theory>;
const messages = {
  ROOM_UNAVAILABLE: "邀请不可用或无权加入",
  BAD_COMMAND: "操作未获接受，请核对当前牌桌。",
  STALE: "本次操作已过期，请重新同步。",
  UNAUTHORIZED: "身份已失效，请重新核验。",
  SESSION_CHANGED: "登录已续期，请同步查看最新进度。",
  AUTH_UNAVAILABLE: "暂时无法核验身份，请稍后重试。无需重新登录。",
  UNAVAILABLE: "房间暂不可用，请稍后重试。",
  RATE_LIMITED: "请求过于频繁，请稍后重试。",
};
const startPending = "暂时无法开局，请核对准备状态后再试。";
const socialChanged = "局内互动规则已更新，请查看后重新准备。若仍无法准备，请刷新页面。";

type SeatKey = Pick<FreeRoom, "game" | "roomId" | "gameId" | "self" | "epoch">;
function sameSeat(a: SeatKey, b: FreeRoom) {
  return (
    a.roomId === b.roomId &&
    a.game === b.game &&
    a.gameId === b.gameId &&
    a.self === b.self &&
    a.epoch === b.epoch
  );
}

function sameRound(a: FreeRoom, b: FreeRoom) {
  return sameSeat(a, b) && a.phase === b.phase && a.readyEpoch === b.readyEpoch;
}

// 旁席通知可携带清空准备后的新轮次，但不能替玩家换房或回到旧轮次。
function acceptsNotice(current: FreeRoom | null, next: FreeRoom) {
  return current && sameSeat(current, next) && next.readyEpoch >= current.readyEpoch;
}

// 只在同一原席内选择整帧。未收到推送为 undefined，空席或身份冲突为 null，本次不能再恢复。
function mergeOriginal(
  current: FreeRoom | null | undefined,
  next: FreeRoom | null,
): FreeRoom | null {
  if (current === null || !next || next.phase === "waiting") return null;
  if (!current) return next;
  if (!sameSeat(current, next)) return null;
  if (next.version < current.version) return current;
  // 同时选将或响应时，已锁定的私人选择不会推进公开版本。同窗旧菜单不能再开一次。
  if (
    current.phase === "playing" &&
    next.phase === "playing" &&
    current.stateVersion === next.stateVersion &&
    isFenghuo(current.frame) &&
    isFenghuo(next.frame) &&
    current.frame.view.self?.actions.length === 0 &&
    next.frame.view.self?.actions.length
  )
    return current;
  if (
    next.phase === "playing" &&
    (current.phase === "finished" ||
      (current.phase === "playing" && next.stateVersion < current.stateVersion))
  )
    return current;
  return next;
}

const launchGames: readonly Offer["game"][] = ["d1", "x1", "m1", "m2"];
const allGames: readonly Offer["game"][] = [...launchGames, "fuse", "fog"];
const sevenGames: readonly Offer["game"][] = [...allGames, "fh5", "fh8"];

function checkedOffers(raw: unknown, catalog: readonly Offer["game"][]): readonly Offer[] | null {
  if (!Array.isArray(raw) || raw.length !== catalog.length) return null;
  const accepted: Offer[] = [];
  for (const game of catalog) {
    const item = raw.find(
      (o: unknown) => !!o && typeof o === "object" && "game" in o && o.game === game,
    );
    if (
      !item ||
      Object.keys(item).length !== 4 ||
      item.mode !== "free" ||
      item.preset !== "standard" ||
      item.label !== "标准"
    )
      return null;
    accepted.push(Object.freeze({ game, mode: "free", preset: "standard", label: "标准" }));
  }
  return Object.freeze(accepted);
}

// 握手与建房、房内确认分别计时。按截止时刻重算，后台挂起不累积误差。
function identityCountdown() {
  const remaining = ref(0);
  let interval: number | undefined;
  function clear() {
    if (interval !== undefined) window.clearInterval(interval);
    interval = undefined;
    remaining.value = 0;
  }
  function wait(limit: unknown) {
    if (!limit || typeof limit !== "object" || !("code" in limit) || limit.code !== "RATE_LIMITED")
      return false;
    const seconds = "retryAfterSeconds" in limit ? limit.retryAfterSeconds : undefined;
    if (
      typeof seconds !== "number" ||
      !Number.isSafeInteger(seconds) ||
      seconds <= 0 ||
      seconds * 1000 > 8.64e15 - Date.now()
    )
      return false;
    clear();
    const until = Date.now() + seconds * 1000;
    remaining.value = seconds;
    interval = window.setInterval(() => {
      const left = Math.ceil((until - Date.now()) / 1000);
      if (left > 0) remaining.value = left;
      else clear();
    }, 1000);
    return until;
  }
  return { remaining, clear, wait };
}

export function useRoom(
  recheck: () => void,
  originalOnly = false,
  game?: Offer["game"] | "four" | "six" | "seven",
) {
  const readIntent = hasInjectionContext() ? inject(invitationIntentKey, null) : null;
  const pageRestricted = originalOnly;
  const scope = ref<"original" | "full" | null>(null);
  const viaDiscord = ref(false);
  const early: { room: FreeRoom | null; at: number; blocked: boolean }[] = [];
  const free = shallowRef<FreeRoom | null>(null);
  const restoredFrame = ref(false);
  const watching = shallowRef<WatchUpdate | null>(null);
  let lobbySync = false;
  function syncAfterLobby() {
    if (closed || !socket?.connected || offline.value || scope.value !== "full") return;
    if (pending.value) {
      lobbySync = true;
      return;
    }
    sendFree({ type: "sync" });
  }
  const lobby = clubLobby({
    seven: game === "seven",
    room: () => free.value,
    watching: () => !!watching.value,
    sync: syncAfterLobby,
  });
  const social = clubSocial(() => free.value);
  let viewConfirmed = false;
  function receiveWatch(value: unknown, fromLobby = lobby.enabled.value) {
    if (
      !value ||
      (game !== "six" && game !== "seven") ||
      (!viaDiscord.value && !fromLobby) ||
      scope.value !== "full" ||
      free.value ||
      !publicUpdate(value) ||
      !offers.value.some((o) => o.game === value.packet.game)
    ) {
      watching.value = null;
      viewConfirmed = false;
      return;
    }
    const before = watching.value;
    if (viewConfirmed && before && (before.version >= value.version || before.epoch > value.epoch))
      return;
    // 重连后服务端从第一帧重新计数，旧动画和时钟不能拦截新订阅的首帧。
    if (!viewConfirmed) epoch.value++;
    watching.value = value;
    viewConfirmed = true;
  }
  type OpenResult = "opened" | "declined" | "unknown";
  let opening: ((result: OpenResult) => void) | undefined;
  function complete(result: OpenResult) {
    const finish = opening;
    opening = undefined;
    finish?.(result);
  }
  const epoch = ref(0);
  const offers = shallowRef<readonly Offer[]>([]);
  const shared = game === "four" || game === "six" || game === "seven";
  const catalog = game === "seven" ? sevenGames : game === "six" ? allGames : launchGames;
  const accepts = (id: Offer["game"]) => (shared ? catalog.includes(id) : game === id);
  const identity = identityCountdown();
  const confirmation = identityCountdown();
  let confirmationRound = 0;
  let renewing = false;
  const canCreate = (c: Extract<FreeRequest, { type: "create" }>) =>
    !viaDiscord.value &&
    !lobby.enabled.value &&
    !identity.remaining.value &&
    !originalOnly &&
    !free.value &&
    c.mode === "free" &&
    c.preset === "standard" &&
    accepts(c.game) &&
    offers.value.some((o) => o.game === c.game);
  const scene = shallowRef<Scene>({ kind: "lobby" });
  const offline = ref(true);
  const pending = ref(false);
  const error = ref("");
  // 仅保留本次操作的中文名称，恢复不持有也不补发原命令。
  const sending = ref("");
  const uncertain = ref(false);
  let socket: Socket | undefined;
  let boot: AbortController | undefined;
  let room: Room | null = null;
  let awaitingSync: Room | null | undefined;
  let pendingRoom: FreeRoom | null | undefined;
  let pendingNotice = false;
  let windowEnd = 0;
  let revision = 0;
  const conflict = ref(false);
  let retryAt = 0;
  let closed = true;
  const reconnecting = ref(false);
  let requestSequence = 0;
  let conflictSince: number | undefined;
  let retry = 0;
  let timer: number | undefined;
  let stableAt = Infinity;
  let lastWake = -Infinity;
  let hiddenAt: number | undefined;
  let synced = false;
  const inputEpoch = ref(0);
  let unconfirmed:
    | {
        id: string;
        type: FreeRequest["type"];
        version?: number;
        gameId?: string;
        change?: Offer["game"];
      }
    | undefined;
  // 释放失效的连接，但不清空同一标签中仍在显示的房间。旧回调先失去写入资格。
  function detach() {
    lobbySync = false;
    lobby.close();
    social.close();
    if (timer !== undefined) window.clearTimeout(timer);
    timer = undefined;
    const previous = socket;
    socket = undefined;
    boot?.abort();
    boot = undefined;
    previous?.removeAllListeners().disconnect();
    viewConfirmed = false;
    scope.value = null;
    early.length = 0;
    pendingRoom = undefined;
    awaitingSync = undefined;
    pendingNotice = false;
    pending.value = false;
    offline.value = true;
    sending.value = "";
    complete("unknown");
  }
  function stop() {
    closed = true;
    detach();
    identity.clear();
    confirmation.clear();
    reconnecting.value = false;
    unconfirmed = undefined;
    synced = false;
    conflictSince = undefined;
    retry = 0;
    stableAt = Infinity;
    viaDiscord.value = false;
    originalOnly = pageRestricted;
    offers.value = [];
    conflict.value = false;
    uncertain.value = false;
    room = null;
    free.value = null;
    watching.value = null;
    epoch.value++;
    windowEnd = 0;
    scene.value = { kind: "lobby" };
  }
  function interrupted() {
    const action = sending.value;
    stop();
    uncertain.value = !!action;
    error.value = action
      ? `${action}结果未确认。请先同步进度，不要重复提交。`
      : "连接已断开，请重新同步。";
  }
  // 连接的寿命与某一手的截止无关。只重试按本人身份同步，不重发写操作或接管请求。
  function lostTransport() {
    if (!shared || closed || conflict.value) return interrupted();
    if (performance.now() >= stableAt) retry = 0;
    stableAt = Infinity;
    detach();
    reconnecting.value = true;
    error.value = unconfirmed ? "连接中断，正在核对操作结果…" : "连接中断，正在同步原局…";
    // 明确的等待期直接用服务端期限，避免叠加之前断网的退避。
    schedule(retryAt > Date.now());
  }
  function schedule(immediate = false) {
    if (!reconnecting.value || closed || boot || timer !== undefined) return;
    if (globalThis.navigator?.onLine === false) return;
    const ceiling = immediate
      ? 0
      : Math.min(30000, retry === 0 ? 1000 : 2500 * 2 ** Math.min(retry - 1, 4));
    const wait = Math.max(
      ceiling - Math.floor(Math.random() * (ceiling / 10 + 1)),
      retryAt - Date.now(),
    );
    timer = window.setTimeout(
      () => {
        timer = undefined;
        if (closed || globalThis.navigator?.onLine === false) return;
        if (Date.now() < retryAt) return schedule(true);
        retry++;
        void connect(false, true);
      },
      Math.min(wait, 2_147_483_647),
    );
  }
  // 页面事件经常成组到达。正常短切不需发包，长时间挂起后只读一次服务器进度。
  function background() {
    hiddenAt ??= Date.now();
  }
  function foreground(force = false) {
    if (typeof document !== "undefined" && document.hidden) return;
    const elapsed = hiddenAt === undefined ? 0 : Date.now() - hiddenAt;
    hiddenAt = undefined;
    if (!shared || closed || conflict.value) return;
    if (reconnecting.value) {
      if (!boot && (timer === undefined || (force && performance.now() - lastWake >= 1500))) {
        lastWake = performance.now();
        if (timer !== undefined) window.clearTimeout(timer);
        timer = undefined;
        schedule(true);
      }
      return;
    }
    if (pending.value || offline.value || !socket?.connected) return;
    if ((!force && elapsed < 1500) || performance.now() - lastWake < 1500) {
      lobby.foreground(false);
      return;
    }
    if (!free.value && !watching.value && !lobby.enabled.value) return;
    lastWake = performance.now();
    lobby.foreground();
    if (!free.value && !watching.value) return;
    sendFree({ type: "sync" }, undefined, { quiet: true });
  }
  // 首次挂载前桌面时钟还看不到先到帧。按本连接的单调时间保留同窗最早截止，
  // 只收紧选中帧的计时，不从另一帧拼入手牌、可用操作或权限。
  function boundClock(
    prior: FreeRoom | null | undefined,
    next: Extract<FreeRoom, { phase: "playing" }>,
    at: number,
  ) {
    const { frame } = next;
    if (isFenghuo(frame)) {
      const { now, deadline } = frame.clock;
      const end = at + Math.max(0, deadline - now);
      const sameWindow =
        prior?.phase === "playing" &&
        sameSeat(prior, next) &&
        isFenghuo(prior.frame) &&
        prior.frame.clock.deadline === deadline;
      windowEnd = sameWindow ? Math.min(windowEnd, end) : end;
      if (windowEnd === end) return next;
      const adjusted = deadline - Math.max(0, Math.floor(windowEnd - at));
      return { ...next, frame: { ...frame, clock: { ...frame.clock, now: adjusted } } };
    }
    if (isParty(frame)) {
      // 仅本席截止。选人、给牌和首次断线宽限都可独立于公开房间版本推进。
      const { now, deadline } = frame.clock;
      windowEnd = at + Math.max(0, (deadline ?? now) - now);
      return next;
    }
    const { clock, view } = frame;
    const previous = prior?.phase === "playing" && sameSeat(prior, next) ? prior : undefined;
    const sameWindow =
      previous &&
      (previous.stateVersion === next.stateVersion ||
        (frame.game === "x1" &&
          previous.frame.game === "x1" &&
          clock &&
          previous.frame.clock?.deadline === clock.deadline &&
          previous.frame.view.turn === frame.view.turn &&
          previous.frame.view.line.length === frame.view.line.length));
    const milliseconds = clock
      ? (clock.deadline ?? clock.now) - clock.now
      : frame.game === "x1"
        ? frame.view.clocks[frame.view.turn]
        : Infinity;
    const remaining = Math.max(0, Math.min((view.seconds ?? 0) * 1000, milliseconds));
    const end = at + remaining;
    windowEnd = sameWindow ? Math.min(windowEnd, end) : end;
    if (windowEnd === end || view.seconds === null || clock?.deadline === null) return next;
    const left = Math.max(0, Math.floor(windowEnd - at));
    const adjusted = { ...frame };
    adjusted.view = { ...view, seconds: Math.ceil(left / 1000) };
    if (clock) {
      const now = Math.max(clock.now, clock.deadline - left);
      adjusted.clock = { ...clock, now };
      if (adjusted.game === "x1") {
        const { turn, clocks } = adjusted.view;
        adjusted.view = {
          ...adjusted.view,
          ...(adjusted.view.now !== undefined ? { now } : {}),
          clocks: { ...clocks, [turn]: Math.min(clocks[turn], left) },
        };
      }
    }
    return { ...next, frame: adjusted };
  }
  function showStartNotice() {
    if (!pendingNotice || pending.value) return;
    pendingNotice = false;
    // 本人的限流等待优先，不能用旁席通用提示遮住剩余时间。
    if (!confirmation.remaining.value) error.value = startPending;
  }
  function applyFree(
    r: FreeRoom | null,
    source: "push" | "sync" | "reply" | "early",
    at = performance.now(),
    blocked = false,
  ) {
    const previous = free.value;
    const notice = blocked ? r : null;
    try {
      const received = r?.game;
      if (
        r &&
        (!accepts(r.game) ||
          (!originalOnly &&
            offers.value.length &&
            !offers.value.some((o) => o.game === received)) ||
          !matchesRoom(r, r.epoch))
      )
        throw Error("房间投影不匹配");
      const buffering = source === "early" || (!previous && originalOnly && source === "push");
      const prior = pendingRoom === undefined ? (previous ?? undefined) : pendingRoom;
      if (originalOnly) {
        if (!previous && !buffering && (source !== "sync" || r?.phase !== "playing")) return stop();
        r = mergeOriginal(prior, r);
      } else if (prior === null) {
        // 首次同步前已离席，本批迟到帧不能重新开桌。完整权限仍可返回大厅。
        r = null;
      } else if (prior && r) {
        const sameRoom = prior.roomId === r.roomId;
        if (
          prior.phase !== "playing" &&
          prior.phase === r.phase &&
          sameSeat(prior, r) &&
          r.readyEpoch < prior.readyEpoch
        ) {
          r = prior;
        } else if (
          sameRoom &&
          prior.epoch === r.epoch &&
          prior.gameId &&
          prior.gameId === r.gameId
        ) {
          r = mergeOriginal(prior, r);
        } else if (sameRoom && (r.epoch < prior.epoch || r.version < prior.version)) {
          r = prior;
        } else if (pendingRoom && source === "sync" && (!sameRoom || r.version <= prior.version)) {
          // 同步回执不能覆盖推送中已切换的房间或新局。
          r = prior;
        }
      }
      // 只随已采纳的同轮整帧保留一个标记，直到同步或操作收尾。
      if (!prior || !r || !sameRound(prior, r)) pendingNotice = false;
      if (notice && r && !originalOnly && r.phase !== "playing" && sameRound(notice, r))
        pendingNotice = true;
      if (previous && r === previous && !buffering && pendingRoom === undefined) return;
      if (r?.phase === "playing") r = boundClock(prior, r, at);
      if (buffering) {
        pendingRoom = r;
        return;
      }
      pendingRoom = undefined;
      if (!r && originalOnly) return stop();
      // 同一轮旁席的在线状态变化不缩短等待。换席、换局或本人已确认后拒收上轮迟回。
      if (
        !previous ||
        !r ||
        !sameRound(previous, r) ||
        r.members.some((m) => m.seat === previous.self && m.ready)
      ) {
        confirmationRound++;
        confirmation.clear();
      }
      revision++;
      if (r) epoch.value = r.epoch;
      if (r) receiveWatch(null);
      // 早到帧已经并入 pendingRoom，由同步回执统一标为恢复，避免回放旧动画。
      restoredFrame.value = source === "sync" || reconnecting.value;
      free.value = r;
      offline.value = false;
      social.transition(previous, r);
      lobby.transition(previous, r);
      // 同版普通推送会重建对象，不能抹掉刚显示的未开局提示。
      const unchanged = previous && r && previous.version === r.version && sameRound(previous, r);
      if (error.value !== startPending || !unchanged || confirmation.remaining.value)
        error.value = "";
    } catch {
      interrupted();
    }
  }
  function apply(r: Room | null) {
    if (originalOnly) {
      // 仅同步回执允许进入原局，此后只跟随同房、同局、同席的在局或终局投影。
      if (
        !r?.gameId ||
        !r.members.some((m) => m.seat === r.self) ||
        (!room
          ? r.phase !== "playing"
          : room.roomId !== r.roomId ||
            room.gameId !== r.gameId ||
            room.self !== r.self ||
            r.phase === "waiting")
      ) {
        stop();
        return;
      }
    }
    if (
      room &&
      r &&
      room.roomId === r.roomId &&
      (r.version < room.version || (r.version === room.version && r.serverTime <= room.serverTime))
    )
      return;
    revision++;
    try {
      scene.value = present(r);
      room = r;
      offline.value = false;
      error.value = "";
    } catch {
      interrupted();
    }
  }
  const start = () => connect(false);
  async function takeover() {
    if (conflict.value && !pending.value) await connect(true);
  }
  async function connect(replace: boolean, resume = false) {
    if (pending.value || (identity.remaining.value && !resume)) return;
    if (Date.now() < retryAt) {
      error.value = `${Math.ceil((retryAt - Date.now()) / 1000)} 秒后可重新同步`;
      return;
    }
    if (!resume) stop();
    closed = false;
    pending.value = true;
    if (!resume) error.value = "正在连接…";
    const request = new AbortController();
    boot = request;
    const budget = 9000;
    const timeout = window.setTimeout(() => request.abort(), budget);
    let fetching = true;
    try {
      const invitationIntent = readIntent?.();
      const { headers } = await csrf(request.signal);
      fetching = false;
      if (closed || request !== boot) return;
      request.signal.throwIfAborted();
      const client = io({
        autoConnect: false,
        forceNew: true,
        reconnection: false,
        timeout: 8000,
        transports: ["websocket"],
        auth: {
          csrfToken: headers["X-CSRF-Token"],
          ...(game === "six" || game === "seven"
            ? { catalog: game, publicView: 1, d1SeatActions: 1 }
            : {}),
          ...(invitationIntent ? { invitationIntent } : {}),
          ...(resume && unconfirmed ? { receipt: unconfirmed.id } : {}),
          ...(replace ? { takeover: true } : {}),
        },
      });
      socket = client;
      if (game === "six" || game === "seven") {
        client.on("room:watch", (update: unknown) => {
          if (closed || client !== socket || !viewConfirmed) return;
          receiveWatch(update);
          if (!watching.value) lobby.foreground();
        });
        client.on("web:changed", () => {
          if (!closed && client === socket && scope.value === "full") lobby.changed();
        });
        client.on("room:history", (update: unknown) => {
          if (!closed && client === socket && (!scope.value || social.enabled.value))
            social.receiveHistory(update);
        });
        client.on("room:talk", (update: unknown) => {
          if (!closed && client === socket && (!scope.value || social.enabled.value))
            social.receiveTalk(update);
        });
      }
      client.on("connect", () => {
        if (closed || client !== socket) return;
        pending.value = false;
        send({ kind: "refresh" });
      });
      if (game)
        client.on(roomEvents.state, (r: FreeRoom | null, notice?: string) => {
          if (closed || client !== socket) return;
          const blocked = notice === "START_PENDING";
          const at = performance.now();
          // 页面资格可能高于本连接。首个同步确认前不向界面发布推送。
          if (!scope.value && (!pageRestricted || reconnecting.value)) {
            if (early.length >= 32) return interrupted();
            early.push({ room: r, at, blocked });
            return;
          }
          if (blocked && r && !acceptsNotice(free.value, r)) return;
          applyFree(r, "push", at, blocked);
          showStartNotice();
        });
      else
        client.on(roomEvents.state, (r: Room | null) => {
          if (closed || client !== socket) return;
          if (originalOnly && !room) awaitingSync = r;
          else apply(r);
        });
      client.on("room:ended", (reason: unknown) => {
        if (closed || client !== socket) return;
        if (reason === "unavailable") return lostTransport();
        if (reason === "takeover") {
          stop();
          conflict.value = true;
          error.value = "原席已转到另一台设备。";
        } else if (reason === "revoked") {
          stop();
          recheck();
        }
      });
      client.on("disconnect", (reason) => {
        if (closed || client !== socket) return;
        if (reason === "io server disconnect") {
          // 明确的撤权或换端已由 room:ended 处理。单独收到断开只允许本人只读恢复。
          if (shared) return lostTransport();
          stop();
          recheck();
          return;
        }
        if (
          reason === "transport close" ||
          reason === "transport error" ||
          reason === "ping timeout"
        )
          return lostTransport();
        interrupted();
      });
      client.on("connect_error", (e) => {
        if (closed || client !== socket) return;
        if (e.message === "原席已在其他端连接") {
          // 短断时旧传输可能尚在退场，等服务器自行释放。决不自动接管。
          if (resume) {
            conflictSince ??= performance.now();
            // 原传输在服务器结束心跳前可能仍然在线。等待它自然关闭，不代替玩家接管。
            if (performance.now() - conflictSince < 45000) return lostTransport();
          }
          stop();
          conflict.value = true;
          error.value = e.message;
          return;
        }
        if (e.message === "未授权") {
          if (
            shared &&
            "data" in e &&
            e.data &&
            typeof e.data === "object" &&
            "code" in e.data &&
            e.data.code === "AUTH_UNAVAILABLE"
          )
            return lostTransport();
          const until = shared && "data" in e && identity.wait(e.data);
          if (until) {
            retryAt = until;
            return lostTransport();
          }
          stop();
          recheck();
          return;
        }
        lostTransport();
      });
      client.connect();
    } catch (e) {
      if (closed || request !== boot) return;
      if (e instanceof CommunityClosed) {
        stop();
        recheck();
        return;
      }
      if (e instanceof Unavailable && e.retryAt > Date.now()) retryAt = e.retryAt;
      if (
        fetching &&
        shared &&
        (e instanceof TypeError || e instanceof Unavailable || request.signal.aborted)
      )
        return lostTransport();
      interrupted();
      error.value = Date.now() < retryAt ? messages.RATE_LIMITED : messages.UNAVAILABLE;
    } finally {
      window.clearTimeout(timeout);
    }
  }
  type FreeReply =
    | Exclude<Reply, { ok: true }>
    | {
        ok: true;
        room: FreeRoom | null;
        offers?: unknown;
        scope?: unknown;
        viaDiscord?: unknown;
        webLobby?: true;
        roomSocial?: true;
        watch?: unknown;
        renew?: true;
        receipt?: "confirmed" | "missing";
      };
  function openFree(request: Extract<FreeRequest, { type: "create" }>): Promise<OpenResult> {
    if (
      !game ||
      !canCreate(request) ||
      opening ||
      closed ||
      !socket?.connected ||
      pending.value ||
      offline.value ||
      uncertain.value ||
      free.value
    )
      return Promise.resolve("declined");
    return new Promise((resolve) => {
      opening = resolve;
      try {
        sendFree(request);
      } catch {
        interrupted();
      }
    });
  }
  function sendFree(
    request: FreeRequest | { type: "sync" } | { type: "watchExit" },
    reject?: () => void,
    sync?: {
      blocked?: Pick<FreeRoom, "roomId" | "gameId">;
      priorReady?: Extract<FreeRequest, { type: "ready" | "again" }>;
      change?: boolean;
      renewed?: boolean;
      quiet?: boolean;
    },
  ) {
    const client = socket;
    if (
      !game ||
      !client?.connected ||
      closed ||
      pending.value ||
      uncertain.value ||
      (offline.value && request.type !== "sync")
    )
      return;
    if (request.type === "create" && !canCreate(request)) return;
    if (request.type !== "sync" && (request.type === "watchExit") !== !!watching.value) return;
    const confirming =
      shared && (request.type === "again" || (request.type === "ready" && request.ready));
    if (request.type === "ready" || request.type === "again") {
      const r = free.value;
      if (
        !r ||
        request.roomId !== r.roomId ||
        request.gameId !== r.gameId ||
        r.phase !== (request.type === "ready" ? "waiting" : "finished") ||
        request.readyEpoch !== r.readyEpoch
      )
        return reject?.();
      // 不自动给旧按钮补上新一轮的同意。展示的规则、轮次和实际点击必须一致。
      if (
        (request.type === "again" || request.ready) &&
        r.socialEnabled !== request.socialEnabled
      ) {
        error.value = socialChanged;
        return reject?.();
      }
    }
    if (confirming && confirmation.remaining.value) return;
    const round = confirmationRound;
    if (request.type === "act" || (originalOnly && request.type !== "sync")) {
      const current = free.value;
      if (
        !current ||
        (request.type !== "act" && request.type !== "leave") ||
        request.roomId !== current.roomId ||
        request.gameId !== current.gameId
      )
        return;
      if (
        request.type === "act" &&
        (current.phase !== "playing" ||
          request.expectedVersion !== current.stateVersion ||
          !(performance.now() < windowEnd))
      )
        return;
    }
    const before = revision;
    if (request.type !== "sync" && request.type !== "watchExit")
      unconfirmed = {
        id: request.actionId,
        type: request.type,
        ...(request.type === "change" && request.accept ? { change: request.game } : {}),
        ...(request.type === "act"
          ? { version: request.expectedVersion, gameId: request.gameId }
          : {}),
      };
    // 静默读不锁按钮，玩家后发的操作取代仍在途的读，旧回执不能释放新操作的锁。
    const sequence = ++requestSequence;
    if (!sync?.quiet) {
      pending.value = true;
      if (!reconnecting.value) error.value = "";
      sending.value =
        request.type === "sync" || request.type === "watchExit"
          ? ""
          : request.type === "act"
            ? "操作"
            : "房间";
    }
    let settled = false;
    const receive = (timeout: Error | null, reply: FreeReply) => {
      if (closed || settled || socket !== client || sequence !== requestSequence) return;
      settled = true;
      pending.value = false;
      if (lobbySync) {
        lobbySync = false;
        queueMicrotask(() => {
          if (socket === client) syncAfterLobby();
        });
      }
      if (timeout || !reply || (!reply.ok && reply.code === "UNAVAILABLE")) {
        if (shared) return lostTransport();
        return interrupted();
      }
      if (request.type !== "sync" && (reply.ok || reply.code !== "SESSION_CHANGED"))
        unconfirmed = undefined;
      sending.value = "";
      if (reply.ok === true) {
        if (request.type === "watchExit") {
          receiveWatch(null);
          lobby.foreground();
          return;
        }
        if (request.type === "sync") {
          const granted = pageRestricted ? "original" : reply.scope;
          if (granted !== "full" && granted !== "original") return interrupted();
          // 受限原席只能回到原局。完整会话则以服务器在断线期间裁定的最新状态为准。
          const target = free.value;
          if (reconnecting.value && synced) {
            // 断网时同浏览器可换号。首个确认的大厅、原房和本人席位不能被另一账号的场景覆盖。
            // 仅认可本人已经同意，或明确发起但回执丢失的整队换桌。新玩法仍需服务端确认原房、相应席位与新代次。
            const sameOwner = (r: FreeRoom | null) => {
              if (!r) return true;
              if (!target) return !!readIntent?.() || unconfirmed?.type === "create";
              if (target.roomId !== r.roomId) return false;
              if (target.game === r.game && target.self === r.self) return true;
              // 末席同意后可能已有好友补位。只认原房压缩后的本人席号和已确认的同意。
              if (
                target.phase !== "finished" ||
                r.epoch <= target.epoch ||
                r.members.length < target.members.length ||
                r.self !== target.members.filter((m) => m.seat < target.self).length
              )
                return false;
              if (r.game === "fuse" && target.game === "fuse") return true;
              return (
                (target.change?.game === r.game && target.change.approved.includes(target.self)) ||
                (unconfirmed?.change === r.game && reply.receipt === "confirmed")
              );
            };
            const valid = (r: FreeRoom | null) => {
              if (!r) return granted === "full";
              if (!target) return true;
              if (r.version < target.version || r.epoch < target.epoch) return false;
              if (!sameSeat(target, r)) return granted === "full" && r.epoch > target.epoch;
              return (
                target.phase !== "playing" ||
                r.phase === "finished" ||
                (r.phase === "playing" && r.stateVersion >= target.stateVersion)
              );
            };
            if (
              !sameOwner(reply.room) ||
              !valid(reply.room) ||
              early.some(({ room }) => !sameOwner(room))
            ) {
              stop();
              recheck();
              return;
            }
            if (granted === "original" && reply.room?.phase !== "playing") return interrupted();
          }
          // 在线复核可收窄到本人原局。该连接不得靠同步重新取得大厅权限。
          if (scope.value === "original" && granted !== "original") return interrupted();
          viaDiscord.value = shared && granted === "full" && reply.viaDiscord === true;
          scope.value = granted;
          originalOnly = granted === "original";
          if (originalOnly) {
            offers.value = [];
          } else if (shared) {
            // 网页和服务分步更新。六款页面可接收完整首发目录，缺项、混用或额外玩法仍拒绝。
            const accepted =
              checkedOffers(reply.offers, catalog) ??
              (game === "six" ? checkedOffers(reply.offers, launchGames) : null);
            if (!accepted) return interrupted();
            offers.value = accepted;
          } else if (game) {
            offers.value = [{ game, mode: "free", preset: "standard", label: "标准" }];
          }
          for (const { room, at, blocked } of early.splice(0)) {
            if (blocked && room && !acceptsNotice(reply.room, room)) continue;
            applyFree(room, "early", at, blocked);
            if (closed) return;
          }
        }
        if (
          before === revision ||
          (reply.room &&
            free.value &&
            reply.room.roomId === free.value.roomId &&
            reply.room.version > free.value.version)
        )
          applyFree(reply.room, request.type === "sync" ? "sync" : "reply");
        if (!closed && request.type === "sync") {
          const wasWatching = !!watching.value;
          const full = (game === "six" || game === "seven") && scope.value === "full";
          receiveWatch(reply.watch, full && reply.webLobby === true);
          social.bind(client, full && reply.roomSocial === true);
          lobby.bind(client, full && reply.webLobby === true);
          if (wasWatching && !watching.value) lobby.foreground();
        }
        showStartNotice();
        if (request.type === "sync") {
          const blocked = sync?.blocked;
          const priorReady = sync?.priorReady;
          if (
            priorReady &&
            free.value?.roomId === priorReady.roomId &&
            free.value.gameId === priorReady.gameId &&
            free.value.phase !== "playing" &&
            free.value.socialEnabled !== priorReady.socialEnabled
          )
            error.value = socialChanged;
          if (
            blocked &&
            free.value?.roomId === blocked.roomId &&
            free.value.gameId === blocked.gameId &&
            free.value.phase !== "playing"
          )
            error.value = sync?.change
              ? "暂时无法换游戏，已保留原桌。请等队友全部在线后再试。"
              : startPending;
          if (!closed) synced = true;
          if (!closed && reconnecting.value) {
            stableAt = performance.now() + 3500;
            reconnecting.value = false;
            offline.value = false;
            conflictSince = undefined;
            if (error.value !== startPending) error.value = "";
          }
          if (!closed && unconfirmed) {
            const current = free.value;
            // 同一手操作丢包后，牌桌仍等着旧连接的回执。只重建这一次输入，不自动补发。
            const unchanged =
              unconfirmed.type === "act" &&
              current?.phase === "playing" &&
              current.gameId === unconfirmed.gameId &&
              current.stateVersion === unconfirmed.version;
            if (reply.receipt !== "confirmed" && (unchanged || reply.receipt === "missing")) {
              if (unchanged) inputEpoch.value++;
              error.value = "上一操作未确认，已同步最新进度，请按当前局面继续。";
            }
            unconfirmed = undefined;
          }
        } else if (reply.renew === true && !renewing) {
          // 只让浏览器接收续期 Cookie。网络失败不改变已确认的对局，也不重发命令。
          renewing = true;
          void gateway
            .session(AbortSignal.timeout(8000))
            .finally(() => {
              renewing = false;
            })
            .catch(() => {});
        }
        if (request.type === "create") {
          if (free.value && free.value.game === request.game) {
            complete("opened");
          } else interrupted();
        }
        return;
      }
      if (reply.code === "SESSION_CHANGED") {
        if (request.type === "create") complete("unknown");
        // 正常换签不转移连接。最多补读一次，旧回包已封口，绝不重发原写入。
        if (sync?.renewed) interrupted();
        else sendFree({ type: "sync" }, undefined, { ...sync, renewed: true });
        return;
      }
      if (
        confirming &&
        reply.code === "RATE_LIMITED" &&
        (round !== confirmationRound || confirmation.wait(reply))
      ) {
        reject?.();
        showStartNotice();
        return;
      }
      if (reply.code === "UNAUTHORIZED") {
        stop();
        recheck();
        return;
      }
      if (request.type === "sync") {
        if (shared && reply.code === "RATE_LIMITED") {
          // 前台补读未获配额时，原连接仍正常收帧。首读未成功则继续等待重连。
          if (sync?.quiet) return;
          return lostTransport();
        }
        interrupted();
        return;
      }
      if (request.type === "create") {
        complete("declined");
        if (identity.wait(reply)) {
          reject?.();
          pendingNotice = false;
          return;
        }
      }
      if (reply.code === "STALE" || reply.code === "ROOM_UNAVAILABLE") {
        // 明确未受理，先收回锁，再同步；不补发原命令。
        reject?.();
        sendFree(
          { type: "sync" },
          undefined,
          (confirming || request.type === "change") && reply.code === "ROOM_UNAVAILABLE"
            ? { blocked: request, change: request.type === "change" }
            : confirming && reply.code === "STALE"
              ? { priorReady: request }
              : undefined,
        );
        return;
      }
      pendingNotice = false;
      reject?.();
      error.value = messages[reply.code] ?? messages.UNAVAILABLE;
    };
    client.timeout(8000).emit(roomEvents.command, request, receive);
  }
  function send(a: Intent) {
    dispatch(a);
  }
  function dispatch(a: Intent, refusedGame?: string | null) {
    if (pending.value) return;
    if (originalOnly && a.kind !== "refresh" && a.kind !== "leave" && a.kind !== "act") return;
    if (a.kind === "refresh" && !socket?.connected) {
      if (originalOnly) return;
      void start();
      return;
    }
    if (!socket?.connected || (offline.value && a.kind !== "refresh")) return;
    if (game && a.kind === "refresh") return sendFree({ type: "sync" });
    if (game && (a.kind !== "join" || free.value || viaDiscord.value || lobby.enabled.value))
      return;
    if (a.kind === "again" && scene.value.kind === "result" && scene.value.confirmed) return;
    if (a.kind === "join") {
      if (room) return;
      const url = invitationUrl(a.link, location.origin);
      if (!url) {
        error.value = messages.ROOM_UNAVAILABLE;
        return;
      }
      pending.value = true;
      sending.value = "加入房间";
      try {
        location.assign(url);
      } catch {
        pending.value = false;
        sending.value = "";
        error.value = messages.ROOM_UNAVAILABLE;
      }
      return;
    }
    const client = socket;
    if (a.kind !== "refresh" && typeof crypto.randomUUID !== "function") {
      error.value = "请使用支持安全连接的新版浏览器。";
      return;
    }
    const payload = command(a, room);
    if (!payload) return;
    sending.value =
      payload.type === "act"
        ? payload.action.type === "play"
          ? "出牌"
          : "质疑"
        : payload.type === "ready"
          ? payload.ready
            ? "准备"
            : "取消准备"
          : payload.type === "again"
            ? "再来一局"
            : payload.type === "create"
              ? "创建房间"
              : payload.type === "leave"
                ? "离开房间"
                : "";
    const before = revision;
    let settled = false;
    pending.value = true;
    error.value = "";
    // 不在离线队列中保存或重发写入。回执不确定时只允许同步。
    client
      .timeout(8000)
      .emit(roomEvents.command, payload, (timeout: Error | null, reply: Reply) => {
        if (closed || socket !== client || settled) return;
        settled = true;
        pending.value = false;
        if (
          timeout ||
          !reply ||
          (!reply.ok && reply.code === "UNAVAILABLE" && payload.type !== "sync")
        ) {
          interrupted();
          return;
        }
        sending.value = "";
        if (reply.ok && originalOnly && !room) {
          const pushed = awaitingSync;
          awaitingSync = undefined;
          apply(reply.room);
          if (!closed && pushed !== undefined) apply(pushed);
          return;
        }
        if (reply.ok) {
          // 推送可能先于较旧回执到达，避免已离开的桌或已结束的局被旧回执复活。
          if (
            before === revision ||
            (room && reply.room?.roomId === room.roomId && reply.room.version > room.version)
          )
            apply(reply.room);
          // 同版同步可能不会触发 apply，仍以当前最新投影结束等待。
          if (!closed && refusedGame !== undefined) {
            if (!room) error.value = "当前没有可恢复的座位，已返回大厅。";
            else if (
              room.gameId === refusedGame &&
              scene.value.kind === "result" &&
              !scene.value.confirmed
            )
              error.value = "再来一局未生效。请核对最新进度后重新选择。";
          }
          return;
        }
        if (reply.code === "UNAUTHORIZED") {
          stop();
          recheck();
          return;
        }
        if (payload.type === "sync") {
          interrupted();
          if (reply.code === "ROOM_UNAVAILABLE" || reply.code === "STALE") {
            error.value = "未能同步房间进度。请重新同步或返回核验身份。";
            return;
          }
        } else if (
          payload.type === "again" &&
          (scene.value.kind !== "result" ||
            room?.gameId !== payload.gameId ||
            scene.value.confirmed)
        ) {
          // 已离席、开新局或已确认，旧拒绝不能覆盖新场景。
          return;
        } else if (reply.code === "STALE" || reply.code === "ROOM_UNAVAILABLE") {
          dispatch({ kind: "refresh" }, payload.type === "again" ? payload.gameId : undefined);
          return;
        }
        error.value = messages[reply.code] ?? messages.UNAVAILABLE;
      });
  }
  return {
    background,
    foreground,
    reconnecting,
    inputEpoch,
    openFree,
    identityWait: identity.remaining,
    confirmationWait: confirmation.remaining,
    scope,
    viaDiscord,
    watching,
    lobby,
    social,
    room: free,
    restoredFrame,
    epoch,
    offers,
    sendFree,
    scene,
    offline,
    pending,
    sending,
    uncertain,
    error,
    start,
    stop,
    send,
    conflict,
    takeover,
  };
}

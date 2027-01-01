import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { type RoomReply, type RoomView, roomEvents } from "@odysseia/core/room";
import { type AuthAdapter, type DiscordIdentity, renewalDue } from "@odysseia/core/server";
import type { GameEngine } from "@odysseia/game-sdk";
import type { FastifyInstance } from "fastify";
import { Server, type Socket } from "socket.io";
import { clubChannels } from "./club-channels.js";
import type { Config } from "./config.js";
import { consumeFourBinding } from "./four.js";
import type { PrivateDirectory, WatchTicket } from "./friend-entry.js";
import { hash, type Player, PrivateRooms } from "./rooms.js";
import type { Services } from "./services.js";
import type { registerWeb } from "./web.js";

type Round = Pick<RoomView, "roomId" | "readyEpoch">;
type Current = (() => boolean) & { signal: AbortSignal; onReplay: () => void; receipt?: unknown };
type EndReason = "takeover" | "revoked" | "unavailable";
type Published = Round & {
  gameId: string | null;
  self: number;
  phase: RoomView["phase"];
  game?: unknown;
  change?: { game: string };
};
type Outcome =
  | Exclude<RoomReply, { ok: true }>
  | {
      ok: true;
      room: Published | null;
      renew?: true;
      scope?: "full" | "original";
      viaDiscord?: true;
      webLobby?: true;
      roomSocial?: true;
      watch?: { packet: unknown; epoch: number; version: number };
      receipt?: "confirmed" | "missing";
    };
type Runtime = Pick<
  PrivateRooms<unknown>,
  "start" | "pause" | "pulse" | "joinDigest" | "onChange"
> & {
  presence(id: string, online: boolean, continuity?: string): Promise<void>;
  onStartPending?(ids: string[], blocked: Round): void;
  receive?(
    player: Player,
    input: unknown,
    current: Current,
    verify: () => Promise<boolean>,
    receivedAt: number,
  ): Promise<Outcome>;
  schedulePulse?(onError: () => void): void;
  directory?(online: () => number, allowWatch?: boolean): PrivateDirectory;
  identityAlive?(owner: string, roomId: string, gameId: string): boolean;
  identitySpeech?(owner: string, roomId: string, gameId: string): boolean;
  onWatchChange?(roomId: string): void;
  assertRestored?(): number;
  view(owner: string): Published | null;
  publishableView(owner: string): Published | null | undefined;
  command(player: Player, input: unknown, current: Current): Promise<Outcome>;
};
type Confirmation = { id: string; denied: (id: string) => void };
type Temporary = number | "AUTH_UNAVAILABLE";
type Report = (reason: Temporary) => void;
export type FreeFactory = (
  journal: NonNullable<Services["rooms"]>,
  clock: () => number,
  eligible: (ids: string[], report?: Report, confirm?: Confirmation) => Promise<boolean>,
  viaDiscord?: boolean,
) => Runtime;

interface Grant {
  player: Player;
  sessionId: string;
  discordId: string;
  authVersion: number;
  webVersion: string | undefined;
  validUntil: number;
  expiresAt: number;
}

// 同一摘要的授权期限固定。换签、注销会通知在途操作，自然到期则须在生效前主动核时。
function authorized(grant: Grant, check?: { current(): boolean }) {
  return Date.now() < grant.validUntil && check?.current() !== false;
}

interface Link extends Grant {
  observer?: { ticket: WatchTicket; round: string; epoch: number; version: number };
  socket: Socket;
  cookie: string;
  busy: number;
  presenceReady: boolean;
  history?: () => void;
  lost: AbortController;
  originalGame: string | null;
  remaining: number;
  since: number;
}
async function installedEngine(): Promise<GameEngine<unknown> | undefined> {
  const key: string = "@odysseia/bluff-deck";
  const entry = new URL(import.meta.resolve(key));
  if (!existsSync(entry)) return;
  const loaded = await import(entry.href);
  const engine: GameEngine<unknown> = loaded.bluffEngine;
  if (!engine || typeof engine.init !== "function") throw Error("Y-0.3 引擎导出不匹配");
  return engine;
}
export function mountRooms<S>(
  app: FastifyInstance,
  config: Config,
  services: Services,
  adapter?: AuthAdapter,
  provided?: GameEngine<S>,
  free?: FreeFactory,
) {
  const boundFour = !!free && consumeFourBinding(free, config, services, adapter);
  if (services.catalog === "seven" && !boundFour) throw Error("七款仅允许已绑定的专用宿主");
  if (free && !boundFour) {
    if (
      provided ||
      config.mode !== "test" ||
      config.oauth.mode !== "isolated" ||
      config.host !== "127.0.0.1" ||
      adapter?.kind !== "fixture" ||
      !services.rooms ||
      !services.auth
    )
      throw Error("新桌仅允许独占本机隔离测试通道");
  }
  const auth = services.auth;
  let closing = false;
  let restoring: Promise<void> | undefined;
  let draining: Promise<void> | undefined;
  const inFlight = new Map<Promise<Outcome>, Link>();
  let rooms: Runtime | undefined;
  const links = new Map<string, Link>();
  const discord = services.discord;
  let directory: PrivateDirectory | undefined;
  let club: ReturnType<typeof clubChannels> | undefined;
  function hasSix(socket: Socket) {
    const catalog = socket.handshake.auth?.catalog;
    return catalog === "six" || (services.catalog === "seven" && catalog === "seven");
  }
  function canWatch(link: Link) {
    return (
      !!discord &&
      !link.originalGame &&
      hasSix(link.socket) &&
      link.socket.handshake.auth?.publicView === 1 &&
      directory?.features.includes("watch") === true
    );
  }
  function observe(link: Link, ticket: WatchTicket) {
    if (
      !canWatch(link) ||
      !canDisplay(link.socket, ticket.game) ||
      !connectedLink(link) ||
      !authorized(link) ||
      adapter?.qualified?.(link.cookie) === false ||
      !discord?.entry.valid(ticket, link.discordId)
    )
      return null;
    // 旧版观战页校验公开帧的完整字段集合。仅对明确支持逐席动作的连接发送新字段。
    const d1SeatActions = link.socket.handshake.auth?.d1SeatActions === 1;
    return directory?.observe(link.player.id, ticket, d1SeatActions) ?? null;
  }
  function watchFrame(link: Link) {
    const viewer = link.observer;
    if (!viewer) return null;
    const observed = observe(link, viewer.ticket);
    if (!observed) {
      delete link.observer;
      return null;
    }
    // 只标记这次订阅的轮次与送帧顺序。内部局号、命令版和席位信息不传给观众。
    if (observed.round !== viewer.round) {
      viewer.round = observed.round;
      viewer.epoch++;
    }
    return { packet: observed.packet, epoch: viewer.epoch, version: ++viewer.version };
  }
  // 目录能力只决定网页能展示什么。身份、入席和开局资格仍由原服务校验。
  function canDisplay(socket: Socket, game: unknown) {
    if (game === "fh5" || game === "fh8")
      return services.catalog === "seven" && socket.handshake.auth?.catalog === "seven";
    return hasSix(socket) || (game !== "fuse" && game !== "fog");
  }
  function compatible(socket: Socket, view: Published | null) {
    if (!view || !free) return view;
    if (!canDisplay(socket, view.game)) return null;
    if (!view.change || canDisplay(socket, view.change.game)) return view;
    const { change: _proposal, ...current } = view;
    return current;
  }
  function canAttach(socket: Socket, owner: string) {
    if (!free || (hasSix(socket) && services.catalog !== "seven")) return true;
    const view = rooms?.view(owner);
    return (
      canDisplay(socket, view?.game) &&
      (!links.has(owner) || canDisplay(socket, view?.change?.game))
    );
  }
  async function identify(cookie: string, identity?: DiscordIdentity) {
    if (!auth || !/^[A-Za-z0-9_-]{43}$/.test(cookie)) return null;
    const record = await auth.read(hash(cookie));
    if (!record || !identity || identity.discordId !== record.discordId) return null;
    const validUntil = Math.min(record.idleUntil, record.expiresAt);
    if (!Number.isSafeInteger(validUntil) || Date.now() >= validUntil) return null;
    return {
      player: {
        id: record.accountId,
        displayName: identity.displayName,
        ...(free && identity.avatarUrl ? { avatarUrl: identity.avatarUrl } : {}),
      },
      sessionId: record.sessionId,
      discordId: identity.discordId,
      authVersion: record.authVersion,
      // 只取服务端已核准的准入范围。角色顺序变化不等于权限变化。
      webVersion: discord?.web
        ? hash(
            JSON.stringify([
              record.authVersion,
              identity.policyVersion,
              identity.guildId,
              [...identity.roleIds].sort(),
            ]),
          )
        : undefined,
      validUntil,
      expiresAt: record.expiresAt,
    };
  }
  // 仅同一浏览器的常规续期。换号、重新授权、待接管连接均不能继承。
  function renew(previous: string, next: string, until: number) {
    if (closing || !free) return;
    club?.renew(hash(previous), hash(next));
    for (const link of links.values()) {
      if (link.cookie !== previous || !connectedLink(link) || !authorized(link)) continue;
      link.cookie = next;
      link.validUntil = Math.min(until, link.expiresAt);
      break;
    }
  }
  async function join(digest: string, cookie: string, identity: DiscordIdentity) {
    if (closing || !rooms) return false;
    const check = services.sessionChecks?.watch([hash(cookie)]);
    try {
      const grant = await identify(cookie, identity);
      if (!grant) return false;
      const current = () =>
        !closing && authorized(grant, check) && adapter?.qualified?.(cookie) !== false;
      if (!current()) return false;
      if (discord) {
        // 必须是该账号已完成查座握手的连接。绝不将旧网页房间定位符当成 Discord 邀请。
        const link = links.get(grant.player.id);
        if (!link || link.originalGame || link.sessionId !== grant.sessionId || !directory)
          return false;
        const same = () => current() && connectedLink(link) && link.cookie === cookie;
        if (!same()) return false;
        if (!hasSix(link.socket)) {
          const seat = directory.seat(grant.player.id);
          if (!seat || !canDisplay(link.socket, seat.game)) return false;
        }
        const t = await discord.entry.take(
          digest,
          grant.discordId,
          canWatch(link),
          (game: string) => canDisplay(link.socket, game),
          directory,
        );
        if (!t || !canDisplay(link.socket, t.game)) return false;
        const allowed = () => same() && discord.entry.valid(t, grant.discordId, directory);
        if (!allowed()) return false;
        if (t.kind === "watch") {
          if (!observe(link, t)) return false;
          const saved = await discord.entry.bindWatch(t, grant.sessionId, grant.expiresAt);
          if (!saved || !same() || !observe(link, saved)) return false;
          link.observer = { ticket: saved, round: "", epoch: 0, version: 0 };
          return true;
        }
        // 入队与个人网页到场分离。查座前已占原房名额，网页不能据链接创建或抢占新席。
        if (!(await directory.claim(grant.player, t, allowed))) return false;
        delete link.observer;
      } else if (!(await rooms.joinDigest(grant.player, digest, current))) return false;
      if (links.has(grant.player.id)) await rooms.presence(grant.player.id, true);
      return current();
    } finally {
      check?.close();
    }
  }
  function connectedLink(link: Link) {
    return links.get(link.player.id) === link && link.socket.connected;
  }
  async function local(link: Link, checkSession = false): Promise<boolean> {
    if (!authorized(link) || !connectedLink(link)) return false;
    const owner = link.player.id;
    const cookie = link.cookie;
    const record = await auth?.read(hash(cookie));
    // 大厅复核恰逢同会话续期时，旧摘要可能已失效，只按当前连接的后继摘要复读。
    if (checkSession && cookie !== link.cookie && !closing) return local(link, true);
    return (
      record?.accountId === owner &&
      (!checkSession ||
        (record.sessionId === link.sessionId &&
          record.discordId === link.discordId &&
          record.authVersion === link.authVersion)) &&
      authorized(link) &&
      connectedLink(link) &&
      (!link.originalGame || rooms?.view(owner)?.gameId === link.originalGame)
    );
  }
  async function qualify(cookie: string, reconnect = false, report?: Report, denied?: () => void) {
    const input = { cookie, requestId: randomUUID() };
    const decision = await adapter?.session(input);
    if (decision?.ok) {
      const grant = await identify(cookie, decision.identity);
      return grant ? { ...grant, originalGame: null } : null;
    }
    if (decision?.code === "AUTH_UNAVAILABLE") report?.(decision.code);
    if (decision?.code === "RATE_LIMITED") {
      const seconds = decision.retryAfterSeconds;
      report?.(
        typeof seconds === "number" && seconds > 0 && seconds * 1000 <= 8.64e15 - Date.now()
          ? Math.ceil(seconds)
          : 1,
      );
      // 只在已开局的离线原席尝试证明本人。本人查询本身受限时仍拒绝。
    }
    if (
      decision?.code === "UNAUTHORIZED" ||
      decision?.code === "SESSION_EXPIRED" ||
      decision?.code === "BANNED" ||
      decision?.code === "ROLE_REQUIRED"
    )
      denied?.();
    if (
      !reconnect ||
      !adapter?.originalSeat ||
      (decision?.code !== "ROLE_REQUIRED" &&
        decision?.code !== "AUTH_UNAVAILABLE" &&
        decision?.code !== "RATE_LIMITED")
    )
      return null;
    const previous = await auth?.read(hash(cookie));
    if (!previous || links.has(previous.accountId)) return null;
    const before = rooms?.view(previous.accountId);
    if (before?.phase !== "playing" || !before.gameId) return null;
    const proof = await adapter.originalSeat(input);
    if (!proof.decision.ok) return null;
    const grant = await identify(cookie, proof.decision.identity);
    const current = rooms?.view(previous.accountId);
    if (
      !grant ||
      current?.phase !== "playing" ||
      current.gameId !== before.gameId ||
      current.self !== before.self
    )
      return null;
    return { ...grant, originalGame: before.gameId };
  }
  async function eligible(ids: string[], report?: Report, confirm?: Confirmation) {
    const current = ids.map((id) => links.get(id));
    if (!current.every((link) => link !== undefined)) return false;
    const watch = () => services.sessionChecks?.watch(current.map((link) => hash(link.cookie)));
    const caller = boundFour ? confirm : undefined;
    const first = caller && current.find((link) => link.player.id === caller.id);
    let check = caller ? watch() : undefined;
    const active = () => current.every((link) => connectedLink(link) && authorized(link, check));
    try {
      // 四桌开局先固定全桌连接并登记失效。只向本次确认人返回其本人的限流。
      if (caller) {
        if (!check || !first || first.originalGame || closing || !active()) return false;
        let reason: Temporary | undefined;
        const grant = await qualify(
          first.cookie,
          false,
          (value) => {
            reason = value;
          },
          // 本人已明确失权时，旁席同时掉线也不能吞掉拒绝。
          () => caller.denied(first.player.id),
        );
        if (closing || !active()) return false;
        if (!grant) {
          if (reason && (await local(first)) && !closing && active()) report?.(reason);
          return false;
        }
        if (grant.player.id !== first.player.id) return false;
      }
      const checks = current.map(async (link) => {
        if (link === first) return true;
        if (link.originalGame) return false;
        const grant = await qualify(
          link.cookie,
          false,
          ids.length === 1 ? report : undefined,
          caller ? () => caller.denied(link.player.id) : undefined,
        );
        return grant?.player.id === link.player.id && connectedLink(link);
      });
      if (caller) {
        // 等所有旁席查完再返回，避免单席异常使其他席的明确拒绝迟于房间决策。
        const results = await Promise.allSettled(checks);
        if (results.some((result) => result.status === "rejected" || !result.value)) return false;
      } else if (!(await Promise.all(checks)).every(Boolean)) return false;
      // 等全桌资格查询结束再读本地会话，避免沿用等待期间已注销或换签的旧摘要。
      check ??= watch();
      if (!check && adapter?.kind === "discord") return false;
      const sessions = await Promise.all(current.map((link) => local(link)));
      // 早返回的席位也可能已换签或注销。最后同步核对连接和本轮读取期间的失效通知。
      return (
        sessions.every(Boolean) &&
        active() &&
        current.every((link) => adapter?.qualified?.(link.cookie) !== false)
      );
    } finally {
      check?.close();
    }
  }
  function initialize(csrf: ReturnType<typeof registerWeb>) {
    const journal = services.rooms;
    if (!journal || !auth || !adapter) return;
    let io: Server | undefined;
    let pulse: NodeJS.Timeout | undefined;
    let refresh: NodeJS.Timeout | undefined;
    let unsubscribe: (() => void) | undefined;
    let stopDiscord: (() => Promise<void>) | undefined;
    const background = new Set<Promise<void>>();
    function offline(link: Link, transient = false) {
      link.lost.abort();
      const { id } = link.player;
      if (links.get(id) !== link) return;
      if (!transient || !authorized(link) || adapter?.qualified?.(link.cookie) === false)
        club?.forget(id);
      links.delete(id);
      if (!closing)
        void rooms
          ?.presence(id, false, transient && authorized(link) ? hash(link.sessionId) : undefined)
          .catch(() => app.log.warn("掉线记录失败"));
    }
    // 仅向本连接说明主动结束的原因。传输中断不会产生接管或撤权事件。
    function end(socket: Socket, reason: EndReason) {
      if (!socket.connected) return;
      socket.emit("room:ended", reason);
      socket.disconnect(true);
    }
    function drop(link: Link, reason: EndReason) {
      offline(link, reason === "unavailable");
      end(link.socket, reason);
    }
    const start = async () => {
      if (closing) throw Error("停止中的房间不能启动");
      if (config.mode === "community" && adapter.kind === "discord" && !services.sessionChecks)
        throw Error("缺少会话失效通知");
      let runtime: Runtime;
      if (free) runtime = free(journal, Date.now, eligible, !!discord);
      else {
        const engine = provided ?? (await installedEngine());
        if (!engine) return;
        runtime = new PrivateRooms<unknown>(engine, journal, Date.now, eligible);
      }
      await runtime.start();
      rooms = runtime;
      if (config.mode === "community" && !runtime.assertRestored) throw Error("缺少房间恢复检查");
      const isolatedRooms = runtime.assertRestored?.();
      if (isolatedRooms) app.log.warn({ isolatedRooms }, "缺少停点的房间已隔离，保留原席待核验");
      if (discord && !closing) {
        if (!free || !runtime.directory) throw Error("缺少好友房间入口");
        directory = runtime.directory(
          () =>
            [...links.values()].filter((link) => connectedLink(link) && authorized(link)).length,
          services.catalog === "six" || services.catalog === "seven",
        );
        stopDiscord = await discord.listen(directory);
        if (
          (services.catalog === "six" || services.catalog === "seven") &&
          services.entryStore &&
          typeof directory.onLobby === "function"
        )
          club = clubChannels(
            directory,
            discord.entry,
            services.entryStore,
            discord.web,
            background,
          );
      }
      // 框架报告超时后，恢复写入仍可能在途。此时仅供关停保存，不能再接入玩家。
      if (closing) return;
      unsubscribe = adapter.onLoss?.((event) => {
        // 短断时也可能登出、撤销凭据或撤组，不能只清理在线连接。
        club?.invalidate(event);
        // 复用存储层同一组登记，覆盖仍在读身份或等待上线的握手。
        if ("revoked" in event) services.sessionChecks?.invalidate(event.revoked);
        for (const link of links.values()) {
          if ("revoked" in event) {
            // 重新授权并不转移原连接。显式注销按登录记录收回，其他设备的登录不受影响。
            if (
              event.sessionId
                ? link.sessionId !== event.sessionId
                : hash(link.cookie) !== event.revoked
            )
              continue;
            link.validUntil = 0;
            link.lost.abort();
          } else if (link.discordId !== event.role) continue;
          const room = runtime.view(link.player.id);
          if (room?.phase === "playing" && room.gameId) {
            if ("role" in event) link.originalGame = room.gameId;
            continue;
          }
          // 先将撤回意向排进房间，再允许新连接上线。不能依赖接管后的旧端断开回调。
          drop(link, "revoked");
        }
      });
      const refreshOnline = adapter.refreshOnline;
      if (refreshOnline) {
        refresh = setInterval(() => {
          for (const link of links.values()) {
            if (closing || !connectedLink(link) || !authorized(link)) continue;
            const task = refreshOnline(link.cookie).catch(() => app.log.warn("在线资格复核失败"));
            background.add(task);
            void task.finally(() => background.delete(task));
          }
        }, 60_000);
        refresh.unref();
      }
      io = new Server(app.server, {
        transports: ["websocket"],
        serveClient: false,
        maxHttpBufferSize: 4096,
        allowRequest: (req, next) => next(null, req.headers.origin === config.origin),
      });
      const pending = new WeakMap<Socket, { link: Link; finish: () => boolean }>();
      io.use((socket, next) => {
        const cookies = app.parseCookie(socket.request.headers.cookie ?? "");
        const value = cookies.od_session;
        if (!value || !csrf(cookies.od_pre, socket.handshake.auth?.csrfToken))
          return next(Error("未授权"));
        // 授权通过到连接事件仍可能跨越一次换签。只有尚未失效的握手可以接管。
        const check = services.sessionChecks?.watch([hash(value)]);
        let open = true;
        function finish() {
          if (!open) return false;
          open = false;
          socket.conn?.off("close", finish);
          const valid = check?.current() !== false;
          check?.close();
          return valid;
        }
        socket.conn?.once("close", finish);
        function deny(reason = "未授权") {
          finish();
          next(Error(reason));
        }
        let reason: Temporary | undefined;
        void qualify(value, true, (value) => {
          reason = value;
        })
          .then((grant) => {
            // 仍拒绝握手。仅给同一次有效核验返回等待提示，不接管、不再触发本人查询。
            if (boundFour && reason && !grant && !closing && finish())
              return next(
                Object.assign(Error("未授权"), {
                  data:
                    typeof reason === "number"
                      ? { code: "RATE_LIMITED", retryAfterSeconds: reason }
                      : { code: reason },
                }),
              );
            if (!grant || !open || closing || !authorized(grant, check)) return deny();
            // 查座必须在检查冲突、接管及发布原席前核对本人，包括仅可恢复原局的连接。
            const { invitationIntent, csrfToken } = socket.handshake.auth;
            if (
              invitationIntent !== undefined &&
              !csrf(cookies.od_pre, csrfToken, {
                proof: invitationIntent,
                discordId: grant.discordId,
              })
            )
              return deny();
            if (
              !canAttach(socket, grant.player.id) ||
              (links.has(grant.player.id) &&
                (grant.originalGame || socket.handshake.auth?.takeover !== true))
            )
              return deny("原席已在其他端连接");
            const link = {
              socket,
              ...grant,
              cookie: value,
              busy: 0,
              presenceReady: false,
              lost: new AbortController(),
              remaining: 20,
              since: Date.now(),
            };
            pending.set(socket, { link, finish });
            next();
          })
          .catch(() => deny());
      });
      async function send(link: Link, blocked?: Round): Promise<void> {
        const cookie = link.cookie;
        const check = services.sessionChecks?.watch([hash(cookie)]);
        try {
          if (!(await local(link)) || !authorized(link, check)) {
            // 只有正常续期能原地更新连接。丢弃旧读，按后继会话重新取当前视图。
            if (!closing && link.cookie !== cookie && connectedLink(link))
              return send(link, blocked);
            drop(link, closing ? "unavailable" : "revoked");
            return;
          }
          const raw = runtime.publishableView(link.player.id);
          if (link.observer && !blocked) {
            const next = watchFrame(link);
            link.socket.emit("room:watch", next);
            if (next || !raw) return;
          }
          const view = raw === undefined ? undefined : compatible(link.socket, raw);
          if (blocked) {
            if (
              view?.roomId === blocked.roomId &&
              view.readyEpoch === blocked.readyEpoch &&
              view.phase !== "playing"
            )
              link.socket.emit(roomEvents.state, view, "START_PENDING");
          } else if (view !== undefined) {
            link.socket.emit(roomEvents.state, view);
            link.history?.();
          }
        } finally {
          check?.close();
        }
      }
      function notify(ids: string[], blocked?: Round) {
        for (const id of ids) {
          const link = links.get(id);
          if (link?.observer && directory?.seat(id)) {
            delete link.observer;
            if (link.presenceReady) link.socket.emit("room:watch", null);
          }
          if (link?.presenceReady) void send(link, blocked).catch(() => drop(link, "unavailable"));
        }
      }
      runtime.onChange = notify;
      if (directory?.features.includes("watch")) {
        runtime.onWatchChange = (roomId) => {
          for (const link of links.values()) {
            if (link.presenceReady && link.observer?.ticket.roomId === roomId)
              void send(link).catch(() => drop(link, "unavailable"));
          }
        };
      }
      if (boundFour) runtime.onStartPending = notify;
      io.on("connection", (socket) => {
        const entry = pending.get(socket);
        pending.delete(socket);
        if (
          !entry?.finish() ||
          closing ||
          !socket.connected ||
          !authorized(entry.link) ||
          (!entry.link.originalGame && adapter.qualified?.(entry.link.cookie) === false)
        ) {
          end(socket, closing ? "unavailable" : "revoked");
          return;
        }
        const { link } = entry;
        const id = link.player.id,
          old = links.get(id);
        // 补上握手与连接事件之间的竞态。显式接管也必须先通过来源、预会话和身份核验。
        if (
          !canAttach(socket, id) ||
          (old && (link.originalGame || socket.handshake.auth?.takeover !== true))
        ) {
          end(socket, "unavailable");
          return;
        }
        if (old || link.originalGame) club?.forget(id);
        links.set(id, link);
        if (old) drop(old, "takeover");
        if (
          club &&
          discord &&
          !link.originalGame &&
          socket.handshake.auth?.catalog === services.catalog
        ) {
          const valid = () =>
            !closing &&
            !link.originalGame &&
            link.presenceReady &&
            connectedLink(link) &&
            authorized(link) &&
            (!adapter.qualified || adapter.qualified(link.cookie) === true);
          link.history = club.attach({
            player: link.player,
            sessionId: link.sessionId,
            discordId: link.discordId,
            expiresAt: link.expiresAt,
            // 缺少资格复核能力的替身只能使用本次连接核实的区域。
            version: adapter.qualified && link.webVersion ? link.webVersion : randomUUID(),
            sessionHash: () => hash(link.cookie),
            socket,
            signal: link.lost.signal,
            valid,
            watching: () => !!link.observer,
            verify: () => local(link, true),
            async arrived() {
              if (!valid()) return;
              delete link.observer;
              await runtime.presence(id, true, hash(link.sessionId));
              if (valid()) await send(link);
            },
            async watch(ticket) {
              if (!valid() || !observe(link, ticket)) return false;
              const saved = await discord.entry.bindWatch(ticket, link.sessionId, link.expiresAt);
              if (!saved || !valid() || !observe(link, saved)) return false;
              link.observer = { ticket: saved, round: "", epoch: 0, version: 0 };
              link.history?.();
              const next = watchFrame(link);
              if (next) socket.emit("room:watch", next);
              return !!next;
            },
          });
        }
        // 仅首次同步读本人最后一笔不确定请求。客户端不能参与选择账号或指定其他操作。
        let receipt: unknown =
          free && !link.originalGame ? socket.handshake.auth?.receipt : undefined;
        const connected = runtime.presence(id, true, hash(link.sessionId));
        let restoreWatch = canWatch(link) && !socket.handshake.auth?.invitationIntent;
        void connected
          .then(() => {
            if (closing || !connectedLink(link)) return;
            // 首次上线期间跳过中间广播，完成后主动读取最新投影。
            link.presenceReady = true;
            return send(link);
          })
          .catch(() => drop(link, "unavailable"));
        socket.on("disconnect", (reason) =>
          offline(link, reason !== "server namespace disconnect"),
        );
        socket.on(roomEvents.command, (input: unknown, reply: unknown) => {
          if (typeof reply !== "function") return;
          const ack = (value: Outcome) => {
            if (!value.ok || !value.room) return reply(value);
            const room = compatible(socket, value.room);
            reply(room === value.room ? value : { ...value, room });
          };
          const time = Date.now();
          if (time - link.since >= 1000) {
            link.remaining = 20;
            link.since = time;
          }
          if (link.busy >= 4 || --link.remaining < 0) {
            ack({ ok: false, code: "RATE_LIMITED" });
            return;
          }
          link.busy++;
          // 在首读前登记，覆盖排队、回执查询和回包。换签或注销不一定立即断开连接。
          const submitted = link.cookie;
          const check = services.sessionChecks?.watch([hash(submitted)]);
          const current = () => authorized(link, check) && connectedLink(link);
          // 收到同一条指令后，不论能否写入，未提交的读取共用同一个失效信号。
          current.signal = check?.signal
            ? AbortSignal.any([link.lost.signal, check.signal])
            : link.lost.signal;
          let replayed = false;
          current.onReplay = () => {
            replayed = true;
          };
          const kind = input && typeof input === "object" && "type" in input ? input.type : null;
          if (free && (kind === "sync" || kind === "create" || kind === "change")) {
            if (!hasSix(socket)) current.launchOnly = true;
            else if (services.catalog === "seven" && socket.handshake.auth?.catalog === "six")
              current.sixOnly = true;
          }
          if (kind === "sync" && receipt !== undefined) {
            if (!link.originalGame) current.receipt = receipt;
            receipt = undefined;
          }
          if (discord && (kind === "ready" || kind === "again" || kind === "change"))
            current.mayStart = discord.entry.startGuard();
          if (kind === "change") {
            current.canDisplay = (owner: string, game: string) => {
              const peer = links.get(owner);
              return !peer || canDisplay(peer.socket, game);
            };
            current.confirmMember = (owner: string) => {
              const peer = links.get(owner);
              return peer &&
                !peer.originalGame &&
                connectedLink(peer) &&
                authorized(peer) &&
                adapter?.qualified?.(peer.cookie) !== false
                ? peer.player
                : undefined;
            };
          }
          const dispatch = async (): Promise<Outcome> => {
            let outcome: Outcome;
            if (
              kind === "watchExit" &&
              canWatch(link) &&
              discord &&
              input &&
              typeof input === "object" &&
              Object.keys(input).length === 1
            ) {
              if (!(await local(link)) || !current()) return { ok: false, code: "UNAUTHORIZED" };
              if (!link.observer) return { ok: false, code: "BAD_COMMAND" };
              restoreWatch = false;
              delete link.observer;
              await discord.entry.leaveWatch(link.discordId);
              return { ok: true, room: null };
            }
            if (link.observer && kind !== "sync") return { ok: false, code: "BAD_COMMAND" };
            if (runtime.receive && (kind === "act" || kind === "leave")) {
              // 上线已排队，首帧前也按到达时刻登记。不能在同一批次内等待上线完成。
              if (closing) return { ok: false, code: "UNAVAILABLE" };
              if (!current()) return { ok: false, code: "UNAUTHORIZED" };
              outcome = await runtime.receive(link.player, input, current, () => local(link), time);
              if (current.signal.aborted) return { ok: false, code: "UNAUTHORIZED" };
            } else {
              await connected;
              if (closing) return { ok: false, code: "UNAVAILABLE" };
              if (!(await local(link)) || !current()) return { ok: false, code: "UNAUTHORIZED" };
              if (
                kind === "sync" &&
                restoreWatch &&
                discord &&
                !link.observer &&
                !directory?.seat(id)
              ) {
                const saved = await discord.entry.resumeWatch(link.sessionId, link.discordId);
                if (!current()) return { ok: false, code: "UNAUTHORIZED" };
                if (restoreWatch && saved && observe(link, saved))
                  link.observer = { ticket: saved, round: "", epoch: 0, version: 0 };
              }
              restoreWatch = false;
              if (discord && kind === "create") return { ok: false, code: "UNAUTHORIZED" };
              if (link.originalGame && kind !== "act" && kind !== "sync" && kind !== "leave")
                return { ok: false, code: "UNAUTHORIZED" };
              if (
                !boundFour &&
                input &&
                typeof input === "object" &&
                (kind === "again" ||
                  kind === "create" ||
                  (kind === "ready" && "ready" in input && input.ready === true))
              ) {
                // 四桌先判断动作是否成立，末位确认走同一次全桌核验。
                if (!(await eligible([id]))) return { ok: false, code: "UNAUTHORIZED" };
              }
              if (closing) return { ok: false, code: "UNAVAILABLE" };
              if (!current()) return { ok: false, code: "UNAUTHORIZED" };
              outcome = await runtime.command(link.player, input, current);
            }
            if (!(await local(link))) return { ok: false, code: "UNAUTHORIZED" };
            if (free && outcome.ok && kind === "sync") {
              if (!link.originalGame) {
                const watch = !outcome.room && watchFrame(link);
                return {
                  ...outcome,
                  scope: "full",
                  ...(watch ? { watch } : {}),
                  ...(discord ? { viaDiscord: true as const } : {}),
                  ...(link.history ? { roomSocial: true as const } : {}),
                  ...(club?.lobby && link.history ? { webLobby: true as const } : {}),
                };
              }
              if (outcome.room?.gameId !== link.originalGame)
                return { ok: false, code: "UNAUTHORIZED" };
              // 仅原局投影，不能透传共服的可建房目录或其他装配字段。
              return { ok: true, room: outcome.room, scope: "original" };
            }
            // 只有受理的玩家动作可以提示本人通过 HTTP 续签。同步、心跳和推送不续期。
            if (
              free &&
              outcome.ok &&
              !replayed &&
              renewalDue(link.validUntil, link.expiresAt, Date.now()) &&
              adapter.qualified?.(link.cookie)
            )
              return { ...outcome, renew: true };
            return outcome;
          };
          const operation = dispatch().catch(() => ({ ok: false, code: "UNAVAILABLE" }) as const);
          inFlight.set(operation, link);
          void operation.then((outcome) => {
            inFlight.delete(operation);
            link.busy--;
            const valid = current();
            check?.close();
            if (!connectedLink(link)) return;
            // 只有当前连接完成普通续签才提示同步。旧结果不带视图，不断言该操作失败。
            if (submitted !== link.cookie && authorized(link) && !closing)
              ack({ ok: false, code: "SESSION_CHANGED" });
            else ack(valid ? outcome : { ok: false, code: "UNAUTHORIZED" });
          });
        });
      });
      let running = false;
      pulse = setInterval(() => {
        // 自然到期没有存储通知。沿用房间时钟，只检查仍有操作的连接，不中断已经提交的保存。
        for (const link of inFlight.values()) if (!authorized(link)) link.lost.abort();
        if (running || closing) return;
        if (runtime.schedulePulse) {
          runtime.schedulePulse(() => app.log.error("房间时钟推进失败"));
          return;
        }
        running = true;
        void runtime
          .pulse()
          .catch(() => app.log.error("房间时钟推进失败"))
          .finally(() => {
            running = false;
          });
      }, 100);
      pulse.unref();
    };
    app.addHook("onReady", async () => {
      restoring = start();
      await restoring;
    });
    async function stop() {
      closing = true;
      clearInterval(refresh);
      // 启动错误由 ready 报告，清理仍须等待实际恢复任务结束。
      await restoring?.catch(() => undefined);
      try {
        try {
          club?.close();
          await stopDiscord?.();
        } finally {
          await rooms?.pause();
        }
      } finally {
        // 包括尚在身份复核中的建房，关闭连接前等其明确拒绝或完成。
        await Promise.allSettled([...inFlight.keys(), ...background]);
        unsubscribe?.();
        clearInterval(pulse);
        for (const link of links.values()) drop(link, "unavailable");
        io?.disconnectSockets(true);
        io?.engine.close();
      }
    }
    app.addHook("preClose", async () => {
      draining ??= stop();
      // 本机与社区房间装配由 onClose 等待同一次清理并报告失败。旧引擎、隔离注入沿用原路径。
      if (boundFour) await draining.catch(() => undefined);
      else await draining;
    });
  }
  async function waitForDrain() {
    if (!draining) throw Error("服务停点未启动");
    await draining;
  }
  return { initialize, join, renew, waitForDrain: boundFour ? waitForDrain : undefined };
}

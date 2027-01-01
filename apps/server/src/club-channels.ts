import type { AuthLoss } from "@odysseia/core/server";
import type { Socket } from "socket.io";
import type {
  EntryRegion,
  EntryStore,
  FriendEntry,
  LobbyChange,
  PrivateDirectory,
  WatchTicket,
} from "./friend-entry.js";
import { createRoomSocial } from "./room-social.js";
import { hash, type Player } from "./rooms.js";
import { type WebLobbyContext, type WebLobbyPort, webLobby } from "./web-lobby.js";

export type VisibleArea = { source: EntryRegion; name: string; guild: string };
export interface AreaPort extends WebLobbyPort {
  visible(
    actorId: string,
    signal: AbortSignal,
    existing?: EntryRegion[],
  ): Promise<readonly VisibleArea[]>;
}

type Grant = VisibleArea & { revision: string; until: number };
type Client = {
  player: Player;
  sessionId: string;
  discordId: string;
  expiresAt: number;
  version?: string;
  sessionHash?(): string;
  socket: Socket;
  signal: AbortSignal;
  valid(): boolean;
  watching(): boolean;
  verify(): Promise<boolean>;
  arrived(): Promise<void>;
  watch(ticket: WatchTicket): Promise<boolean>;
};
type Joined = {
  client: Client;
  changed(change: LobbyChange): void;
  history(): void;
  release(): void;
};
type Proof = {
  discordId: string;
  sessionId: string;
  expiresAt: number;
  version: string | undefined;
  sessionHash: string | undefined;
  stop: AbortController;
  grants: Grant[];
  reading?: Promise<void>;
  timer?: NodeJS.Timeout;
};
const sent = (code: string) => ({ ok: false, code });
const denied = () => sent("UNAUTHORIZED");
const same = (a: EntryRegion, b: EntryRegion) =>
  a.guildId === b.guildId && a.channelId === b.channelId && a.parentId === b.parentId;

// 房间写入仍由原目录负责。大厅和娱乐事件各自限流，不占用游戏指令的回执或队列。
export function clubChannels(
  directory: PrivateDirectory,
  entry: FriendEntry,
  store: EntryStore,
  port: AreaPort | undefined,
  background: Set<Promise<void>>,
) {
  const lobby = port ? webLobby(entry, directory, port) : undefined;
  const chat = createRoomSocial();
  const clients = new Map<string, Joined>();
  // 仅本服务实例可见。证明不持有连接、明文凭据、选区、房间或在线名册。
  const proofs = new Map<string, Proof>();
  let closed = false;
  function forget(account: string, proof = proofs.get(account)) {
    if (!proof || proofs.get(account) !== proof) return;
    proofs.delete(account);
    clearTimeout(proof.timer);
    proof.stop.abort();
  }
  function invalidate(event: AuthLoss) {
    for (const [account, p] of proofs) {
      if (
        "role" in event
          ? p.discordId === event.role
          : event.sessionId
            ? p.sessionId === event.sessionId
            : p.sessionHash === event.revoked
      )
        forget(account, p);
    }
  }
  function renew(previous: string, next: string) {
    for (const p of proofs.values()) if (p.sessionHash === previous) p.sessionHash = next;
  }
  const matches = (p: Proof, c: Client) =>
    p.sessionId === c.sessionId &&
    p.discordId === c.discordId &&
    p.version === c.version &&
    p.sessionHash === c.sessionHash?.();
  const trusted = (c: Client) =>
    !closed &&
    !c.signal.aborted &&
    clients.get(c.player.id)?.client === c &&
    Date.now() < c.expiresAt &&
    c.valid();
  const authorized = (g: Grant) =>
    Date.now() < g.until && entry.lobbyRevision(g.source, directory) === g.revision;

  async function load(account: string, p: Proof, provider: AreaPort) {
    // 请求可以跨同会话短断。回包时只认当前连接，撤销、接管、关服均能取消在途请求。
    const guard = entry.startGuard(directory);
    const existing = directory
      .recruitmentAreas?.()
      .filter((r) => !entry.availableGames(r, directory).length);
    const result = await provider.visible(p.discordId, p.stop.signal, existing);
    const until = Math.min(p.expiresAt, Date.now() + 120_000);
    // 本地复核本身也可能跨短断。旧连接返回的成功或失败都不能代替新连接的复核。
    for (;;) {
      const c = clients.get(account)?.client;
      if (!c || p.stop.signal.aborted || !matches(p, c) || !trusted(c) || Date.now() >= until)
        return;
      const ok = await c.verify().catch(() => null);
      if (clients.get(account)?.client !== c) continue;
      if (ok === null) throw Error("会话复核暂不可用");
      if (!ok || p.stop.signal.aborted || !trusted(c) || !matches(p, c) || Date.now() >= until)
        return;
      break;
    }
    const seen = new Set<string>();
    const next: Grant[] = [];
    for (const item of result) {
      const revision = entry.lobbyRevision(item.source, directory);
      if (!revision || !guard(item.source) || seen.has(item.source.channelId)) continue;
      seen.add(item.source.channelId);
      next.push({ ...item, source: { ...item.source }, revision, until });
    }
    if (!next.length) return;
    p.grants = next;
    p.timer = setTimeout(() => forget(account, p), Math.max(1, until - Date.now()));
    p.timer.unref();
  }
  function acquire(c: Client, provider: AreaPort) {
    const account = c.player.id;
    const prior = proofs.get(account);
    if (prior && matches(prior, c) && prior.grants.every(authorized)) return prior;
    forget(account, prior);
    const p: Proof = {
      sessionId: c.sessionId,
      discordId: c.discordId,
      expiresAt: c.expiresAt,
      version: c.version,
      sessionHash: c.sessionHash?.(),
      stop: new AbortController(),
      grants: [],
    };
    proofs.set(account, p);
    p.reading = load(account, p, provider).finally(() => {
      delete p.reading;
      if (!p.grants.length) forget(account, p);
    });
    return p;
  }
  const remove = directory.onLobby((change) => {
    if (change.removed) chat.clear(change.roomId);
    for (const member of clients.values()) member.changed(change);
  });
  function attach(c: Client) {
    const { socket, signal } = c;
    const account = c.player.id;
    const principal = hash(c.discordId);
    // 本地账号由各服分别分配。偏好键不含 Discord 标识，不能用于入桌或发送互动。
    const preferenceKey = hash("club-preference-v1\0" + account);
    const memory = "web-area:" + principal;
    const prior = proofs.get(account);
    if (prior && !matches(prior, c)) forget(account, prior);
    let grants: Grant[] = [];
    let read: Promise<void> | undefined;
    let chosen: Grant | undefined;
    let unregister: (() => void) | undefined;
    let previous = "";
    let timer: NodeJS.Timeout | undefined;
    let renewal: NodeJS.Timeout | undefined;
    let retryProof = 0;
    const valid = () => trusted(c);
    function lost() {
      if (!signal.aborted && clients.get(account)?.client === c) forget(account);
      return denied();
    }
    const current = (g: Grant) =>
      valid() && proofs.get(account)?.grants === grants && authorized(g);
    const context = (g: Grant): WebLobbyContext => {
      const present = () => chosen === g && current(g);
      return {
        player: c.player,
        discordId: c.discordId,
        sessionId: c.sessionId,
        expiresAt: c.expiresAt,
        source: g.source,
        revision: g.revision,
        current: present,
        present,
        arrived: c.arrived,
        watch: c.watch,
      };
    };
    function select(g: Grant | undefined) {
      if (chosen === g) return;
      unregister?.();
      chosen = g;
      unregister = g && lobby?.register(context(g));
      clearTimeout(renewal);
      if (!g) return;
      // 只唤醒仍在前台的大厅。浏览器在后台、观战或对局期间只记脏标记，
      // 返回时才补取。不能让一张过期的区域证明永久阻断后续邀请。
      renewal = setTimeout(
        () => {
          if (valid() && chosen === g && !c.watching() && !directory.seat(account)?.playing)
            socket.emit("web:changed");
        },
        Math.max(1, g.until - Date.now() + 10),
      );
      renewal.unref();
    }
    async function refresh() {
      if (!port || !valid()) return;
      if (Date.now() < retryProof) return;
      retryProof = Date.now() + 15_000;
      const proof = acquire(c, port);
      await proof.reading;
      if (!valid() || proofs.get(account) !== proof) return;
      const prior = chosen?.source.channelId ?? (await store.read(memory).catch(() => null));
      if (!valid() || proofs.get(account) !== proof) return;
      const next = proof.grants;
      if (!next.every(authorized)) return forget(account, proof);
      grants = next;
      retryProof = 0;
      const seat = directory.seat(account)?.source;
      select(
        next.find((g) => seat && same(g.source, seat)) ??
          next.find((g) => g.source.channelId === prior) ??
          (next.length === 1 ? next[0] : undefined),
      );
    }
    async function areas() {
      if (!grants.length || !grants.every(current)) {
        read ??= refresh().finally(() => {
          read = undefined;
        });
        await read;
      }
      return grants.filter(current);
    }
    function changed(change: LobbyChange) {
      if (
        !chosen ||
        !current(chosen) ||
        !same(chosen.source, change.source) ||
        (!change.public &&
          !change.accounts.includes(account) &&
          !change.targets.includes(principal)) ||
        timer
      )
        return;
      const place = chosen.source;
      timer = setTimeout(() => {
        timer = undefined;
        if (chosen && same(place, chosen.source) && current(chosen)) socket.emit("web:changed");
      }, 120);
      timer.unref();
    }
    // 一次加入、重连、切局或读写资格变化才发送近期历史。普通局面推进不重放。
    function history() {
      try {
        const ctx = valid() && !c.watching() ? directory.social(account) : null;
        const key = ctx
          ? JSON.stringify([
              ctx.roomId,
              ctx.gameId,
              ctx.phase,
              ctx.game,
              ctx.seat,
              ctx.online,
              ctx.alive,
              ctx.private,
              ctx.enabled,
              ctx.pendingReveal,
              ctx.identitySpeech,
            ])
          : "";
        if (key === previous) return;
        const snapshot = ctx && chat.sync(ctx);
        socket.emit(
          "room:history",
          ctx && snapshot
            ? {
                roomId: ctx.roomId,
                gameId: ctx.gameId,
                phase: ctx.phase,
                preferenceKey,
                ...snapshot,
              }
            : null,
        );
        previous = key;
      } catch {
        previous = "";
        socket.emit("room:history", null);
      }
    }
    function handle(
      event: string,
      max: number,
      run: (data: unknown) => Promise<unknown> | unknown,
    ) {
      let active = false;
      let since = 0,
        n = 0;
      socket.on(event, (data: unknown, ack: unknown) => {
        if (typeof ack !== "function") return;
        if (!valid()) return ack(lost());
        if (Date.now() - since >= 1000) {
          since = Date.now();
          n = 0;
        }
        if (active || ++n > max) return ack(sent("RATE_LIMITED"));
        active = true;
        const op: Promise<void> = Promise.resolve()
          .then(async () => {
            const checked = await c.verify().catch(() => null);
            if (!checked || !valid()) {
              lost();
              return checked === null ? sent("UNAVAILABLE") : denied();
            }
            return run(data);
          })
          .catch(() => sent("UNAVAILABLE"))
          .then((result) => {
            if (!signal.aborted) ack(valid() ? result : denied());
          })
          .catch(() => {})
          .finally(() => {
            active = false;
            background.delete(op);
          });
        background.add(op);
      });
    }
    if (lobby && port) {
      handle("web:areas", 2, async (data) => {
        if (!data || typeof data !== "object" || Array.isArray(data) || Object.keys(data).length)
          return sent("BAD_COMMAND");
        const options = await areas();
        return {
          areas: options.map((g) => ({ id: g.source.channelId, name: g.name, guild: g.guild })),
          ...(chosen && current(chosen) ? { selected: chosen.source.channelId } : {}),
        };
      });
      handle("web:lobby", 8, async (data) => {
        if (
          !data ||
          typeof data !== "object" ||
          Array.isArray(data) ||
          Object.keys(data).length !== 2 ||
          !("areaId" in data) ||
          typeof data.areaId !== "string" ||
          !("input" in data)
        )
          return sent("BAD_COMMAND");
        const grant = (await areas()).find((g) => g.source.channelId === data.areaId);
        if (!grant || !current(grant)) return sent("WRONG_AREA");
        if (c.watching()) return sent("FORBIDDEN");
        const seat = directory.seat(account);
        if (seat?.source && !same(seat.source, grant.source)) return sent("WRONG_AREA");
        const changed = chosen !== grant;
        if (
          changed &&
          data.input &&
          typeof data.input === "object" &&
          "type" in data.input &&
          data.input.type === "receipt"
        )
          return sent("WRONG_AREA");
        select(grant);
        let released = false;
        const receiptValid = () =>
          valid() &&
          chosen === grant &&
          proofs.get(account)?.grants === grants &&
          Date.now() < grant.until;
        const result = await lobby.request(
          {
            ...context(grant),
            confirmRelease() {
              released = true;
              return receiptValid();
            },
          },
          data.input,
        );
        if (released && receiptValid() && !current(grant)) {
          select(undefined);
          socket.emit("web:changed");
          return result;
        }
        if (!current(grant) || chosen !== grant) return denied();
        if (changed && result.ok)
          await store.put(memory, grant.source.channelId, 30 * 86400).catch(() => false);
        return chosen === grant && current(grant) ? result : denied();
      });
    }
    handle("room:social", 3, (input) => {
      if (c.watching()) return denied();
      const from = directory.social(account);
      if (!from) return denied();
      const r = chat.send(from, input, Date.now());
      if (!r.ok) return r;
      // 在同一同步段核所有接收者的本人席位。无全房广播，也无聊天消息进入游戏写入者。
      for (const p of from.participants) {
        const peer = clients.get(p.actorId)?.client;
        if (!peer || !peer.valid() || peer.watching() || peer.signal.aborted) continue;
        const to = directory.social(p.actorId);
        if (!to || !chat.canReceive(to, from)) continue;
        peer.socket.emit("room:talk", {
          roomId: from.roomId,
          gameId: from.gameId,
          phase: from.phase,
          message: r.message,
        });
      }
      return { ok: true };
    });
    function release() {
      signal.removeEventListener("abort", release);
      clearTimeout(timer);
      clearTimeout(renewal);
      select(undefined);
      if (clients.get(account) === peer) clients.delete(account);
    }
    const peer = { client: c, history, changed, release };
    clients.get(account)?.release();
    clients.set(account, peer);
    signal.addEventListener("abort", release, { once: true });
    return history;
  }
  function close() {
    closed = true;
    remove();
    for (const peer of clients.values()) peer.release();
    for (const account of proofs.keys()) forget(account);
  }
  return { attach, close, forget, invalidate, renew, lobby: !!lobby };
}

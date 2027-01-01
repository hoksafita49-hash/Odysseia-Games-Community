import { createHash, createHmac, randomBytes } from "node:crypto";
import type {
  WebInviteVia,
  WebLobbyAction,
  WebLobbyCode,
  WebLobbyGame,
  WebLobbyReceipt,
  WebLobbyReply,
  WebLobbyRequest,
  WebLobbyState,
} from "@odysseia/core/web-lobby";
import type { EntryRegion, FriendEntry, PrivateDirectory, WatchTicket } from "./friend-entry.js";
import { id } from "./provider.js";
import { webCommand } from "./web-lobby-command.js";

export interface WebLobbyContext {
  player: { id: string; displayName: string; avatarUrl?: string };
  discordId: string;
  sessionId: string;
  expiresAt: number;
  source: EntryRegion;
  revision: string;
  /** 当前操作的会话、连接、准入和原区访问证明仍有效。 */
  current(): boolean;
  /** 撤回本区末张招募后只可确认本次操作，不再读取区域内容。 */
  confirmRelease?(): boolean;
  /** 仅用于可检索的在线名册。不得捕获已经关闭的单次请求。 */
  present(): boolean;
  arrived(): Promise<void>;
  watch(ticket: WatchTicket): Promise<boolean>;
}
type Delivery = {
  source: EntryRegion;
  revision: string;
  actorId: string;
  teamId: string;
  game: WebLobbyGame;
  current: () => boolean;
};
export interface WebLobbyPort {
  via?: readonly ("channel" | "dm")[];
  invite?(
    options: Delivery & {
      via: Exclude<WebInviteVia, "web">;
      invitations: { targetId: string; inviteId: string; expiresAt: number }[];
    },
  ): Promise<boolean>;
  recruit?(
    options: Delivery & { type: "recruit" | "withdraw"; recruitVersion?: number },
  ): Promise<boolean>;
}

type Member = Pick<
  WebLobbyContext,
  "discordId" | "sessionId" | "source" | "expiresAt" | "revision" | "present"
> & { account: string; name: string; avatar?: string };
type Seat = NonNullable<ReturnType<PrivateDirectory["seat"]>>;
type Result = { code: WebLobbyCode; switchFrom?: string; roomId?: string; game?: WebLobbyGame };
type Recent = { roomId: string; owner: string; target: string; name: string; until: number };
type Actor = {
  ctx: WebLobbyContext;
  receiptScope: string;
  current: () => boolean;
  released?: boolean;
  key: (purpose: string, value: string) => string;
};
const gameNames: Record<WebLobbyGame, string> = {
  x1: "中国象棋",
  d1: "斗地主",
  m1: "大众麻将",
  m2: "四川麻将",
  fuse: "炸弹猫",
  fog: "骗子酒馆",
  fh5: "烽火三国（五人）",
  fh8: "烽火三国（八人）",
};
const hash = (input: string) => createHash("sha256").update(input).digest("hex");
const batch = (room: string, tag: string | number | null) => hash(JSON.stringify([room, tag]));
const region = (a: EntryRegion | undefined, b: EntryRegion) =>
  !!a && a.guildId === b.guildId && a.channelId === b.channelId && a.parentId === b.parentId;
const label = (value: string | undefined, fallback = "玩家") =>
  value?.trim() &&
  value.length <= 80 &&
  !/[<>@\p{Cc}\p{Bidi_Control}]|\d{17,20}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}/iu.test(value)
    ? value.trim()
    : fallback;
const compact = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\p{Default_Ignorable_Code_Point}]/gu, "");
const rejected = (code: WebLobbyCode): WebLobbyReply => ({ ok: false, code });
const statusCodes = {
  paused: "PAUSED",
  no_room: "NO_ROOM",
  not_host: "NOT_HOST",
  full: "FULL",
  expired: "EXPIRED",
  cooldown: "COOLDOWN",
  unavailable: "UNAVAILABLE",
  occupied: "OCCUPIED",
  confirm_switch: "CONFIRM_SWITCH",
  wrong_area: "WRONG_AREA",
  forbidden: "FORBIDDEN",
} as const;

// 与 Bot 共用已提交的房间、预留和冷却。这里只记录在线展示名、短期发件提示和浏览器用的作用域键。
export function webLobby(entry: FriendEntry, directory: PrivateDirectory, port: WebLobbyPort = {}) {
  const api = entry.lobby;
  const now = api.now;
  const salt = randomBytes(32);
  const users = new Map<string, Member>();
  const recent = new Map<string, Recent>();
  const deliveries: WebInviteVia[] = ["web"];
  if (port.invite)
    for (const via of port.via ?? (["dm"] as const))
      if ((via === "channel" || via === "dm") && !deliveries.includes(via)) deliveries.push(via);
  function active(m: Member) {
    return (
      now() < m.expiresAt && m.present() && entry.lobbyRevision(m.source, directory) === m.revision
    );
  }
  function register(ctx: WebLobbyContext) {
    const m: Member = {
      account: ctx.player.id,
      discordId: ctx.discordId,
      sessionId: ctx.sessionId,
      revision: ctx.revision,
      name: label(ctx.player.displayName),
      source: { ...ctx.source },
      expiresAt: ctx.expiresAt,
      present: () => ctx.present(),
      ...(ctx.player.avatarUrl &&
      /^https:\/\/cdn\.discordapp\.com\/embed\/avatars\/[0-5]\.png$/.test(ctx.player.avatarUrl)
        ? { avatar: ctx.player.avatarUrl }
        : {}),
    };
    if (active(m)) users.set(m.discordId, m);
    return () => {
      if (users.get(m.discordId) === m) users.delete(m.discordId);
    };
  }
  function peer(actor: Actor, discordId: string) {
    const m = users.get(discordId);
    if (!m || !region(m.source, actor.ctx.source) || m.revision !== actor.ctx.revision)
      return undefined;
    if (active(m)) return m;
    users.delete(discordId);
    return undefined;
  }
  function own({ ctx }: Actor) {
    return directory.seat(ctx.player.id, ctx.revision);
  }
  function sameSeat(actor: Actor) {
    const seat = own(actor);
    return seat && region(seat.source, actor.ctx.source) ? seat : null;
  }
  function team(actor: Actor, seat: Seat): WebLobbyState["seat"] {
    const { ctx, key } = actor;
    const seats =
      seat.playing && !seat.finished
        ? []
        : seat.roster.map((account, i) => ({
            id: key(`member:${seat.roomId}`, account),
            name: label(
              directory.label(ctx.source, seat.roomId, account),
              seat.statuses[i] === "reserved" ? "待入席" : "玩家",
            ),
            self: ctx.player.id === account,
            host: account === seat.owner,
            status: seat.statuses[i] ?? "offline",
          }));
    return {
      roomId: seat.roomId,
      game: seat.game,
      mode: seat.mode,
      members: seat.members,
      capacity: seat.capacity,
      publicSlots: seat.publicSlots,
      host: seat.host,
      owner: seats.find((m) => m.host)?.name ?? "房主",
      revision: seat.revision,
      locked: seat.locked,
      reserved: !!seat.reservation,
      watchable: !!seat.watchable,
      enabled: !!seat.enabled,
      phase: seat.finished ? "finished" : seat.playing ? "playing" : "waiting",
      ...(seat.recruitUntil && !seat.playing ? { recruitUntil: seat.recruitUntil } : {}),
      seats,
    };
  }

  function incoming({ ctx }: Actor) {
    return directory.incoming(ctx.source, ctx.revision, hash(ctx.discordId));
  }
  async function readInvites(actor: Actor, initial: Seat | null) {
    const { ctx, key, current } = actor;
    const inbox: WebLobbyState["inbox"] = [];
    const outgoing: NonNullable<WebLobbyState["outgoing"]> = [];
    const references = incoming(actor);
    const rows = await Promise.all(
      references.map((ref) =>
        api.invitation(ref, ctx.source, directory, ctx.discordId, true, current),
      ),
    );
    for (const [i, row] of rows.entries()) {
      if (!row) continue;
      const reference = references[i];
      if (!reference) continue;
      const { seat, invitation } = row;
      const owner = directory.hostAccount(seat.roomId);
      const live = owner ? directory.seat(owner, ctx.revision) : null;
      if (
        !live?.pending.some((o) => o.reference === reference) ||
        !region(live.source, ctx.source) ||
        live.game !== invitation.game
      )
        continue;
      inbox.push({
        inviteId: key("received", reference),
        inviter: label(directory.label(ctx.source, live.roomId, invitation.senderId), "邀请人"),
        game: gameNames[live.game],
        mode: live.mode,
        members: live.members,
        capacity: live.capacity,
        expiresAt: invitation.until,
      });
    }
    if (!initial?.host || initial.playing || !current()) return { inbox };
    await Promise.all(
      initial.pending.map(async ({ reference }) => {
        const row = await api.invitation(
          reference,
          ctx.source,
          directory,
          ctx.player.id,
          false,
          current,
        );
        if (!row || row.seat.roomId !== initial.roomId) return;
        const { actorId: target, until } = row.invitation;
        recent.set(reference, {
          target,
          until,
          roomId: initial.roomId,
          owner: initial.owner,
          name: peer(actor, target)?.name ?? "受邀玩家",
        });
      }),
    );
    const valid = sameSeat(actor);
    if (!valid?.host || valid.playing || valid.roomId !== initial.roomId) return { inbox };
    const activeRefs = new Set(valid.pending.map((o) => o.reference));
    for (const [reference, row] of recent) {
      if (row.until + 60_000 <= now()) {
        recent.delete(reference);
        continue;
      }
      if (row.roomId !== initial.roomId || row.owner !== ctx.player.id) continue;
      const member = peer(actor, row.target);
      const retry = await api.retryAt(ctx.discordId, row.target);
      const status = activeRefs.has(reference)
        ? "pending"
        : (api.resolution(reference) ??
          (member && valid.roster.includes(member.account)
            ? "accepted"
            : row.until <= now()
              ? "expired"
              : "cancelled"));
      outgoing.push({
        inviteId: key("sent", reference),
        id: key(`invite:${valid.roomId}`, row.target),
        name: member?.name ?? row.name,
        status,
        expiresAt: row.until,
        ...(retry ? { retryAt: retry } : {}),
        ...(status === "pending" ? { canCancel: true } : {}),
        ...(status !== "pending" &&
        !retry &&
        member &&
        !valid.roster.includes(member.account) &&
        valid.remaining > 0
          ? { canReinvite: true }
          : {}),
      });
    }
    return { inbox, outgoing };
  }
  async function search(actor: Actor, seat: Seat, query: string) {
    const term = compact(query);
    const found: Member[] = [];
    for (const target of users.keys()) {
      if (!term || found.length >= 12) break;
      const person = peer(actor, target);
      if (
        !person ||
        seat.roster.includes(person.account) ||
        !compact(person.name).includes(term) ||
        seat.pending.some((o) => o.target === hash(target))
      )
        continue;
      found.push(person);
    }
    const rows = await Promise.all(
      found.map(async (p) => {
        const retryAt = await api.retryAt(actor.ctx.discordId, p.discordId);
        return { p, retryAt };
      }),
    );
    const players = rows.flatMap(({ p, retryAt }) =>
      peer(actor, p.discordId) === p
        ? [
            {
              id: actor.key(`invite:${seat.roomId}`, p.discordId),
              name: p.name,
              ...(retryAt ? { retryAt } : {}),
            },
          ]
        : [],
    );
    return { query, players };
  }
  async function state(actor: Actor, read: WebLobbyRequest): Promise<WebLobbyState> {
    const { ctx, key } = actor;
    const initial = sameSeat(actor);
    const invites = await readInvites(actor, initial);
    const results =
      read.type === "search" && initial?.host && initial.digest
        ? await search(actor, initial, read.query)
        : undefined;
    const seat = sameSeat(actor);
    const filter = read.type === "state" ? read.game : undefined;
    const open = entry.availableGames(ctx.source, directory);
    const occupied = own(actor);
    const blocked = occupied && (!seat || seat.playing || !directory.features.includes("switch"));
    const visible = blocked
      ? []
      : directory
          .browse(ctx.source, ctx.revision)
          .filter(
            (r) =>
              (open.includes(r.game) || !!r.recruitUntil) &&
              r.publicSlots > 0 &&
              r.roomId !== seat?.roomId &&
              !r.playing,
          );
    const rows = visible
      .filter((r) => !filter || r.game === filter)
      .sort(
        (a, b) =>
          a.publicSlots - b.publicSlots ||
          b.members - a.members ||
          a.roomId.localeCompare(b.roomId),
      );
    const watch = directory.mayWatch(ctx.player.id)
      ? directory.spectating(ctx.source).filter((r) => open.includes(r.game))
      : [];
    const tables = watch.filter((r) => !filter || r.game === filter);
    const pages = Math.max(1, Math.ceil(Math.max(rows.length, tables.length) / 10));
    const page = Math.min(pages, read.type === "state" ? (read.page ?? 1) : 1);
    const start = (page - 1) * 10;
    const usersHere = new Set<string>();
    const avatars = new Map<string, string>();
    for (const [id, user] of users) {
      if (!active(user)) {
        users.delete(id);
        continue;
      }
      if (!region(user.source, ctx.source) || user.revision !== ctx.revision) continue;
      usersHere.add(user.account);
      if (user.avatar) avatars.set(user.account, user.avatar);
    }
    const displayed = directory
      .visibleTables(ctx.player.id, ctx.source)
      .filter((r) => open.includes(r.game) || visible.some((row) => row.roomId === r.roomId));
    // 只按获准查看的桌并集计数。已失效的可搜索成员不可因此重新进入邀请名单。
    for (const t of displayed) for (const account of t.online) usersHere.add(account);
    const host = (roomId: string) => {
      const row = displayed.find((t) => t.roomId === roomId)?.host;
      if (!row) return {};
      const avatar = avatars.get(row.id);
      return { owner: label(row.name, "房主"), ...(avatar ? { avatar } : {}) };
    };
    const counts = (game?: WebLobbyGame) => {
      const tables = game ? displayed.filter((t) => t.game === game) : displayed;
      const playing = tables.filter((t) => t.playing).length;
      return {
        online: game ? tables.reduce((sum, t) => sum + t.online.length, 0) : usersHere.size,
        waiting: tables.length - playing,
        playing,
        available: visible.filter((r) => !game || r.game === game).length,
        watching: watch.filter((r) => !game || r.game === game).length,
      };
    };
    const admin =
      seat?.host && open.includes(seat.game) && !seat.playing && initial?.roomId === seat.roomId;
    return {
      scope: key("scope", seat?.roomId ?? ""),
      receiptScope: actor.receiptScope,
      now: now(),
      counts: counts(),
      games: open.map((game) => ({
        game,
        capacity: directory.capacity(game) ?? 0,
        ...counts(game),
      })),
      rooms: rows.slice(start, start + 10).map((r) => ({
        roomId: r.roomId,
        game: r.game,
        owner: "房主",
        ...host(r.roomId),
        mode: r.mode,
        members: r.members,
        capacity: r.capacity,
        publicSlots: r.publicSlots,
      })),
      page,
      pages,
      spectating: tables.slice(start, start + 10).map((r) => ({
        roomId: r.teamId,
        game: r.game,
        count: r.count,
        watchId: key(`watch:${r.teamId}`, r.ref),
        ...host(r.teamId),
      })),
      seat: seat ? team(actor, seat) : null,
      via: [...deliveries],
      canRecruit: !!port.recruit,
      inbox: invites.inbox.filter((m) => m.expiresAt > now()),
      ...(admin && seat
        ? {
            slots: seat.digest ? seat.remaining : 0,
            outgoing: invites.outgoing ?? [],
            ...(results ? { results } : {}),
          }
        : {}),
      ...(seat?.playing
        ? { playing: true }
        : seat && directory.features.includes("switch")
          ? { switchFrom: seat.roomId }
          : {}),
    };
  }

  // 预留与网页实际到桌是两步。失去连接则保留本人原预留，接回后可重试 enter。
  async function arrive(actor: Actor, roomId: string): Promise<Result | null> {
    const { ctx, current } = actor;
    const seat = sameSeat(actor);
    if (!current() || !seat || seat.roomId !== roomId) return { code: "EXPIRED" };
    if (seat.reservation) {
      const token = {
        kind: "seat" as const,
        ...ctx.source,
        revision: ctx.revision,
        until: ctx.expiresAt,
        actorId: ctx.discordId,
        game: seat.game,
        roomId,
        reservation: seat.reservation,
      };
      const valid = () => current() && entry.valid(token, ctx.discordId, directory);
      if (!valid() || !(await directory.claim(ctx.player, token, valid)))
        return { code: "EXPIRED" };
    }
    if (!current() || sameSeat(actor)?.roomId !== roomId) return { code: "EXPIRED" };
    await ctx.arrived();
    const live = sameSeat(actor);
    return live?.roomId === roomId && !live.reservation ? null : { code: "EXPIRED" };
  }

  async function run(
    actor: Actor,
    cmd: WebLobbyAction,
    reserved: (marks: string[]) => Promise<boolean>,
  ): Promise<Result | null> {
    const { ctx, current, key } = actor;
    const { source, revision, discordId: actorId } = ctx;
    const accountId = ctx.player.id;
    const seat = own(actor);
    if (seat && !region(seat.source, source)) return { code: "WRONG_AREA" };
    if (cmd.type === "watch") {
      if (!directory.mayWatch(accountId)) return { code: "OCCUPIED" };
      const row = directory
        .spectating(source, cmd.roomId)
        .find(
          (r) =>
            r.game === cmd.game &&
            r.teamId === cmd.roomId &&
            key(`watch:${r.teamId}`, r.ref) === cmd.watchId,
        );
      if (!row) return { code: "EXPIRED" };
      const ticket: WatchTicket = {
        kind: "watch",
        actorId,
        ...source,
        revision,
        game: row.game,
        roomId: row.teamId,
        ref: row.ref,
        until: ctx.expiresAt,
      };
      return current() && entry.valid(ticket, actorId) && (await ctx.watch(ticket))
        ? null
        : { code: "EXPIRED" };
    }
    const args: Record<string, unknown> = {};
    let op: string = cmd.type;
    let allowed = current;
    if (cmd.type === "create") {
      if (cmd.recruit && !port.recruit) return { code: "FORBIDDEN" };
      args.game = cmd.game;
      args.recruit = !!cmd.recruit;
    } else if (cmd.type === "quick" || cmd.type === "join") {
      args.game = cmd.game;
      if (cmd.type === "join") {
        op = "publicJoin";
        args.teamId = cmd.roomId;
        const card = directory.browse(source, revision, cmd.roomId)[0];
        if (card?.recruitVersion) args.recruitVersion = card.recruitVersion;
        if (cmd.switchFrom) args.switchFrom = cmd.switchFrom;
      }
    } else if (cmd.type === "accept" || cmd.type === "decline") {
      const raw = incoming(actor).find((ref) => key("received", ref) === cmd.inviteId);
      if (!raw) return { code: "EXPIRED" };
      args.inviteId = raw;
      if (cmd.type === "accept") {
        op = "join";
        if (cmd.switchFrom) args.switchFrom = cmd.switchFrom;
      }
    } else {
      if (!seat || seat.roomId !== cmd.roomId) return { code: "EXPIRED" };
      args.teamId = seat.roomId;
      if (cmd.type === "enter") return arrive(actor, cmd.roomId);
      args.game = seat.game;
      if (cmd.type === "leave") op = "teamLeave";
      else {
        if (!seat.host) return { code: "NOT_HOST" };
        switch (cmd.type) {
          case "social":
            if (seat.mode !== "friends" || seat.playing) return { code: "FORBIDDEN" };
            return (await directory.manage(accountId, seat.roomId, current, {
              op: "social",
              game: seat.game,
              revision,
              enabled: cmd.enabled,
            }))
              ? null
              : { code: "EXPIRED" };
          case "disband":
            op = "teamDisband";
            break;
          case "recruit":
            if (!port.recruit) return { code: "FORBIDDEN" };
            break;
          case "transfer":
          case "kick": {
            const who = seat.roster.find(
              (account) => key(`member:${seat.roomId}`, account) === cmd.targetId,
            );
            if (!who || who === accountId) return { code: "FORBIDDEN" };
            const [target] = await api.members([who]);
            if (!target || !id(target)) return { code: "EXPIRED" };
            args.targetId = target;
            break;
          }
          case "cancel": {
            const hold = seat.pending.find((o) => key("sent", o.reference) === cmd.inviteId);
            if (!hold) return { code: "EXPIRED" };
            args.inviteId = hold.reference;
            op = "cancelInvite";
            break;
          }
          case "invite": {
            if (!deliveries.includes(cmd.via)) return { code: "FORBIDDEN" };
            const targets: Member[] = [];
            for (const user of users.values()) {
              if (!cmd.targetIds.includes(key(`invite:${seat.roomId}`, user.discordId))) continue;
              if (user.account === accountId || user !== peer(actor, user.discordId))
                return { code: "FORBIDDEN" };
              targets.push(user);
            }
            if (targets.length !== cmd.targetIds.length) return { code: "FORBIDDEN" };
            allowed = () => current() && targets.every((m) => peer(actor, m.discordId) === m);
            args.targetIds = targets.map((p) => p.discordId);
            op = "inviteMany";
            break;
          }
        }
      }
    }
    if (!allowed()) return { code: "FORBIDDEN" };
    const reply = await api.invoke(
      { ...args, op, ...source, actorId, revision, interactionId: actorId },
      directory,
      { accountId, current: allowed, listed: cmd.type === "create" && cmd.mode === "public" },
    );
    if (reply.status !== "ok" && reply.status !== "invited") {
      if (reply.status === "confirm_switch" && reply.switchFrom && reply.teamId && reply.game)
        return {
          code: "CONFIRM_SWITCH",
          switchFrom: reply.switchFrom,
          roomId: reply.teamId,
          game: reply.game,
        };
      return { code: statusCodes[reply.status] };
    }
    // 先有真实预留或招募才记为已生效。入桌推送、连接关闭、外部回调均可能先于最终回执。
    if (reply.teamId) {
      const room = reply.teamId;
      if (cmd.type === "invite" && cmd.via !== "web") {
        if (!(await reserved(reply.invitations?.map((t) => batch(room, t.inviteId)) ?? [])))
          return { code: "UNAVAILABLE" };
      } else if (
        (cmd.type === "create" && cmd.recruit) ||
        cmd.type === "recruit" ||
        (cmd.type === "withdraw" && port.recruit)
      ) {
        if (
          !(await reserved([
            batch(room, cmd.type === "withdraw" ? null : (reply.recruitVersion ?? null)),
          ]))
        )
          return { code: "UNAVAILABLE" };
      }
    }
    if (
      seat?.recruitVersion &&
      (cmd.type === "withdraw" || cmd.type === "disband" || cmd.type === "leave")
    ) {
      actor.released = true;
      allowed = () =>
        current() ||
        (ctx.confirmRelease?.() ?? (ctx.current() && ctx.present() && now() < ctx.expiresAt));
    }
    if (!allowed()) return { code: "UNAUTHORIZED" };
    if (
      actor.released &&
      seat?.host &&
      seat.recruitVersion &&
      (cmd.type === "disband" || cmd.type === "leave") &&
      !directory.hostAccount(seat.roomId) &&
      port.recruit
    ) {
      const { roomId: teamId, game, recruitVersion } = seat;
      const live = () => allowed() && !directory.hostAccount(teamId);
      if (
        !(await port.recruit({
          source,
          revision,
          actorId,
          teamId,
          game,
          recruitVersion,
          type: "withdraw",
          current: live,
        }))
      )
        return { code: "DELIVERY_FAILED" };
    }
    if (
      cmd.type === "create" ||
      cmd.type === "accept" ||
      cmd.type === "join" ||
      cmd.type === "quick"
    ) {
      if (!reply.teamId) return { code: "UNAVAILABLE" };
      const error = await arrive(actor, reply.teamId);
      if (error) return error;
    }
    if (reply.teamId && reply.game) {
      const teamId = reply.teamId,
        game = reply.game;
      const owner = () => {
        const s = sameSeat(actor);
        return (
          allowed() && s?.host === true && s.roomId === teamId && s.game === game && !s.playing
        );
      };
      const destination = { source, revision, actorId, game, teamId };
      if (cmd.type === "invite" && cmd.via !== "web") {
        // 投递前后都只承认这一批预留。撤回、接收、拒绝或失效后旧回调不能再使用。
        const held = sameSeat(actor)?.pending;
        const invitations = reply.invitations?.map((t) => ({
          ...t,
          expiresAt: held?.find((o) => o.reference === t.inviteId)?.until ?? 0,
        }));
        const live = () => {
          const pending = sameSeat(actor)?.pending;
          return (
            owner() &&
            !!invitations?.length &&
            invitations.every((t) =>
              pending?.some(
                (o) =>
                  o.reference === t.inviteId &&
                  o.target === hash(t.targetId) &&
                  o.until === t.expiresAt &&
                  o.until > now(),
              ),
            )
          );
        };
        if (
          !invitations ||
          !live() ||
          !(await port.invite?.({ ...destination, current: live, via: cmd.via, invitations }))
        )
          return { code: "DELIVERY_FAILED" };
      }
      if (
        (cmd.type === "create" && cmd.recruit) ||
        cmd.type === "recruit" ||
        (cmd.type === "withdraw" && port.recruit)
      ) {
        const withdrawing = cmd.type === "withdraw";
        const recruitVersion = withdrawing ? seat?.recruitVersion : reply.recruitVersion;
        const live = () => {
          const active = sameSeat(actor)?.recruitVersion;
          return owner() && (withdrawing ? !active : !!recruitVersion && active === recruitVersion);
        };
        if (
          !live() ||
          !(await port.recruit?.({
            ...destination,
            current: live,
            type: withdrawing ? "withdraw" : "recruit",
            ...(recruitVersion ? { recruitVersion } : {}),
          }))
        )
          return { code: "DELIVERY_FAILED" };
      }
    }
    return null;
  }

  async function checkReceipt(actor: Actor, actionId: string): Promise<WebLobbyReply> {
    const row = await api.receipt(actor.ctx.player.id, actionId, actor.receiptScope);
    if (!actor.current()) return rejected("UNAUTHORIZED");
    const receipt: WebLobbyReceipt = { actionId, status: row?.status ?? "missing" };
    // 不能重放旧整帧。只为当前房主重新生成仍属本批的公开句柄。
    if (row && "marks" in row) {
      const seat = sameSeat(actor);
      if (seat?.host && !seat.reservation && !seat.playing) {
        const invites = seat.pending
          .filter((t) => t.until > now() && row.marks.includes(batch(seat.roomId, t.reference)))
          .map((t) => actor.key("sent", t.reference));
        if (invites.length || row.marks.includes(batch(seat.roomId, seat.recruitVersion ?? null))) {
          receipt.scope = actor.key("scope", seat.roomId);
          if (invites.length) receipt.invites = invites;
        }
      }
    }
    return { ok: true, receipt };
  }
  async function request(ctx: WebLobbyContext, input: unknown): Promise<WebLobbyReply> {
    try {
      const current = () =>
        !!ctx.revision &&
        Number.isSafeInteger(ctx.expiresAt) &&
        now() < ctx.expiresAt &&
        ctx.current() &&
        ctx.present() &&
        ctx.revision === entry.lobbyRevision(ctx.source, directory);
      if (!ctx?.sessionId || !id(ctx.discordId) || !ctx.player?.id || !current())
        return rejected("UNAUTHORIZED");
      const value = webCommand(input, directory.games);
      if (!value) return rejected("BAD_COMMAND");
      const command = structuredClone(value);
      if ((await api.account(ctx.discordId)) !== ctx.player.id || !current())
        return rejected("UNAUTHORIZED");
      const prefix = [
        ctx.player.id,
        ctx.sessionId,
        ctx.source.guildId,
        ctx.source.channelId,
        ctx.source.parentId,
        ctx.revision,
      ];
      const key = (purpose: string, value: string) =>
        createHmac("sha256", salt)
          .update(JSON.stringify([...prefix, purpose, value]))
          .digest("base64url")
          .slice(0, 32);
      const receiptScope = hash(JSON.stringify(["lobby-receipt", ...prefix]));
      const actor: Actor = { ctx, key, current, receiptScope };
      if (command.type === "receipt") return await checkReceipt(actor, command.actionId);
      const member = users.get(ctx.discordId);
      if (
        !member ||
        member.sessionId !== ctx.sessionId ||
        !region(member.source, ctx.source) ||
        member.expiresAt !== ctx.expiresAt ||
        !active(member)
      )
        register(ctx);
      let error: Result | null = null;
      if ("actionId" in command) {
        const seconds = Math.max(300, Math.ceil((ctx.expiresAt - now()) / 1000));
        const digest = hash(
          JSON.stringify([
            ...prefix,
            Object.entries(command).sort(([a], [b]) => a.localeCompare(b)),
          ]),
        );
        const identity = [ctx.player.id, command.actionId, digest, receiptScope, seconds] as const;
        const outcome = await api.begin(...identity);
        if (!current()) return rejected("UNAUTHORIZED");
        if (outcome === "stale") return rejected("STALE");
        if (outcome === "new") {
          let delivery: string[] | undefined;
          try {
            error = await run(actor, command, (marks) => {
              delivery = marks;
              return api.record(...identity, { status: "delivery-pending", marks });
            });
          } catch (cause) {
            if (!delivery) throw cause;
            error = { code: "DELIVERY_FAILED" };
          }
          const saved = await api.record(
            ...identity,
            !error
              ? { status: "confirmed" }
              : delivery
                ? { status: "delivery-failed", marks: delivery }
                : { status: error.code === "UNAVAILABLE" ? "pending" : "rejected" },
          );
          if (!saved) return rejected("UNAVAILABLE");
        }
      }
      if (!current()) {
        if (
          !actor.released ||
          !(ctx.confirmRelease?.() ?? (ctx.current() && ctx.present() && now() < ctx.expiresAt))
        )
          return rejected("UNAUTHORIZED");
        // 末张卡消失即撤销选区。只回原会话空帧，避免泄露旧名单或把完成操作报成失败。
        if (error) return rejected(error.code);
        return {
          ok: true,
          state: {
            scope: key("scope", ""),
            receiptScope,
            now: now(),
            counts: { online: 0, waiting: 0, playing: 0, available: 0, watching: 0 },
            games: [],
            rooms: [],
            spectating: [],
            inbox: [],
            page: 1,
            pages: 1,
            seat: null,
            via: [],
            canRecruit: false,
          },
        };
      }
      const snapshot = await state(actor, command);
      if (!current()) return rejected("UNAUTHORIZED");
      return error ? { ok: false, ...error, state: snapshot } : { ok: true, state: snapshot };
    } catch {
      return rejected("UNAVAILABLE");
    }
  }
  return { request, register };
}

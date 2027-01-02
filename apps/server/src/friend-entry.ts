import { createHash, randomBytes, randomUUID } from "node:crypto";
import { id } from "./provider.js";

const games = ["x1", "d1", "m1", "m2", "fuse", "fog", "fh5", "fh8"] as const;
type Game = (typeof games)[number];
const code = () => randomBytes(32).toString("base64url");
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const lifetime = 300;
type LobbyResult =
  | { status: "pending" | "confirmed" | "rejected" }
  | { status: "delivery-pending" | "delivery-failed"; marks: string[] };
const lobbyKey = (owner: string, action: string) => `lobby:${hash(`${owner}/${action}`)}`;

export type EntryRegion = { guildId: string; channelId: string; parentId?: string };
function sameRegion(a: EntryRegion | undefined, b: EntryRegion) {
  return !!a && a.guildId === b.guildId && a.channelId === b.channelId && a.parentId === b.parentId;
}

// 组队直接使用原房、原座位和原房间队列。目录中的账户索引和预留凭据绝不传给 Bot。
type Hold = {
  reference: string;
  target: string;
  until: number;
  revision: string;
};
type Mode = "friends" | "public" | "mixed";
type PublicRoom = {
  roomId: string;
  game: Game;
  owner: string;
  members: number;
  capacity: number;
  publicSlots: number;
  mode: Mode;
  playing: boolean;
  recruitUntil?: number;
  recruitVersion?: number;
};
type TeamStatus = "reserved" | "online" | "ready" | "offline";
type Feature = "friends" | "public" | "mixed" | "recruit" | "browse" | "switch" | "dm" | "watch";
type WatchRow = { teamId: string; game: Game; count: number; ref: string };
const controls = [
  "openWatch",
  "closeWatch",
  "publishRoom",
  "recruit",
  "stopPublic",
  "withdraw",
  "lock",
  "unlock",
  "cancelInvite",
  "transfer",
  "kick",
] as const;
type Control = (typeof controls)[number];
const isControl = (op: unknown): op is Control => controls.some((c) => c === op);
type SocialPlayer = {
  actorId: string;
  seat: number;
  online: boolean;
  alive: boolean;
  watching: false;
};
export type SocialSeat = SocialPlayer & {
  roomId: string;
  game: Game;
  gameId: string | null;
  phase: "waiting" | "playing" | "finished";
  nick: string;
  avatar?: string;
  owner: boolean;
  participants: SocialPlayer[];
  mode: "free";
  private: boolean;
  enabled: boolean;
  pendingReveal?: boolean;
  identitySpeech?: boolean;
};
export type LobbyChange = {
  roomId: string;
  source: EntryRegion;
  accounts: string[];
  /** 邀请接收者的 Discord 字符串 ID 的小写 SHA-256 摘要，仅用于服务端匹配。 */
  targets: string[];
  public: boolean;
  removed?: true;
};
export interface PrivateDirectory {
  onLobby(listener: (change: LobbyChange) => void): () => void;
  social(id: string): SocialSeat | null;
  visibleTables(
    id: string,
    source: EntryRegion,
  ): {
    game: Game;
    roomId: string;
    online: readonly string[];
    playing: boolean;
    host?: { id: string; name: string };
  }[];
  incoming(source: EntryRegion, revision: string, target: string): string[];
  label(source: EntryRegion, roomId: string, id: string): string | undefined;
  readonly features: readonly Feature[];
  capacity(game: Game): number | undefined;
  browse(source: EntryRegion, revision: string, key?: string): PublicRoom[];
  recruitmentAreas?(): EntryRegion[];
  mayWatch(id: string): boolean;
  spectating(source: EntryRegion, key?: string): WatchRow[];
  observe(
    id: string,
    ticket: WatchTicket,
    d1SeatActions?: boolean,
  ): { round: string; packet: unknown } | null;
  hostAccount(teamId: string): string | undefined;
  releaseOffer(
    reference: string,
    source: EntryRegion,
    revision: string,
    current: () => boolean,
    teamId?: string,
  ): Promise<void>;
  enter(
    id: string,
    roomId: string,
    source: EntryRegion,
    current: () => boolean,
    options: {
      game: Game;
      target: string;
      revision: string;
      reference?: string;
      switchFrom?: string;
      recruitVersion?: number;
    },
  ): Promise<boolean>;
  readonly games: readonly Game[];
  summary(): { online: number; waiting: number; playing: number };
  seat(
    accountId: string,
    revision?: string,
  ): {
    roomId: string;
    game: Game;
    members: number;
    capacity: number;
    host: boolean;
    roster: string[];
    statuses: TeamStatus[];
    remaining: number;
    pending: Hold[];
    mode: Mode;
    locked: boolean;
    watchable?: true;
    enabled?: true;
    publicSlots: number;
    recruitUntil?: number;
    recruitVersion?: number;
    owner: string;
    playing: boolean;
    finished?: true;
    revision: number;
    reservation?: string;
    source?: EntryRegion;
    digest: string | null;
  } | null;
  reserve(
    accountId: string,
    game: Game,
    source: EntryRegion,
    current: () => boolean,
    options: {
      teamId: string;
      recruit?: boolean;
      listed?: boolean;
      revision: string;
      offers?: Hold[];
    },
  ): Promise<boolean>;
  claim(
    player: { id: string; displayName: string },
    ticket: Ticket | WatchTicket,
    current: () => boolean,
  ): Promise<boolean>;
  manage(
    id: string,
    teamId: string,
    current: () => boolean,
    change: (
      | {
          op: Control | "decline";
          game: Game;
          target?: string;
          reference?: string;
          targetAccount?: string;
        }
      | { op: "social"; enabled: boolean; game: Game }
      | {
          op: "invite";
          offers: Hold[];
          game: Game;
          distinct: (members: string[]) => Promise<boolean>;
        }
    ) & { revision: string },
  ): Promise<boolean>;
  leave(
    id: string,
    teamId: string,
    disband: boolean,
    current: () => boolean,
    game: Game,
  ): Promise<boolean>;
}
type Seat = NonNullable<ReturnType<PrivateDirectory["seat"]>>;
export interface EntryStore {
  read(key: string): Promise<string | null>;
  consume(key: string): Promise<string | null>;
  put(key: string, value: string, seconds: number, onlyNew?: boolean): Promise<boolean>;
  account(discordId: string, verifiedGuild?: string): Promise<string | null>;
  members(accounts: string[]): Promise<string[]>;
}
type Options = {
  catalog?: "four" | "six" | "seven";
  store: EntryStore;
  origin: string;
  guildId: string;
  allowed: (channelId: string, parentId?: string) => boolean;
  tableGamesFor?: (channelId: string, parentId?: string) => readonly string[];
  now?: () => number;
  /** 维护中返回 null，常驻运行不依赖截止时间。 */
  entryRevision?: () => string | null;
};
type WebAccess = {
  accountId: string;
  current: () => boolean;
  listed?: boolean;
};
type Route = EntryRegion & {
  actorId: string;
  until: number;
  revision: string;
};
type Invite = Route & {
  kind: "join";
  game: Game;
  roomId: string;
  senderId: string;
};
type Ticket = Route & { kind: "seat"; game: Game; roomId: string; reservation: string };
export type WatchTicket = Route & { kind: "watch"; game: Game; roomId: string; ref: string };

// 房主移交和原桌再开不改变建房来源。该字段仅存入原房快照，不发送给网页。
function entryRegion(t: EntryRegion): EntryRegion {
  const { guildId, channelId, parentId } = t;
  return { guildId, channelId, ...(parentId ? { parentId } : {}) };
}
function matchingRoom(t: Invite, directory: PrivateDirectory, reference: string) {
  // 主动移交不撤销已发出的邀请。名单和名额始终以原房当前持有的邀请为准。
  const owner = directory.hostAccount(t.roomId);
  const room = owner ? directory.seat(owner, t.revision) : null;
  return room?.host &&
    sameRegion(room.source, t) &&
    room.roomId === t.roomId &&
    room.members < room.capacity &&
    room.game === t.game &&
    room.digest &&
    room.pending.some((o) => o.reference === reference && o.target === hash(t.actorId))
    ? room
    : null;
}
type Team = {
  id: string;
  revision: number;
  hostId: string;
  memberIds: string[];
  pending: { id: string; inviteId: string; expiresAt: number }[];
  playing?: true;
  finished?: true;
  seats: { id: string; status: TeamStatus }[];
  mode: Mode;
  publicSlots: number;
  locked: boolean;
  watchable?: true;
  recruiting: boolean;
  recruitUntil?: number;
};
type Reply = ReturnType<PrivateDirectory["summary"]> & {
  games?: readonly Game[];
  restricted?: readonly Game[];
  available?: number;
  hasSeat?: true;
  features?: readonly Feature[];
  mode?: Mode;
  publicSlots?: number;
  remaining?: number;
  invitations?: { targetId: string; inviteId: string; expiresAt: number }[];
  switchFrom?: string;
  hostId?: string;
  spectating?: WatchRow[];
  started?: true;
  recruitUntil?: number;
  recruitVersion?: number;
  rooms?: {
    teamId: string;
    hostId: string;
    game: Game;
    mode: Mode;
    members: number;
    capacity: number;
    publicSlots: number;
  }[];
  page?: number;
  pages?: number;
  siteClosed?: true;
  status:
    | "paused"
    | "ok"
    | "no_room"
    | "not_host"
    | "full"
    | "expired"
    | "cooldown"
    | "unavailable"
    | "occupied"
    | "confirm_switch"
    | "wrong_area"
    | "forbidden"
    | "invited";
  team?: Team;
  teamId?: string;
  link?: string;
  game?: Game;
  members?: number;
  capacity?: number;
  expiresAt?: number;
  inviteId?: string;
  targetId?: string;
};
function object(raw: unknown): raw is Record<string, unknown> {
  return !!raw && typeof raw === "object" && !Array.isArray(raw);
}
export function friendEntry({
  catalog,
  store,
  origin,
  guildId,
  allowed,
  tableGamesFor = () => games,
  now = Date.now,
  entryRevision = () => "normal",
}: Options) {
  if (!id(guildId) || new URL(origin).origin !== origin) throw Error("正式服入口配置未确认");
  // 单一房间写入者只暂存提交中的批次，持久冷却和最近邀请在实际留位成功后写。
  const issuing = new Set<string>();
  function availableGames(source: EntryRegion, directory: PrivateDirectory) {
    if (!allowed(source.channelId, source.parentId)) return [];
    const open = tableGamesFor(source.channelId, source.parentId);
    return directory.games.filter((game) => open.includes(game));
  }
  function areaKey(source: EntryRegion) {
    return (
      source?.guildId === guildId &&
      id(source.channelId) &&
      (source.parentId === undefined || id(source.parentId))
    );
  }
  function recruitment(
    directory: PrivateDirectory,
    source: EntryRegion,
    revision: string,
    roomId: string,
    game: Game,
  ) {
    return directory
      .browse(source, revision, roomId)
      .find(
        (r) =>
          roomId === r.roomId &&
          r.game === game &&
          !r.playing &&
          r.recruitUntil &&
          r.recruitUntil > now() &&
          r.recruitVersion,
      );
  }
  function lobbyRevision(source: EntryRegion, directory?: PrivateDirectory) {
    const revision = entryRevision();
    return revision &&
      areaKey(source) &&
      (allowed(source.channelId, source.parentId) ||
        directory?.recruitmentAreas?.().some((r) => sameRegion(r, source)))
      ? revision
      : null;
  }
  // 入口版本由服务端绑定。旧面板、通用加入和未消费的个人链接均不得跨版本开新桌。
  const gameCode = (value: unknown): value is Game =>
    games.some((g) => g === value) && (catalog === "seven" || (value !== "fh5" && value !== "fh8"));
  const current = (r: Route) => typeof r.revision === "string" && r.revision === entryRevision();
  const liveRoute = (r: Route, actor: string) =>
    r.actorId === actor && areaKey(r) && current(r) && now() < r.until;
  function valid(r: Route, actor: string, directory?: PrivateDirectory) {
    if (!liveRoute(r, actor)) return false;
    const enabled = allowed(r.channelId, r.parentId);
    if (!("game" in r)) return enabled;
    if (!gameCode(r.game)) return false;
    if (enabled && tableGamesFor(r.channelId, r.parentId).includes(r.game)) return true;
    // 已签发的本人原席及混合桌邀请只延续到本次招募结束。观战及新建不使用这条路径。
    return !!(
      directory &&
      "kind" in r &&
      (r.kind === "seat" || r.kind === "join") &&
      "roomId" in r &&
      typeof r.roomId === "string" &&
      recruitment(directory, r, r.revision, r.roomId, r.game)
    );
  }
  async function issue(
    t: Ticket | WatchTicket,
    meta: Partial<Reply>,
    stats: ReturnType<PrivateDirectory["summary"]>,
    directory?: PrivateDirectory,
  ): Promise<Reply> {
    if (!current(t)) return { ...stats, status: "paused" };
    const locator = code();
    const seconds = Math.ceil((t.until - now()) / 1000);
    if (
      seconds <= 0 ||
      !(await store.put("entry:" + hash(locator), JSON.stringify(t), seconds, true))
    )
      return { ...stats, status: "expired" };
    // 存储可能在写入期间跨过截止。未交付的随机入口不再返回，由原有短期存储回收。
    if (!current(t)) return { ...stats, status: "paused" };
    if (now() >= t.until || (!allowed(t.channelId, t.parentId) && !valid(t, t.actorId, directory)))
      return { ...stats, status: "expired" };
    return {
      ...stats,
      ...meta,
      status: "ok",
      link: origin + "/invite#locator=" + locator,
      expiresAt: Math.floor(t.until / 1000),
    };
  }
  // 仅通过项目用户的私有进程通道调用，网页及 Cloudflare 路由没有此入口。
  async function request(input: unknown, directory: PrivateDirectory): Promise<Reply> {
    const reply = await respond(input, directory);
    return reply.status === "forbidden"
      ? reply
      : {
          ...reply,
          features: directory.features,
          ...(catalog === "seven" ? { games: reply.games ?? directory.games } : {}),
        };
  }
  async function respond(
    input: unknown,
    directory: PrivateDirectory,
    web?: WebAccess,
  ): Promise<Reply> {
    const denied: Reply = { status: "forbidden", online: 0, playing: 0, waiting: 0 };
    if (
      !object(input) ||
      input.guildId !== guildId ||
      !id(input.actorId) ||
      !id(input.channelId) ||
      !id(input.interactionId)
    )
      return denied;
    const { op, actorId, channelId, interactionId, targetId, parentId } = input;
    if (parentId !== undefined && !id(parentId)) return denied;
    const { recruitVersion } = input;
    if (
      recruitVersion !== undefined &&
      (op !== "publicJoin" ||
        typeof recruitVersion !== "number" ||
        !Number.isSafeInteger(recruitVersion) ||
        recruitVersion < 1)
    )
      return denied;
    if (input.switchFrom !== undefined && op !== "publicJoin" && !(op === "join" && input.inviteId))
      return denied;
    // 关闭不撤回已发招募。只准继续原卡、原邀请或本人当前席位，后面按原房复核。
    const existing =
      op === "recruitState" ||
      op === "inviteState" ||
      op === "join" ||
      op === "decline" ||
      (op === "publicJoin" && recruitVersion !== undefined) ||
      op === "mine" ||
      op === "enter" ||
      op === "team" ||
      op === "teamLeave" ||
      op === "teamDisband" ||
      op === "withdraw";
    if (op !== "admin" && !existing && !allowed(channelId, parentId)) return denied;
    if (
      directory.games.some((g) => !gameCode(g)) ||
      (catalog === "seven" &&
        (!directory.games.includes("fh5") ||
          !directory.games.includes("fh8") ||
          directory.capacity("fh5") !== 5 ||
          directory.capacity("fh8") !== 8))
    )
      return denied;
    const enabled = (feature: Feature) => directory.features.includes(feature);
    if (
      // 频道与私信共享同一组队记录和冷却。投递方式只留在 Bot，不能用它改变房间协议。
      input.delivery !== undefined ||
      ((op === "watch" || op === "watchList" || op === "openWatch" || op === "closeWatch") &&
        !enabled("watch")) ||
      (op !== "watch" && input.watchRef !== undefined) ||
      ((op === "friends" || op === "inviteMany") && !enabled("friends")) ||
      ((op === "browse" || op === "quick") && !enabled("browse")) ||
      ((op === "publishRoom" ||
        op === "recruit" ||
        op === "publicJoin" ||
        op === "quick" ||
        input.recruit === true ||
        web?.listed) &&
        !enabled("public")) ||
      ((op === "recruit" || input.recruit === true) && !enabled("recruit")) ||
      (input.switchFrom !== undefined && !enabled("switch"))
    )
      return denied;
    const stats = directory.summary();
    const revision = entryRevision();
    const selected = input.game;
    // 即使旧面板仍在，未装配的游戏也不能签发开桌凭据。
    if (selected !== undefined && !gameCode(selected)) return denied;
    const open =
      op === "admin"
        ? directory.games
        : availableGames({ guildId, channelId, ...(parentId ? { parentId } : {}) }, directory);
    // 关闭单款不妨碍原席退出、房主解散等待桌或关闭观战，后续仍核实原桌、在局状态与房主权限。
    if (selected && !open.includes(selected) && !existing && op !== "closeWatch")
      return { ...denied, games: open };
    if (
      (op === "create" && !selected) ||
      (op === "game" && (!selected || !revision || !enabled("browse") || !enabled("public"))) ||
      ["panel", "help", "rules", "admin", "publish"].some((v) => v === op)
    )
      return {
        ...stats,
        games: open,
        ...(open.length < directory.games.length
          ? { restricted: directory.games.filter((game) => !open.includes(game)) }
          : {}),
        ...(revision === null ? { siteClosed: true } : {}),
        status: "ok",
        ...(selected ? { game: selected } : {}),
      };
    if (revision === null || (input.revision !== undefined && input.revision !== revision))
      return { ...stats, status: "paused" };
    const until = now() + lifetime * 1000;
    const route: Route = {
      actorId,
      channelId,
      guildId,
      ...(parentId ? { parentId } : {}),
      until,
      revision,
    };
    const paused = { ...stats, status: "paused" } as const;
    const expired = { ...stats, status: "expired" } as const;
    const stale = () => (current(route) ? expired : paused);
    // 入队后按实际目标游戏重读开关，兼容旧面板、无游戏参数的邀请和快速加入。
    let starting: Game | undefined;
    let ongoing: string | undefined;
    const active = () =>
      liveRoute(route, actorId) &&
      (!web || web.current()) &&
      ((allowed(channelId, parentId) &&
        (!starting || tableGamesFor(channelId, parentId).includes(starting))) ||
        (existing &&
          (!starting ||
            !!(ongoing && recruitment(directory, route, route.revision, ongoing, starting)))));
    const area = entryRegion(route);
    const none = { ...stats, status: "no_room" } as const;
    const key =
      typeof input.teamId === "string" && /^[a-f0-9-]{36}$/.test(input.teamId)
        ? input.teamId
        : undefined;
    if (input.teamId !== undefined && !key) return denied;
    const unavailable = { ...stats, status: "unavailable" } as const;
    // Redis 先写单次邀请，再持久化房间预留。连接异常没有证明邀请丢失。
    async function readOffer(reference: string, roomId = key) {
      let value: string | null;
      try {
        value = await store.read("offer:" + reference);
      } catch {
        return undefined;
      }
      if (value === null && active())
        await directory.releaseOffer(reference, area, route.revision, active, roomId);
      return value;
    }
    // 公共卡片的后台核对无需查账号。个人菜单、列表和快速加入都排除本人所在桌。
    const account =
      op === "recruitState" || op === "inviteState"
        ? null
        : (web?.accountId ?? (await store.account(actorId)));
    if (!active()) return stale();
    let seat = account ? directory.seat(account, revision) : null;
    const seatHint = (currentSeat = seat) =>
      currentSeat && sameRegion(currentSeat.source, route) ? { hasSeat: true as const } : {};
    const availableRooms = () =>
      directory
        .browse(area, route.revision)
        .filter(
          (o) =>
            open.includes(o.game) &&
            o.roomId !== seat?.roomId &&
            (!selected || o.game === selected) &&
            o.publicSlots > 0,
        );
    if (op === "game" && selected)
      return {
        ...stats,
        ...seatHint(),
        games: open,
        game: selected,
        available: availableRooms().length,
        ...(seat?.game === selected &&
        sameRegion(seat.source, route) &&
        seat.host &&
        seat.digest &&
        seat.remaining > 0 &&
        (seat.mode === "friends" || enabled("mixed"))
          ? { remaining: seat.remaining }
          : {}),
        status: "ok",
      };
    const listed = () =>
      availableRooms().sort(
        (a, b) =>
          a.publicSlots - b.publicSlots ||
          b.members - a.members ||
          a.roomId.localeCompare(b.roomId),
      );
    if (op === "recruitState" || op === "browse") {
      if (op === "recruitState" && !key) return denied;
      const rows =
        op === "recruitState"
          ? directory
              .browse(area, revision, key)
              .filter((r) => (!selected || selected === r.game) && r.recruitUntil)
          : listed();
      const pages = Math.max(1, Math.ceil(rows.length / 5));
      const page = Math.min(
        pages,
        typeof input.page === "number" && Number.isSafeInteger(input.page) && input.page >= 1
          ? input.page
          : 1,
      );
      const currentRows = rows.slice((page - 1) * 5, page * 5);
      const hosts = currentRows.length ? await store.members(currentRows.map((r) => r.owner)) : [];
      if (!active()) return stale();
      if (hosts.length !== currentRows.length || !hosts.every(id)) return denied;
      if (account && currentRows.length) seat = directory.seat(account, revision);
      const summaries = currentRows.flatMap((row, i) => {
        const found = directory.browse(area, route.revision, row.roomId)[0];
        const hostId = hosts[i];
        return !hostId ||
          !found ||
          found.roomId === seat?.roomId ||
          found.owner !== row.owner ||
          found.game !== row.game ||
          (op === "recruitState" ? !found.recruitUntil : !found.publicSlots)
          ? []
          : [
              {
                teamId: found.roomId,
                hostId,
                game: found.game,
                members: found.members,
                capacity: found.capacity,
                publicSlots: found.publicSlots,
                mode: found.mode,
                ...(op === "recruitState" && found.recruitUntil && found.recruitVersion
                  ? {
                      recruitUntil: Math.floor(found.recruitUntil / 1000),
                      recruitVersion: found.recruitVersion,
                      ...(found.playing ? { started: true as const } : {}),
                    }
                  : {}),
              },
            ];
      });
      if (op === "recruitState")
        return summaries.length ? { ...stats, ...summaries[0], status: "ok" } : none;
      return {
        ...stats,
        ...seatHint(),
        status: "ok",
        games: open,
        rooms: summaries,
        page,
        pages,
      };
    }
    // Bot 恢复时仅按原区域和原引用核对是否还应保留邀请卡，不查询被邀人资料或签发入口。
    if (op === "inviteState") {
      const reference = input.inviteId;
      if (typeof reference !== "string" || !/^[\w-]{22}$/.test(reference)) return denied;
      const raw = await readOffer(reference);
      if (!active()) return stale();
      if (raw === undefined) return unavailable;
      if (!raw) return expired;
      const invitation: Invite = JSON.parse(raw);
      if (
        invitation.kind !== "join" ||
        !sameRegion(invitation, route) ||
        (key && key !== invitation.roomId) ||
        !valid(invitation, invitation.actorId, directory)
      )
        return expired;
      const room = matchingRoom(invitation, directory, reference);
      if (!room) return expired;
      return {
        ...stats,
        status: "ok",
        teamId: invitation.roomId,
        game: room.game,
        capacity: room.capacity,
        members: room.members,
        mode: room.mode,
        publicSlots: room.publicSlots,
        expiresAt: Math.floor(invitation.until / 1000),
      };
    }
    if (op === "watchList" || op === "watch") {
      if (account && !directory.mayWatch(account)) return { ...stats, status: "occupied" };
      if (op === "watchList") {
        if (key) return denied;
        const rows = directory
          .spectating(area)
          .filter((r) => open.includes(r.game) && (!selected || r.game === selected));
        const pages = Math.max(1, Math.ceil(rows.length / 4));
        const page = Math.min(
          pages,
          typeof input.page === "number" && Number.isSafeInteger(input.page) && input.page >= 1
            ? input.page
            : 1,
        );
        return {
          ...stats,
          games: open,
          status: "ok",
          page,
          pages,
          spectating: rows.slice((page - 1) * 4, page * 4),
        };
      }
      const ref = input.watchRef;
      if (!key || !selected || typeof ref !== "string" || !/^[\w-]{22}$/.test(ref)) return denied;
      const available = () =>
        directory.spectating(area, key).some((r) => r.ref === ref && r.game === selected);
      if (!available()) return expired;
      const reply = await issue(
        { ...route, kind: "watch", game: selected, roomId: key, ref },
        { game: selected, games: open },
        stats,
      );
      return active() && available() && (!account || directory.mayWatch(account)) ? reply : stale();
    }
    const latest = (target: string) => "last:" + guildId + ":" + channelId + ":" + target;
    const info = (room: Seat) => ({
      ...directory.summary(),
      game: room.game,
      members: room.members,
      capacity: room.capacity,
      remaining: room.remaining,
      mode: room.mode,
      publicSlots: room.publicSlots,
      teamId: room.roomId,
    });
    // 同一请求只读一次。先移除确已失效的留座，再按房间最新状态计算人数和可邀上限。
    const offersRead = new Map<string, string>();
    async function refreshPending(room: Seat) {
      if (!room.host || !room.pending.length) return room;
      await Promise.all(
        room.pending.map(async ({ reference }) => {
          if (offersRead.has(reference)) return;
          const raw = await readOffer(reference, room.roomId);
          if (raw) offersRead.set(reference, raw);
        }),
      );
      const latest = directory.seat(room.owner, route.revision);
      if (
        latest?.host &&
        latest.roomId === room.roomId &&
        latest.game === room.game &&
        latest.pending.every((o) => offersRead.has(o.reference))
      )
        return latest;
      return undefined;
    }
    // 仅在本人操作的私有消息返回名册和个人网址。网页必须重新通过登录、查座和原房核对。
    async function panel(owner: string, initial: Seat): Promise<Reply> {
      if (!sameRegion(initial.source, route)) return { ...stats, status: "wrong_area" };
      // 网页已在本人连接上完成查座，不能再创建 Discord 个人链接或暴露原始名单。
      if (web)
        return active()
          ? {
              ...info(initial),
              status: "ok",
              ...(initial.recruitVersion ? { recruitVersion: initial.recruitVersion } : {}),
            }
          : stale();
      const room = await refreshPending(initial);
      if (!active()) return stale();
      if (!room) return unavailable;
      if (room.playing && !room.roster.length)
        return { ...info(room), status: "ok", link: origin + "/" };
      const memberIds = await store.members(room.roster);
      const hostId = memberIds[room.roster.indexOf(room.owner)];
      if (
        !hostId ||
        memberIds.length !== room.members ||
        !memberIds.every(id) ||
        memberIds[room.roster.indexOf(owner)] !== actorId
      )
        return denied;
      const targets: Team["pending"] = [];
      for (const offer of room.host ? room.pending : []) {
        const raw = offersRead.get(offer.reference);
        if (!raw) continue;
        const t: Invite = JSON.parse(raw);
        if (
          t.kind === "join" &&
          t.roomId === room.roomId &&
          t.game === room.game &&
          offer.target === hash(t.actorId) &&
          t.revision === revision &&
          t.until > now() &&
          sameRegion(t, route) &&
          !memberIds.includes(t.actorId)
        )
          targets.push({
            id: t.actorId,
            inviteId: offer.reference,
            expiresAt: Math.floor(t.until / 1000),
          });
      }
      const team: Team = {
        id: room.roomId,
        hostId,
        memberIds,
        seats: memberIds.map((id, i) => ({ id, status: room.statuses[i] ?? "offline" })),
        mode: room.mode,
        publicSlots: room.publicSlots,
        locked: room.locked,
        ...(room.watchable ? { watchable: true } : {}),
        recruiting: !!room.recruitUntil,
        ...(room.recruitUntil ? { recruitUntil: Math.floor(room.recruitUntil / 1000) } : {}),
        revision: room.revision,
        pending: targets,
        ...(room.playing ? { playing: true } : {}),
        ...(room.finished ? { finished: true } : {}),
      };
      const same = () => {
        const latest = directory.seat(owner);
        return (
          active() &&
          latest?.roomId === room.roomId &&
          latest.reservation === room.reservation &&
          latest.host === room.host
        );
      };
      if (!same()) return stale();
      const meta = { ...info(room), team };
      if (!room.reservation) return { ...meta, status: "ok", link: origin + "/" };
      // 原邀请被接受后即消费，个人入口独立于邀请的有效期。过期可通过“我的房间”重新获取。
      const reply = await issue(
        {
          ...route,
          kind: "seat",
          roomId: room.roomId,
          game: room.game,
          reservation: room.reservation,
          until: now() + 30 * 60000,
        },
        meta,
        stats,
        directory,
      );
      return same() ? reply : stale();
    }
    // 同一行房间日志中的名额才有效。缓存只负责找回邀请和投递去重。
    async function admit(
      teamId: string,
      game: Game,
      offer?: { reference: string; invitation: Invite },
    ): Promise<Reply> {
      if (!object(input)) return denied;
      if (offer || recruitVersion !== undefined) ongoing = teamId;
      if (
        !open.includes(game) &&
        (!ongoing || !recruitment(directory, route, route.revision, teamId, game))
      )
        return denied;
      starting = game;
      if (seat) {
        if (!sameRegion(seat.source, route)) return { ...stats, status: "wrong_area" };
        if (seat.roomId === teamId || seat.playing || !directory.features.includes("switch"))
          return { ...stats, status: "occupied", game: seat.game };
        if (input.switchFrom === undefined)
          return {
            ...stats,
            status: "confirm_switch",
            switchFrom: seat.roomId,
            game,
            teamId,
            ...(offer ? { inviteId: offer.reference } : {}),
            ...(typeof recruitVersion === "number" ? { recruitVersion } : {}),
          };
        if (input.switchFrom !== seat.roomId) return expired;
      } else if (input.switchFrom !== undefined) return expired;
      const member = account ?? (await store.account(actorId, guildId));
      if (!member) return denied;
      const accept = () => active() && (!offer || valid(offer.invitation, actorId, directory));
      if (!accept()) return stale();
      const joined = await directory.enter(member, teamId, area, accept, {
        game,
        revision: route.revision,
        target: hash(actorId),
        ...(offer ? { reference: offer.reference } : {}),
        ...(seat ? { switchFrom: seat.roomId } : {}),
        ...(typeof recruitVersion === "number" ? { recruitVersion } : {}),
      });
      if (joined && offer) settled(offer.reference, "accepted");
      if (joined && enabled("watch")) await leaveWatch(actorId);
      if (!accept() && !joined) return stale();
      const destination = directory.seat(member, route.revision);
      if (!joined || destination?.roomId !== teamId) {
        if (destination && !seat) return { ...stats, status: "occupied", game: destination.game };
        if (offer) return expired;
        return { ...stats, ...seatHint(destination), status: "full", game };
      }
      return panel(member, destination);
    }
    if (op === "quick" || op === "publicJoin") {
      if (op === "publicJoin" && (!key || !selected)) return denied;
      const target = op === "quick" ? listed()[0] : directory.browse(area, revision, key)[0];
      if (recruitVersion && target?.recruitVersion !== recruitVersion)
        return { ...expired, ...seatHint() };
      if (!target || (selected && target.game !== selected)) return { ...none, ...seatHint() };
      if (target.publicSlots <= 0)
        return { ...stats, ...seatHint(), status: "full", game: target.game };
      return admit(target.roomId, target.game);
    }
    if (op === "decline" || op === "join" || op === "sendInvite") {
      const sending = op === "sendInvite";
      // 通用加入先找新邀请。显式邀请和换桌确认只按原引用处理，不能借旧卡领取入口。
      const generic = op === "join" && input.inviteId === undefined && !key && !selected;
      function missingInvite(failure: Reply): Reply {
        if (!generic || !account) return failure;
        if (!active()) return stale();
        const currentSeat = directory.seat(account, route.revision);
        if (!currentSeat) return failure;
        return {
          ...stats,
          status: sameRegion(currentSeat.source, route) ? "occupied" : "wrong_area",
        };
      }
      const reference =
        sending || input.inviteId !== undefined
          ? input.inviteId
          : await store.read(latest(actorId));
      if (typeof reference !== "string" || !/^[\w-]{22}$/.test(reference))
        return missingInvite(none);
      const value = await readOffer(reference);
      if (value === undefined) return unavailable;
      if (!value) return missingInvite(expired);
      const invitation: Invite = JSON.parse(value);
      if (
        !valid(
          invitation,
          sending ? invitation.actorId : actorId,
          sending ? undefined : directory,
        ) ||
        (sending && (!account || account !== invitation.senderId)) ||
        !sameRegion(invitation, route) ||
        invitation.kind !== "join"
      )
        return missingInvite(denied);
      const teamId = invitation.roomId;
      if ((key && teamId !== key) || (selected && selected !== invitation.game)) return expired;
      const room = matchingRoom(invitation, directory, reference);
      if (!room || (sending && room.owner !== account)) return missingInvite(expired);
      if (op === "decline") {
        const removed = await directory.manage(
          room.owner,
          teamId,
          () => active() && valid(invitation, actorId, directory),
          {
            op,
            game: invitation.game,
            target: hash(actorId),
            reference,
            revision,
          },
        );
        if (removed) settled(reference, "declined");
        return removed ? { ...stats, teamId, status: "ok" } : stale();
      }
      if (sending) {
        const seconds = Math.ceil((invitation.until - now()) / 1000);
        if (
          seconds <= 0 ||
          !(await store.put("sent:" + reference, "1", seconds, true)) ||
          !valid(invitation, invitation.actorId)
        )
          return expired;
        const currentRoom = matchingRoom(invitation, directory, reference);
        if (!currentRoom || currentRoom.owner !== account) return expired;
        return {
          ...info(currentRoom),
          status: "ok",
          targetId: invitation.actorId,
          expiresAt: Math.floor(invitation.until / 1000),
        };
      }
      return admit(teamId, room.game, { reference, invitation });
    }
    if (op === "create") {
      if (!selected) return denied;
      starting = selected;
      if (seat) return { ...stats, status: "occupied", game: seat.game };
      if (!web && !(await store.put(`create:${interactionId}`, "1", lifetime, true)))
        return { ...stats, status: "unavailable" };
      if (!active()) return stale();
      const member = account ?? (await store.account(actorId, guildId));
      if (!member) return denied;
      if (
        !(await directory.reserve(member, selected, area, active, {
          teamId: randomUUID(),
          recruit: input.recruit === true,
          ...(web?.listed ? { listed: true } : {}),
          revision,
        }))
      )
        return active() ? { ...stats, status: "occupied" } : stale();
      if (enabled("watch")) await leaveWatch(actorId);
      const created = directory.seat(member, revision);
      return created ? panel(member, created) : expired;
    }
    if (key && seat?.roomId !== key) return expired;
    if (seat && !sameRegion(seat.source, route)) return { ...stats, status: "wrong_area" };
    if (op === "friends" || op === "invite" || op === "inviteMany") {
      const game = selected ?? seat?.game;
      if (!game) return op === "invite" ? none : denied;
      if (!open.includes(game)) return denied;
      starting = game;
      if (seat && (seat.playing || seat.game !== game))
        return { ...stats, status: "occupied", game: seat.game };
      if (seat && !seat.host) return { ...stats, status: "not_host" };
      if ((op === "invite" || web) && !seat) return none;
      if (seat?.pending.length) {
        const currentSeat = await refreshPending(seat);
        if (!active()) return stale();
        if (!currentSeat) return unavailable;
        seat = currentSeat;
      }
      const capacity = directory.capacity(game);
      if (!capacity) return denied;
      const remaining = seat?.remaining ?? capacity - 1;
      const summary = seat ? info(seat) : { ...stats, game, remaining, capacity };
      if (op === "friends" || (op === "invite" && targetId === undefined))
        return { ...summary, status: remaining && (!seat || seat.digest) ? "ok" : "full" };
      const targets = op === "invite" ? [targetId] : input.targetIds;
      if (
        !Array.isArray(targets) ||
        !targets.length ||
        targets.length >= capacity ||
        !targets.every(id) ||
        targets.includes(actorId) ||
        new Set(targets).size !== targets.length
      )
        return denied;
      if (seat?.pending.some((o) => targets.some((target) => o.target === hash(target))))
        return { ...summary, status: "cooldown" };
      if ((seat && !seat.digest) || targets.length > remaining)
        return { ...summary, status: "full" };
      if (!active()) return stale();
      const owner = account ?? (await store.account(actorId, guildId));
      if (!owner) return denied;
      const teamId = seat?.roomId ?? randomUUID();
      const invitations = targets.map((targetId) => ({
        targetId,
        inviteId: randomBytes(16).toString("base64url"),
        expiresAt: Math.floor(until / 1000),
      }));
      if (seat && seat.mode !== "friends" && !enabled("mixed")) return denied;
      const keys = targets.map((target) => "cool:" + actorId + ":" + target);
      if (keys.some((key) => issuing.has(key))) return { ...summary, status: "cooldown" };
      for (const key of keys) issuing.add(key);
      try {
        const prior = await Promise.all(keys.map((k) => store.read(k)));
        if (prior.some((v) => v !== null)) return { ...summary, status: "cooldown" };
        const offers: Hold[] = [];
        for (const { targetId, inviteId } of invitations) {
          if (!active()) return stale();
          const invitation: Invite = {
            ...route,
            actorId: targetId,
            kind: "join",
            senderId: owner,
            roomId: teamId,
            game,
          };
          const seconds = Math.ceil((until - now()) / 1000);
          if (seconds <= 0) return stale();
          if (!(await store.put("offer:" + inviteId, JSON.stringify(invitation), seconds, true)))
            return { ...stats, status: "unavailable" };
          if (!active()) return stale();
          offers.push({
            reference: inviteId,
            target: hash(targetId),
            until,
            revision,
          });
        }
        if (!active()) return stale();
        // 被邀人可能刚首次建档并通过公开席入队。写入时仅批量查询当前队友，
        // 不预建受邀账户，也不把 Discord ID 写进房间日志。
        let conflict: Reply | undefined;
        const distinct = async (members: string[]) => {
          try {
            const current = await store.members(members);
            if (current.length !== members.length || !current.every(id))
              conflict = { ...stats, status: "unavailable" };
            else if (current.some((actor) => targets.includes(actor))) conflict = denied;
          } catch {
            conflict = { ...stats, status: "unavailable" };
          }
          return !conflict;
        };
        const accepted = seat
          ? await directory.manage(owner, teamId, active, {
              op: "invite",
              offers,
              game,
              revision,
              distinct,
            })
          : await directory.reserve(owner, game, area, active, { teamId, offers, revision });
        if (!seat && accepted && enabled("watch")) await leaveWatch(actorId);
        if (!active()) return stale();
        if (conflict) return conflict;
        const updated = directory.seat(owner, revision);
        if (!accepted || updated?.roomId !== teamId)
          return updated?.roomId === teamId
            ? { ...info(updated), status: "full" }
            : { ...stats, status: "occupied" };
        const seconds = Math.ceil((until - now()) / 1000);
        if (seconds <= 0) return stale();
        const writes = await Promise.all([
          ...keys.map((k) => store.put(k, String(now() + 60_000), 60)),
          ...invitations.map(({ targetId, inviteId }) =>
            store.put(latest(targetId), inviteId, seconds),
          ),
        ]);
        if (!active()) return stale();
        if (writes.some((ok) => !ok)) return { ...stats, status: "unavailable" };
        if (op === "invite" && invitations[0])
          return {
            ...info(updated),
            status: "invited",
            inviteId: invitations[0].inviteId,
            expiresAt: Math.floor(until / 1000),
          };
        const result = await panel(owner, updated);
        return result.status === "ok" ? { ...result, invitations } : result;
      } finally {
        for (const key of keys) issuing.delete(key);
      }
    }
    if (!existing && !isControl(op)) return denied;
    if (!account || !seat) return none;
    if (!allowed(channelId, parentId) && (!seat.recruitUntil || seat.playing)) return denied;
    if (op === "mine") return panel(account, seat);
    if (key === seat.roomId) {
      // 换游戏保留房号。旧六款卡片没有玩法，只在原六款桌兼容其管理操作。
      if (selected !== undefined && selected !== seat.game) return expired;
      if (op === "team" || op === "enter") return panel(account, seat);
      if (selected === undefined && (seat.game === "fh5" || seat.game === "fh8")) return expired;
      if (op === "teamLeave" || op === "teamDisband") {
        const disband = op === "teamDisband";
        if (disband && !seat.host) return { ...stats, status: "not_host" };
        if (seat.playing) return { ...stats, status: "occupied", game: seat.game };
        if (!(await directory.leave(account, seat.roomId, disband, active, seat.game)))
          return stale();
        return { ...directory.summary(), teamId: seat.roomId, status: "ok" };
      }
      if (isControl(op)) {
        if (op === "publishRoom" || op === "recruit" || op === "unlock" || op === "openWatch") {
          if (!open.includes(seat.game)) return denied;
          starting = seat.game;
        }
        const toggleWatch = op === "openWatch" || op === "closeWatch";
        if (toggleWatch && selected !== seat.game) return expired;
        if (!seat.host) return { ...stats, status: "not_host" };
        if (seat.playing && !(op === "transfer" && seat.finished))
          return { ...stats, status: "occupied", game: seat.game };
        let reference: string | undefined;
        if (op === "cancelInvite") {
          if (typeof input.inviteId !== "string" || !/^[\w-]{22}$/.test(input.inviteId))
            return denied;
          reference = input.inviteId;
          if (!seat.pending.some((o) => o.reference === reference)) return expired;
        }
        let targetAccount: string | null = null;
        if (op === "transfer" || op === "kick") {
          if (!id(targetId) || targetId === actorId) return denied;
          targetAccount = await store.account(targetId);
          if (!active() || !targetAccount || !seat.roster.includes(targetAccount)) return stale();
        }
        if ((op === "recruit" || op === "publishRoom") && seat.pending.length && !enabled("mixed"))
          return denied;
        if (
          !(await directory.manage(account, key, active, {
            op,
            revision,
            game: seat.game,
            ...(reference ? { reference } : {}),
            ...(targetAccount ? { targetAccount } : {}),
          }))
        )
          return stale();
        if (reference) settled(reference, "cancelled");
        if (op === "withdraw" && !allowed(channelId, parentId))
          return { ...directory.summary(), game: seat.game, teamId: key, status: "ok" };
        const updated = directory.seat(account, revision);
        return updated?.roomId === key ? panel(account, updated) : expired;
      }
    }
    return denied;
  }
  async function take(
    digest: string,
    actorId: string,
    allowWatch = false,
    accepts?: (game: Game) => boolean,
    directory?: PrivateDirectory,
  ): Promise<Ticket | WatchTicket | null> {
    if (!/^[a-f0-9]{64}$/.test(digest) || !id(actorId)) return null;
    const key = "entry:" + digest;
    const value = await store.read(key);
    if (!value) return null;
    const t: Ticket | WatchTicket = JSON.parse(value);
    // 先比本人，再原子消费。转发链接不影响原受邀者，多端并发也只能有一个赢家。
    if (
      !(t.kind === "seat" || (allowWatch && t.kind === "watch")) ||
      !gameCode(t.game) ||
      !valid(t, actorId, directory) ||
      (accepts !== undefined && accepts(t.game) !== true)
    )
      return null;
    return (await store.consume(key)) === value && valid(t, actorId, directory) ? t : null;
  }
  // 只在准备及再开时读取本机标志。排队或核对全桌资格期间发生维护，意向不跨维护生效。
  function startGuard(directory?: PrivateDirectory) {
    const revision = entryRevision();
    return (source: EntryRegion, game?: Game, continuing = false) =>
      revision !== null &&
      revision === entryRevision() &&
      areaKey(source) &&
      (continuing ||
        (revision === lobbyRevision(source, directory) &&
          (game === undefined || tableGamesFor(source.channelId, source.parentId).includes(game))));
  }
  // 单次链接只负责入场。恢复时按服务端会话查找观战许可，缓存中没有公开帧、牌局或玩家操作。
  // 以账号撤回许可，读取时另核原会话。跨端登录不会接走观战，入队后旧端也不会再恢复。
  const watchKey = (actor: string) => "watch:" + hash(actor);
  async function bindWatch(t: WatchTicket, session: string, expiresAt: number) {
    const seconds = Math.ceil((expiresAt - now()) / 1000);
    if (!session || seconds <= 0 || !valid(t, t.actorId)) return null;
    const saved = { ...t, until: expiresAt };
    const ok = await store.put(
      watchKey(t.actorId),
      JSON.stringify({ ticket: saved, session: hash(session) }),
      seconds,
    );
    return ok && valid(t, t.actorId) ? saved : null;
  }
  async function resumeWatch(session: string, actor: string) {
    const raw = session && (await store.read(watchKey(actor)));
    if (!raw) return null;
    const { ticket: t, session: bound }: { ticket: WatchTicket; session: string } = JSON.parse(raw);
    if (bound !== hash(session)) return null;
    return t.kind === "watch" && gameCode(t.game) && valid(t, actor) ? t : null;
  }
  async function leaveWatch(actor: string) {
    await store.consume(watchKey(actor));
  }
  // 最近结果仅用于发件提示，真实有效性始终取原房预留与单次邀请的交集。
  type Resolution = "accepted" | "declined" | "cancelled";
  const finished = new Map<string, { status: Resolution; until: number }>();
  function settled(reference: string, status: Resolution) {
    const at = now();
    for (const [key, row] of finished) {
      if (row.until > at && finished.size < 4096) break;
      finished.delete(key);
    }
    finished.set(reference, { status, until: at + lifetime * 1000 });
  }
  // 仅同进程网页大厅适配器可用。它负责从服务端会话构造主体、验证原区、解析公开操作。
  const lobby = {
    now,
    account: (actor: string) => store.account(actor),
    members: (accounts: string[]) => store.members(accounts),
    invoke: (input: unknown, directory: PrivateDirectory, access: WebAccess) =>
      respond(input, directory, access),
    async invitation(
      reference: string,
      source: EntryRegion,
      directory: PrivateDirectory,
      actor: string,
      incoming: boolean,
      current: () => boolean,
    ) {
      const value = await store.read(`offer:${reference}`);
      if (!current()) return null;
      if (!value) {
        const revision = lobbyRevision(source);
        if (revision) await directory.releaseOffer(reference, source, revision, current);
        return null;
      }
      const invitation: Invite = JSON.parse(value);
      if (
        invitation.kind !== "join" ||
        !sameRegion(invitation, source) ||
        !valid(invitation, invitation.actorId, directory) ||
        (incoming && invitation.actorId !== actor)
      )
        return null;
      const seat = matchingRoom(invitation, directory, reference);
      if (!seat || (!incoming && seat.owner !== actor)) return null;
      return { invitation, seat };
    },
    async retryAt(sender: string, target: string) {
      const v = Number(await store.read(`cool:${sender}:${target}`));
      return Number.isSafeInteger(v) && v > now() ? v : undefined;
    },
    resolution(reference: string) {
      const row = finished.get(reference);
      return row && now() < row.until ? row.status : undefined;
    },
    // 复用同一短期幂等键。只存请求、资格范围和投递批次的摘要，不留邀请凭据或收件人。
    async begin(owner: string, action: string, digest: string, scope: string, seconds: number) {
      const key = lobbyKey(owner, action);
      if (await store.put(key, `${digest}:${scope}:pending`, seconds, true)) return "new";
      const raw = await store.read(key);
      return raw === `${digest}:ok` || raw === `${digest}:${scope}:confirmed`
        ? "confirmed"
        : "stale";
    },
    record(
      owner: string,
      action: string,
      digest: string,
      scope: string,
      seconds: number,
      result: LobbyResult,
    ) {
      const marks = "marks" in result ? result.marks : [];
      return store.put(
        lobbyKey(owner, action),
        [digest, scope, result.status, ...marks].join(":"),
        seconds,
      );
    },
    async receipt(owner: string, action: string, scope: string): Promise<LobbyResult | null> {
      const raw = await store.read(lobbyKey(owner, action));
      if (!raw) return null;
      const [digest, saved, status, ...marks] = raw.split(":");
      if (saved !== scope || !digest || !/^[a-f0-9]{64}$/.test(digest)) return null;
      if (status === "pending" || status === "confirmed" || status === "rejected")
        return { status };
      if (
        (status === "delivery-pending" || status === "delivery-failed") &&
        marks.every((m) => /^[a-f0-9]{64}$/.test(m))
      )
        return { status, marks };
      return null;
    },
  };
  return {
    request,
    take,
    valid,
    startGuard,
    availableGames,
    bindWatch,
    resumeWatch,
    leaveWatch,
    lobbyRevision,
    lobby,
  };
}
export type FriendEntry = ReturnType<typeof friendEntry>;

import type { AreaRules } from "./access.js";
import type { AreaOperation } from "./area-directory.js";
import type { Rest } from "./discord-rest.js";
export type GameCode = "x1" | "d1" | "m1" | "m2" | "fuse" | "fog" | "fh5" | "fh8";
export type RoomFeature =
  "friends" | "public" | "mixed" | "recruit" | "browse" | "switch" | "dm" | "watch";
export type WatchRoom = Readonly<{
  teamId: string;
  game: GameCode;
  count: number;
  ref: string;
}>;
export type BrowseRoom = Readonly<{
  teamId: string;
  game: GameCode;
  hostId: string;
  members: number;
  capacity: number;
  publicSlots: number;
  mode: "public" | "mixed";
}>;
export type LobbyAction =
  | "friends"
  | "inviteMany"
  | "cancelInvite"
  | "transfer"
  | "kick"
  | "recruit"
  | "publishRoom"
  | "stopPublic"
  | "withdraw"
  | "lock"
  | "unlock"
  | "browse"
  | "watchList"
  | "watch"
  | "openWatch"
  | "closeWatch"
  | "quick"
  | "publicJoin"
  | "recruitState"
  | "inviteState";
export type Intent = Readonly<{
  op:
    | LobbyAction
    | "panel"
    | "game"
    | "create"
    | "join"
    | "invite"
    | "mine"
    | "team"
    | "teamLeave"
    | "teamDisband"
    | "enter"
    | "help"
    | "rules"
    | "admin"
    | "publish";
  /** 仅展示本地说明，不传给房间作为可开桌游戏。 */
  preview?: GameCode;
  game?: GameCode;
  targetId?: string;
  targetIds?: readonly string[];
  delivery?: "channel" | "dm";
  recruit?: true;
  recruitVersion?: number;
  watchRef?: string;
  page?: number;
  /** 列表来源与选中的队员只用于本人面板，不能代替目标玩法或成员资格。 */
  browseAll?: true;
  browseBack?: { game?: GameCode; page: number };
  memberId?: string;
  switchFrom?: string;
  inviteId?: string;
  /** 此参数只决定本人消息的展示，在提交房间操作前移除。 */
  view?:
    | "more"
    | "disband"
    | "select"
    | "recruit"
    | "member"
    | "fhRecruit"
    | "fhBrowse"
    | "fhWatch";
  /** 组队按钮只标识原房，不能作为入席依据。 */
  teamId?: string;
}>;

export type ComponentData = Readonly<{
  component_type: 2 | 3 | 5;
  custom_id: string;
  values?: readonly string[];
  /** 来自本应用的私密选择器，确认时再次核实目标权限。 */
  selection?: readonly string[];
}>;

export type Entry = Readonly<{
  guildId: string;
  channelId: string;
  actorId: string;
  parentId?: string;
}>;

// 只在本次本地授权使用，不向游戏服务、消息或日志传递。
export type AccessProof = Readonly<{
  actorId: string;
  guildId: string;
  channelId: string;
  canView: boolean;
  ancestorIds: readonly string[];
}>;

export type Authorization = Entry & {
  op: Intent["op"] | "spectate";
  roleIds: readonly string[];
  channelType: number;
  proof: AccessProof;
};

// 当前位置始终取自原交互。授权目标只能来自原生区域指令，按钮只负责本人翻页。
export type AreaQuery =
  | { view: "overview" }
  | { view: "list"; page: number }
  | { view: "target"; action: AreaOperation; id: string };
export type AreaRequest = Authorization & {
  op: "admin";
  query: AreaQuery;
  interactionId: string;
};

// 可选卡片适配。引用仅供公开定位，不是邀请链接、口令、用户 ID 或身份凭据。
export type CardRequest = Entry & {
  game?: GameCode;
  revision?: string | null;
  op: "sendInvite" | "join" | "decline";
  inviteRef: string;
  interactionId: string;
  messageId: string;
};
export type CardDecision<Result> =
  | { kind: "send"; targetId: string; summary: string; expiresAt?: number; teamId?: string }
  | { kind: "join"; result: Result }
  | { kind: "declined"; teamId?: string }
  | { kind: "unavailable" };

// 缺 game 的 create、缺 targetId 的 invite 只打开选择器。join 和 mine 始终以 actorId 为本人。
// 以 interactionId 在服务端做幂等。邀请只在服务端绑定目标，禁止向邀请人返回受邀者链接。
// 管理招募只能由已核准的管理入口调用，玩家组件不产生该意图。
export type GameRequest = Entry &
  Omit<Intent, "op"> & {
    op: Intent["op"] | "dismissRecruitment" | "releaseClosed";
    interactionId: string;
    revision?: string | null;
  };
export type Message = Readonly<{
  content?: string;
  embeds?: readonly unknown[];
  components?: readonly unknown[];
}>;

export type BotPorts<Result> = {
  applicationId: string;
  guildId: string;
  allowsGuild: (guildId: string) => boolean;
  enabledGames: readonly GameCode[];
  entryRevision?: () => string | null;
  authorize: (entry: Authorization) => boolean | Promise<boolean>;
  classifyText?: (parent: unknown, id: string) => Promise<AreaRules>;
  postArea?: (
    entry: Authorization,
    action: "status" | "open" | "close" | "denied",
    signal: AbortSignal,
    rest: Rest,
  ) => Promise<Message | undefined>;
  manageArea?: (
    request: AreaRequest,
    signal: AbortSignal,
    rest: Rest,
  ) => Message | Promise<Message>;
  decode: (data: ComponentData) => Intent | undefined | null;
  render: (intent: Intent, result: Result, actorId?: string) => Message;
  game: { request: (request: GameRequest, signal: AbortSignal) => Promise<Result> };
  cards?: {
    reference: (invited: Result) => string | undefined;
    request: (input: CardRequest, signal: AbortSignal) => Promise<CardDecision<Result>>;
  };
  // 唯一可以出现在本人回复中的网页入口，来自游戏服务；没有入口则返回 undefined。
  privateLink: (result: Result) => string | undefined;
  origin: string;
  panelDirectory: string;
  tableAreas?: ReturnType<typeof import("./area-store.js").areaStore>;
  // 仅用于持久招募卡复核原授权位置，不能替代玩家本人的资格核验。
  recruitAllowed?: (channelId: string, parentId?: string) => boolean;
  // 仅常驻 Linux 入口装配。复用此路由已核准的消息绑定和招募队列。
  openWeb?: (
    rest: Rest,
    publish: import("./invitation-cleanup.js").PublishInvite,
    update: ReturnType<typeof import("./recruitment.js").recruitment>["update"],
    stop: AbortSignal,
  ) => Promise<void>;
  // 仅由进程装配固定的常驻面板 PNG，渲染器不接触附件和文件名。
  banner?: Uint8Array;
};

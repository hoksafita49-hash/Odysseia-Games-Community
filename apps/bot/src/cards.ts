import { deployment } from "@odysseia/core/deployment";
import { brand, palette } from "./appearance.js";
import { isId } from "./config.js";
import { record } from "./discord-rest.js";
import type { BrowseRoom, ComponentData, Intent, RoomFeature, WatchRoom } from "./live-types.js";
import {
  activeGames,
  browseSource,
  control,
  decodeLobby,
  fenghuo,
  gameMarks,
  games,
  hasFenghuo,
  invitees,
  isFenghuo,
  type LobbyControl,
  matchesGame,
  memberSelect,
  teamAction,
  watchBack,
} from "./lobby.js";
import { isTeamId, type Team, validTeam } from "./team-panels.js";
import { changedWatch, watchDirectory, watchEntry, watchSetting } from "./watch.js";

type Game = keyof typeof games;
const order: Game[] = ["x1", "d1", "m1", "m2", "fuse", "fog"];
const icons = {
  join: "🚪",
  mine: "🏠",
  help: "📖",
  create: "✨",
  rules: "📜",
  panel: "↩️",
} as const;
const title = brand;
const names = (Object.keys(games) as Game[])
  .filter((id) => !isFenghuo(id))
  .map((id) => games[id][0]);
const source = deployment();
export const sourceLine = source
  ? `[查看本版本源码 · ${source.revision.slice(0, 8)}](${source.sourceUrl})`
  : undefined;
const sourceLines = sourceLine ? ["", sourceLine] : [];
const intro = [
  "**随时组局，尽兴而玩。**",
  "",
  names.slice(0, 3).join(" · "),
  names.slice(3).join(" · "),
].join("\n");
const labels = {
  join: "加入房间",
  mine: "我的房间",
  help: "游戏指南",
  create: "创建房间",
  rules: "游戏规则",
  panel: "返回",
} as const;
const statuses = {
  online: "运行正常",
  maintenance: "维护中",
  paused: "🔒 服务维护中，可查看游戏规则",
  emergency: "紧急维护",
  offline: "暂不可用",
};
type Room = Readonly<{ game: Game; host: string; players: number; capacity: number }>;

// 由宿主交入已核准的显示字段与可用操作。邀请只传给指定受众，链接仅用于本人的房间。
export type CardResult = Readonly<{
  actions?: readonly (Exclude<keyof typeof labels, "panel"> | "invite" | "publish")[];
  status?: keyof typeof statuses;
  features?: readonly RoomFeature[];
  /** 当前房间服务实际装配的游戏，仅用于个人菜单和公共目录。 */
  games?: readonly Game[];
  restricted?: readonly Game[];
  online?: number;
  waiting?: number;
  playing?: number;
  popular?: Game;
  available?: number;
  privateLink?: string;
  room?: Room;
  // 时间均为宿主提供的 Unix 毫秒，使用 Discord 自带的相对时间显示。
  invitation?: Room & { open: number; reserved: number; expiresAt: number; now: number };
  rules?: string;
}>;

function button(op: keyof typeof labels, game?: Game, label: string = labels[op]) {
  return {
    type: 2,
    style: op === "create" || op === "join" ? 1 : 2,
    label,
    emoji: { name: icons[op] },
    custom_id: `og:1:${op}${game ? `:${game}` : ""}`,
  } as const;
}
type Control =
  | LobbyControl
  | ReturnType<typeof button>
  | { type: 2; style: 5; label: string; url: string; emoji: { name: string } };

function card(
  heading: string,
  description: string,
  rows: Control[][],
  options: { public?: boolean; gold?: boolean; color?: number; footer?: string } = {},
) {
  return {
    ...(options.public ? {} : { flags: 64 as const }),
    allowed_mentions: { parse: [] },
    embeds: [
      {
        title: heading,
        description,
        color: options.color ?? (options.gold ? palette.amber : palette.jade),
        ...(options.footer ? { footer: { text: options.footer } } : {}),
      },
    ],
    components: rows
      .filter((row) => row.length > 0)
      .map((components) => ({ type: 1 as const, components })),
  };
}
function count(n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
}
function playerCount(game: Game) {
  const [, min, max] = games[game];
  return `${min === max ? min : `${min}～${max}`} 人`;
}

// fh 仅用于菜单分组。服务端只接收玩家明确选定的 fh5 或 fh8。
function products(list: readonly Game[]) {
  return [...list.filter((id) => !isFenghuo(id)), ...(hasFenghuo(list) ? ["fh" as const] : [])];
}
function product(id: Game | "fh") {
  return id === "fh"
    ? { label: "烽火三国", value: id, description: "5 或 8 人", emoji: { name: gameMarks.fh5 } }
    : {
        label: games[id][0],
        value: id,
        description: playerCount(id),
        emoji: { name: gameMarks[id] },
      };
}
function plain(value: string) {
  return value
    .normalize("NFKC")
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(/[<>@`*_~|[\]()\\:#]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}
function roomText(room: Room) {
  const host = Array.from(plain(room.host).replaceAll(".", "．")).slice(0, 48).join("");
  return [host && `房主 · ${host}`, `免费私人房 · ${room.players}/${room.capacity} 人`]
    .filter(Boolean)
    .join("\n");
}

function privateUrl(origin?: string, link?: string) {
  if (!origin || !link || !URL.canParse(link)) return;
  const url = new URL(link);
  if (url.protocol !== "https:" || url.origin !== origin || url.username || url.password) return;
  return link;
}

function pickerFor(game?: Game, teamId?: string): Control {
  return {
    type: 5,
    custom_id:
      teamId && game
        ? `og:team:invite:${teamId}:${game}`
        : game
          ? `og:1:invite:${game}`
          : "og:1:invite",
    placeholder: "💌  邀请好友 · 选择一位成员",
    min_values: 1,
    max_values: 1,
  };
}

function enter(link?: string, label = "进入房间"): Control[] {
  return link ? [{ type: 2, style: 5, label, emoji: { name: "🎮" }, url: link }] : [];
}

// 仅解释控件。每次交互的用户、区域、游戏资格和邀请绑定由接收层和游戏服务重新判定。
export function createCards(released: readonly Game[], origin?: string) {
  const enabled = Object.freeze(
    [...order, ...fenghuo].filter(
      (game) => released.includes(game) && (!isFenghuo(game) || hasFenghuo(released)),
    ),
  );

  function privateLink(data: CardResult) {
    if (!data.room || !activeGames(enabled, data.games).includes(data.room.game)) return;
    return privateUrl(origin, data.privateLink);
  }

  function decode(data: { component_type: number; custom_id: string; values?: readonly string[] }) {
    const { component_type: type, custom_id: id, values } = data;
    if (type === 2 && values === undefined) {
      for (const op of ["panel", "mine", "help", "join"] as const) {
        if (id === button(op).custom_id) return { op };
      }
      for (const game of enabled) {
        for (const op of ["create", "rules", "join"] as const) {
          if (id === button(op, game).custom_id) return { op, game };
        }
      }
    }
    if (!Array.isArray(values) || values.length !== 1) return;
    if (type === 3 && id === "og:1:game") {
      if (values[0] === "fh" && hasFenghuo(enabled)) return { op: "game" } as const;
      const game = enabled.find((item) => item === values[0] && !isFenghuo(item));
      if (game) return { op: "game", game } as const;
    }
    if (type === 5 && isId(values[0])) {
      const game = enabled.find((item) => id === `og:1:invite:${item}`);
      if (game) return { op: "invite", game, targetId: values[0] } as const;
    }
    return undefined;
  }

  function render({ op, game }: { op: string; game?: Game }, data: CardResult) {
    const { status, actions = [], room, invitation } = data;
    const open = status === undefined || status === "online";
    const state = status && Object.hasOwn(statuses, status) ? statuses[status] : "";
    const back = button("panel");
    const catalog = activeGames(enabled, data.games);
    const active = enabled.filter((id) => catalog.includes(id));
    const browse = open && active.length && data.features?.includes("browse");
    const watch = open && active.length && data.features?.includes("watch");
    const friends = open && data.features?.includes("friends");
    const home = op === "publish" || op === "panel";
    const choices = products(data.games && home ? [...order, ...active.filter(isFenghuo)] : active);
    const menu: Control[] = choices.length
      ? [
          {
            type: 3,
            custom_id: "og:1:game",
            placeholder: "请选择想玩的游戏",
            min_values: 1,
            max_values: 1,
            options: choices.map((id) => {
              const live = id === "fh" || active.includes(id);
              const entry = product(id);
              const restricted = id !== "fh" && data.restricted?.includes(id);
              return {
                value: live ? id : `preview:${id}`,
                label: live
                  ? entry.label
                  : `${entry.label} · ${restricted ? "本区未开放" : "开发中"}`,
                description: `${entry.description}  ·  ${live && data.features?.includes("public") ? "免费私人房 / 公开房" : "免费私人房"}${live ? "" : restricted ? "  ·  仅查看说明" : "  ·  仅查看进度"}`,
                emoji: entry.emoji,
              };
            }),
          },
        ]
      : [];
    const mine = actions.includes("mine") ? [button("mine")] : [];
    const details = (item: Game) =>
      actions.includes("rules") ? [button("rules", item, "查看规则")] : [];
    const unavailable = () =>
      card(
        "📭  没有可用的邀请",
        "请确认你在房主发起游戏的原频道或帖子。\n邀请过期后，请房主重新邀请。",
        [[back]],
        { color: palette.amber },
      );
    const valid = (r: Room) =>
      active.includes(r.game) &&
      (!game || r.game === game) &&
      count(r.players) &&
      count(r.capacity) &&
      r.players > 0 &&
      r.players <= r.capacity &&
      r.capacity >= games[r.game][1] &&
      r.capacity <= games[r.game][2];
    if (home) {
      const stats = [
        count(data.online) && `🟢 在线 ${data.online} 人`,
        count(data.waiting) && `🪑 等待开局 ${data.waiting} 桌`,
        count(data.playing) && `🎮 对局中 ${data.playing} 桌`,
        data.popular && active.includes(data.popular) && `热门 · ${games[data.popular][0]}`,
        state,
      ]
        .filter(Boolean)
        .join("   ");
      const available = products(active)
        .map((key) => product(key).label)
        .join(" · ");
      const overview = [hasFenghuo(active) ? `${intro} · 烽火三国` : intro, ...sourceLines].join(
        "\n",
      );
      const upcoming =
        data.games &&
        order
          .filter((id) => !active.includes(id) && !data.restricted?.includes(id))
          .map((id) => games[id][0]);
      return card(
        title,
        stats ? `${overview}\n\n${stats}` : overview,
        [
          menu,
          [
            ...(browse
              ? [
                  control("browse:all:1", "浏览房间", "🔎"),
                  control("quick:all", "快速加入", "⚡", 1),
                ]
              : []),
            ...(open && actions.includes("join") ? [button("join")] : []),
            ...mine,
            ...(actions.includes("help") ? [button("help")] : []),
          ],
        ],
        {
          public: op === "publish",
          color: palette.rose,
          footer:
            !open && status !== "paused"
              ? state
              : upcoming?.length
                ? `✧ 开发中  ·  ${upcoming.join(" · ")}`
                : available
                  ? `✧ ${open ? "免费开放" : "已接入"}  ·  ${available}`
                  : "暂未开放",
        },
      );
    }
    if (op === "admin") {
      return card(
        "🛠️  本服游戏管理",
        [
          "面板操作仅适用于本服获准区域。",
          actions.includes("publish") &&
            "在目标帖子使用 `/游戏管理` →「当前区域」→「面板管理」发布或刷新常驻面板。",
          state,
        ]
          .filter(Boolean)
          .join("\n"),
        [],
      );
    }
    if (op === "help") {
      return card(
        "📖  第一次组局",
        [
          "在帖子或子区用「游戏设置」查看开放状态。帖主或子区创建者可开启或关闭桌游。",
          "**❶  房主开桌**",
          products(active)
            .map(product)
            .map(({ label, description }) => `${label} ${description}`)
            .join(" · "),
          "从菜单选游戏，点「创建房间」即可在 Discord 组队。",
          "",
          "**❷  邀请好友**",
          friends
            ? "选「和好友玩」并勾选成员，确认发送后才建队。也可先建私人房再邀请。"
            : "房主用「邀请好友」菜单逐一邀请，无需先打开网页。",
          "好友点「接受邀请」或在原区域点「加入房间」，即可保留席位。",
          ...(browse
            ? ["缺人时可点「公开招人」，邀请预留的席位仍会保留。也可以用「快速加入」找桌。"]
            : []),
          "",
          "**❸  准备开局**",
          "点「进入游戏」可提前在网页等好友。人齐后，每位玩家点「准备」即可开局。可从「我的房间」返回。",
          ...sourceLines,
        ].join("\n"),
        [[...mine, back]],
        { color: palette.iris, footer: "手机授权页打不开时，请用系统浏览器打开。" },
      );
    }
    if (op === "create" && !game && !room)
      return card("✨  创建免费私人房", "选好游戏，再点「创建房间」。", [menu, [back]], {
        color: palette.iris,
      });
    if (game && active.includes(game)) {
      const [name] = games[game];
      if (op === "game") {
        const lines = [
          `👥  **${playerCount(game)}**　·　${data.features?.includes("public") ? "免费私人房 / 公开房" : "🔒 免费私人房"}`,
          count(data.available) && `🪑  可用房间 ${data.available} 间`,
          open &&
            actions.includes("create") &&
            (friends
              ? "\n先选好友，确认后组队。直接创建默认是私人房。"
              : "\n开桌后，在这里邀请好友。已有房间可直接返回。"),
          state,
        ];
        return card(`${gameMarks[game]}  ${name}  ✧`, lines.filter(Boolean).join("\n"), [
          [
            ...(friends && (actions.includes("create") || actions.includes("invite"))
              ? [control(`friends:${game}:`, "和好友玩", "💌", 1)]
              : []),
            ...(open && actions.includes("create") ? [button("create", game)] : []),
            ...(browse
              ? [
                  control(`browse:${game}:1`, "浏览房间", "🔎"),
                  control(`quick:${game}`, "快速加入", "⚡", 3),
                ]
              : []),
          ],
          [
            ...(watch ? [goWatch(game)] : []),
            ...mine,
            ...(actions.includes("rules") ? [button("rules", game)] : []),
            back,
          ],
        ]);
      }
      if (op === "rules" && data.rules?.trim())
        return card(`📜  ${name} · 游戏规则`, plain(data.rules).slice(0, 4000), [[back]]);
    }
    if (op === "join" && invitation) {
      const { open: vacant, reserved, expiresAt, now } = invitation;
      if (
        !valid(invitation) ||
        !count(vacant) ||
        !count(reserved) ||
        vacant + reserved > invitation.capacity - invitation.players ||
        !count(now) ||
        !count(expiresAt) ||
        expiresAt <= now
      )
        return unavailable();
      const text = [
        roomText(invitation),
        `公开空位 ${vacant} · 预留 ${reserved} 席`,
        invitation.players === invitation.capacity
          ? "房间已满"
          : `<t:${Math.floor(expiresAt / 1000)}:R> 到期`,
        state,
      ];
      return card(
        `💌  ${games[invitation.game][0]} · 好友邀请`,
        text.filter(Boolean).join("\n"),
        [
          [
            ...(open && actions.includes("join") && invitation.players < invitation.capacity
              ? [button("join", invitation.game, "接受邀请")]
              : []),
            ...details(invitation.game),
            back,
          ],
        ],
        { gold: true },
      );
    }
    if (room && valid(room) && ["mine", "create", "join", "invite"].includes(op)) {
      const entry = enter(privateLink(data));
      const picker: Control[] =
        open && actions.includes("invite") && room.players < room.capacity
          ? [pickerFor(room.game)]
          : [];
      return card(
        `🏠  ${games[room.game][0]} · 我的房间`,
        [roomText(room), state].filter(Boolean).join("\n"),
        [picker, [...entry, ...details(room.game), back]],
      );
    }
    if (op === "join") return unavailable();
    return card("⏳  暂不可用", state || "请返回游戏面板后重试。", [[...mine, back]]);
  }
  return { enabledGames: enabled, render, decode, privateLink };
}

const victory = "主公和忠臣要消灭反贼与内奸。主公阵亡时，若仅内奸存活则内奸独胜，否则反贼获胜。";
const friendRules = {
  x1: "红方先行，轮流走棋。将死或困毙对方即胜。",
  d1: "一名地主对两名农民，地主先出牌。谁先出完手牌，所在阵营就获胜。",
  m1: "只有下家可吃牌，其他玩家也能碰、杠。支持一炮多响，首批胡牌后本局结束。",
  m2: "先换三张，再定缺。可碰、杠，不能吃牌。有人胡牌后，其余玩家继续血战到底。",
  fuse: "轮到你时可连续使用功能牌，或直接摸牌。摸到炸弹要用拆除牌，再秘密选择放回位置。无法拆除则出局，最后存活者获胜。",
  fog: "暗出 1～3 张牌，宣称为本轮主题。魔术师始终算主题牌。下家可继续出牌或质疑上一手。受罚者亲自剪线，剪中淘汰引线即出局，最后存活者获胜。",
  fh5: `1 名主公、1 名忠臣、2 名反贼、1 名内奸。${victory}`,
  fh8: `1 名主公、2 名忠臣、4 名反贼、1 名内奸。${victory}`,
} satisfies Record<Game, string>;
type FriendGame = keyof typeof friendRules;
// 正式入口固定六款。隔离环境须在两端同时显式提供五人和八人规格。
export const friendGames = Object.freeze([...order]);
const supportedGames = Object.freeze(Object.keys(friendRules) as FriendGame[]);

const feedback = {
  confirm_switch: "确认后才会换桌，未能加入时仍保留原席。",
  busy: "房间正在更新，请稍后重试。",
  paused: "服务维护中。可以先在面板选择游戏，查看人数和规则。",
  no_room: "暂无可返回的房间。请先创建房间或接受邀请。",
  not_host: "这项操作需要由房主完成。",
  full: "房间已满，暂时不能加入。",
  expired: "邀请已失效，请联系房主重新邀请。",
  cooldown: "同一位好友每 60 秒可邀请一次。请稍后再试。",
  unavailable: "暂时无法完成操作，请稍后再试。",
  occupied: "你已有房间，请通过「我的房间」返回。",
  wrong_area: "请在发起游戏的获准区域操作。",
  forbidden: "当前无法使用此功能，请确认游戏资格。",
};
export type FriendResult = Readonly<{
  status: "ok" | "invited" | keyof typeof feedback;
  team?: Team;
  teamId?: string;
  features?: readonly RoomFeature[];
  remaining?: number;
  available?: number;
  hasSeat?: true;
  started?: true;
  recruitUntil?: number;
  recruitVersion?: number;
  hostId?: string;
  mode?: "friends" | "public" | "mixed";
  publicSlots?: number;
  rooms?: readonly BrowseRoom[];
  spectating?: readonly WatchRoom[];
  page?: number;
  pages?: number;
  switchFrom?: string;
  invitations?: readonly { targetId: string; inviteId: string; expiresAt: number }[];
  inviteId?: string;
  targetId?: string;
  link?: string;
  game?: FriendGame;
  games?: readonly FriendGame[];
  restricted?: readonly FriendGame[];
  siteClosed?: true;
  members?: number;
  capacity?: number;
  expiresAt?: number; // Unix 秒
  online: number;
  waiting: number;
  playing: number;
}>;

export function privateInvitation(result: unknown) {
  if (!record(result) || !matchesGame(result)) return;
  const game = supportedGames.find((id) => id === result.game);
  const { members, capacity } = result;
  if (
    !game ||
    !count(members) ||
    !count(capacity) ||
    members < 1 ||
    members >= capacity ||
    capacity !== games[game][2]
  )
    return;
  const open = result.mode === "mixed" || result.mode === "public";
  if (open && (!count(result.publicSlots) || result.publicSlots > capacity - members)) return;
  // 正在展示的这份定向邀请至少占一个预留名额。
  if (open && isFenghuo(game) && result.publicSlots === capacity - members) return;
  return `${games[game][0]} · ${open ? "免费混合房" : "免费私人房"} · ${members}/${capacity} 人\n仅受邀本人可接受，公开空位 ${open ? result.publicSlots : 0}。接受后即可提前进入网页等候。`;
}

const seatLabel = {
  reserved: "已入队，待进网页",
  online: "网页在线",
  ready: "已准备",
  offline: "暂时掉线",
};
const modes = { friends: "🔒 免费私人房", public: "📣 免费公开房", mixed: "🤝 免费混合房" };

function prompt(
  game: Game,
  team: Team,
  people: Team["pending"],
  features: readonly RoomFeature[],
  exit: Control,
  disband: Control,
  back: Control,
  memberId?: string,
) {
  const { id, mode, locked, recruiting, finished } = team;
  const watch = !team.playing && !locked && features.includes("watch");
  const members =
    features.includes("friends") || features.includes("public")
      ? (team.seats?.filter(
          (seat) => seat.id !== team.hostId && (!finished || seat.status !== "offline"),
        ) ?? [])
      : [];
  const manage = control(teamAction("more", id, game), "返回管理", "↩️");
  if (memberId) {
    const member = members.find((seat) => seat.id === memberId);
    if (!member)
      return card("👥  队伍已变化", "该成员已离开或暂时无法接任，请重新选择。", [[manage, back]]);
    const eligible = member.status !== "offline";
    return card(
      `👥  ${games[game][0]}  ·  管理队员`,
      [
        `<@${member.id}>　·　${seatLabel[member.status]}`,
        "",
        eligible ? "转让后，你仍保留队员席位。" : "暂时掉线的队员无法接任房主。",
        !finished && "移出后，这个席位将立即释放。",
      ]
        .filter((line) => line !== false)
        .join("\n"),
      [
        [
          ...(eligible
            ? [control(teamAction("transfer", `${id}:${member.id}`, game), "转让房主", "👑", 1)]
            : []),
          ...(!finished
            ? [control(teamAction("kick", `${id}:${member.id}`, game), "移出队伍", "👋", 4)]
            : []),
          manage,
        ],
      ],
      { color: palette.iris },
    );
  }
  const select: Control[] = members.length
    ? [
        {
          type: 3,
          custom_id: teamAction("og:p:member", id, game),
          placeholder: finished ? "选择接任房主的队员" : "选择队员，转让房主或移出队伍",
          min_values: 1,
          max_values: 1,
          options: members.map(({ id, status }, i) => ({
            label: `队员 ${i + 1}  ·  ${seatLabel[status]}`,
            value: id,
            description: status === "offline" ? "暂时掉线，仅可移出" : "选择后查看可用操作",
            emoji: { name: "👤" },
          })),
        },
      ]
    : [];
  const listed = mode === "public" || mode === "mixed";
  const controls: Control[] = [];
  if (!finished && features.includes("public")) {
    if (!locked && !listed && (!people.length || features.includes("mixed")))
      controls.push(control(teamAction("publishRoom", id, game), "仅在大厅公开", "📋"));
    if (listed) controls.push(control(teamAction("stopPublic", id, game), "停止公开", "⏹️"));
    if (recruiting && features.includes("recruit"))
      controls.push(control(teamAction("withdraw", id, game), "仅撤回招募", "📨"));
    controls.push(
      locked
        ? control(teamAction("unlock", id, game), "解锁房间", "🔓")
        : control(teamAction("lock", id, game), "锁定房间", "🔐"),
    );
  }
  if (watch)
    controls.push(
      team.watchable
        ? control(`closeWatch:${id}:${game}`, "关闭观战", "🔒")
        : control(`openWatch:${id}:${game}`, "允许本区观战", "👀"),
    );
  const awaiting = people.flatMap(({ id, inviteId }) => (inviteId ? [{ id, inviteId }] : []));
  const cancel: Control[] =
    !finished && awaiting.length && features.includes("friends")
      ? [
          {
            type: 3,
            custom_id: teamAction("og:p:cancel", id, game),
            min_values: 1,
            max_values: 1,
            placeholder: "取消一份邀请并释放名额",
            options: awaiting.map(({ inviteId }, index) => ({
              label: `取消第 ${index + 1} 位好友的邀请`,
              value: inviteId,
              description: "仅取消此邀请，已加入的成员不受影响。",
              emoji: { name: "✉️" },
            })),
          },
        ]
      : [];
  return card(
    `⚙️  ${games[game][0]}  ·  房主操作`,
    [
      ...(!finished
        ? watch && !features.includes("public")
          ? []
          : [
              listed
                ? "停止公开会关闭大厅和快速加入，并撤下招募卡。"
                : "仅在大厅公开不会向当前区域发送消息。",
              recruiting && "仅撤回招募保留大厅公开设置。",
              locked ? "房间已锁定。仅接受指定邀请。" : "锁定后仍可邀请好友，已有队员可正常返回。",
            ]
        : ["结算后可以转让房主，原队伍成员仍然保留。"]),
      ...(watch
        ? [
            team.watchable ? "👀  已允许本区观战" : "🔒  观战已关闭",
            "开局后仅展示公开牌桌，不公开成员名单，不开放加入。开局前可更改。",
          ]
        : []),
      ...(cancel.length
        ? ["\n💌  **等待回应**", ...awaiting.map(({ id }, index) => `${index + 1}.  <@${id}>`)]
        : []),
      ...(select.length
        ? [
            "\n👥  **队员**",
            ...members.map(
              ({ id, status }, index) => `${index + 1}.  <@${id}>　·　${seatLabel[status]}`,
            ),
          ]
        : []),
    ]
      .filter(Boolean)
      .join("\n"),
    [controls, cancel, select, finished ? [back] : [exit, disband, back]],
    { color: palette.iris },
  );
}

// 只有接收层已核定的本人才能看到队伍名册。待回应的邀请不计入实到人数。
function teamCard(
  game: Game,
  team: Team,
  actorId: string,
  capacity: number,
  link: string | undefined,
  features: readonly RoomFeature[],
  view?: Intent["view"],
  remaining?: number,
  memberId?: string,
) {
  const { id, hostId, memberIds, pending, playing, finished } = team;
  const host = actorId === hostId;
  const vacant = capacity - memberIds.length;
  const ready = memberIds.length >= games[game][1];
  const teamButton = (
    op: "team" | "teamLeave" | "teamDisband" | "enter",
    label: string,
    icon: string,
  ): Control => ({
    type: 2,
    style: op === "teamDisband" ? 4 : op === "enter" ? 1 : 2,
    label,
    emoji: { name: icon },
    custom_id: teamAction(`og:team:${op}`, id, game),
  });
  const exit = teamButton("teamLeave", "退出组队", "👋");
  const disband = teamButton("teamDisband", "解散房间", "🗝️");
  const back = teamButton("team", "返回组队", "↩️");
  const open = team.mode === "public" || team.mode === "mixed";
  const friends = features.includes("friends");
  const enhanced = friends || features.includes("public");
  const manage = enhanced || (!playing && features.includes("watch"));
  const pendingNow =
    !playing && vacant ? pending.filter((p) => p.expiresAt > Date.now() / 1000) : [];
  const waiting = host ? pendingNow : [];
  // 房主可查看待回应者，其他队员只需服务端返回的实际余位。
  const free = enhanced
    ? Math.max(0, Math.min(vacant - pendingNow.length, count(remaining) ? remaining : vacant))
    : vacant;
  const reserved = vacant - free;
  if (host && !playing && view === "disband")
    return card(
      "🗝️  确认解散房间？",
      `${gameMarks[game]}  ${games[game][0]}  ·  ${memberIds.length} 人\n\n本房间将关闭，组队名额和未接受的邀请都将失效。`,
      [[back, control(teamAction("confirm", id, game), "确认解散", "🛑", 4)]],
      { color: palette.coral },
    );
  if (host && (!playing || finished) && (view === "more" || view === "member") && manage)
    return prompt(game, team, waiting, features, exit, disband, back, memberId);
  const state = finished
    ? "本局已结束"
    : playing
      ? "已开局"
      : !vacant
        ? "人员已齐"
        : ready
          ? free
            ? "可以开始 · 还可邀请"
            : "可以开始"
          : free
            ? "等待好友"
            : "等待回应";
  function member(id: string) {
    const seat = team.seats?.find((seat) => seat.id === id);
    return `${id === hostId ? "👑  房主" : "🔹  队员"}  <@${id}>${seat ? `　·　${seatLabel[seat.status]}` : ""}`;
  }
  const roster = [
    member(hostId),
    ...memberIds.filter((id) => id !== hostId).map(member),
    !playing && free > 0 && `🪑  空位  × ${free}`,
    !playing && enhanced && reserved > 0 && !host && `💌  ${reserved} 位好友待回应`,
  ];
  const lines = [
    `${modes[team.mode ?? "friends"]}　·　👥  **${memberIds.length}/${capacity} 人**`,
    ...(features.includes("watch") && !finished
      ? [team.watchable ? "👀  已允许本区观战" : "🔒  观战已关闭"]
      : []),
    ...((open || team.locked) && !playing
      ? [
          team.locked
            ? "🔐 房间已锁定"
            : `公开空位 ${team.publicSlots ?? 0}${team.recruiting ? "　·　正在招募" : ""}`,
        ]
      : []),
    ...(games[game][1] < capacity && !playing
      ? [`${games[game][1]} 人即可开局，最多 ${capacity} 人。`]
      : []),
    "",
    ...roster.filter(Boolean),
    "",
    ...(waiting.length
      ? [
          "💌  **等待回应**",
          ...waiting.slice(0, capacity).map((p) => `<@${p.id}>　<t:${p.expiresAt}:R> 到期`),
          ...(waiting.length > capacity ? [`另有 ${waiting.length - capacity} 份邀请`] : []),
          "",
        ]
      : []),
    finished
      ? "点击「进入游戏」查看本局结果或再来一局。"
      : playing
        ? "点击「进入游戏」返回原桌。"
        : ready
          ? "每位玩家点击「进入游戏」，在网页点「准备」后开局。"
          : host && free
            ? "在下方邀请好友。对方接受后保留席位，也可先进入游戏。"
            : "已为你保留席位。可先进入游戏，人齐后一起准备。",
  ];
  const entry: Control = link
    ? { type: 2, style: 5, url: link, label: "进入游戏", emoji: { name: "🎮" } }
    : teamButton("enter", "获取入口", "🎮");
  const tools: Control[] = [];
  const available = host && !playing && free > 0;
  const canInvite = available && (!open || features.includes("mixed"));
  if (canInvite && friends) tools.push(control(`friends:${game}:${id}`, "邀请好友", "💌", 1));
  if (
    available &&
    !team.locked &&
    !team.recruiting &&
    features.includes("public") &&
    features.includes("recruit") &&
    (!waiting.length || features.includes("mixed"))
  )
    tools.push(control(teamAction("recruit", id, game), "公开招人", "📣", 3));
  return card(
    `${gameMarks[game]}  ${games[game][0]}  ·  ${state}`,
    lines.join("\n"),
    [
      canInvite && !friends ? [pickerFor(game, id)] : [],
      [...tools, entry, teamButton("team", "刷新", "🔄")],
      playing &&
      !(
        finished &&
        host &&
        enhanced &&
        team.seats?.some((s) => s.id !== hostId && s.status !== "offline")
      )
        ? []
        : host && manage
          ? [control(teamAction("more", id, game), "更多", "⚙️")]
          : [exit, ...(host ? [disband] : [])],
    ],
    { color: ready ? palette.jade : palette.rose, footer: "仅你可见  ·  可从「我的房间」随时返回" },
  );
}

function friendsCard(
  game: Game,
  response: FriendResult,
  intent: Omit<Intent, "op">,
  actorId: string,
  features: readonly RoomFeature[],
) {
  const { teamId, remaining } = response;
  const { targetIds } = intent;
  const cancel: Control = isTeamId(teamId)
    ? {
        type: 2,
        custom_id: teamAction("og:team:team", teamId, game),
        style: 2,
        label: "返回组队",
        emoji: { name: "↩️" },
      }
    : button("panel", undefined, "取消");
  if (
    !count(remaining) ||
    remaining < 1 ||
    remaining >= games[game][2] ||
    (isFenghuo(game) &&
      response.members !== undefined &&
      (!count(response.members) || response.members + remaining > games[game][2])) ||
    (teamId !== undefined && !isTeamId(teamId)) ||
    (intent.teamId !== undefined && teamId !== intent.teamId)
  )
    return card("🪑  名额已变化", "请从「我的房间」查看当前队伍。", [[button("mine")]], {
      color: palette.amber,
    });
  const selected =
    invitees(targetIds, remaining) && !targetIds.includes(actorId) ? targetIds : undefined;
  const controls: Control[] = [];
  if (selected) {
    controls.push(control(`channel:${game}:${teamId ?? ""}`, "确认并在此提及", "📣", 1));
    if (features.includes("dm"))
      controls.push(control(`dm:${game}:${teamId ?? ""}`, "确认并发私信", "✉️"));
  }
  return card(
    `💌  ${games[game][0]}  ·  和好友玩`,
    [
      `已选 **${selected?.length ?? 0}** 人　·　可邀请 **${remaining}** 人`,
      selected?.map((id) => `<@${id}>`).join("  "),
      targetIds && !selected && "剩余名额或选择有变化，请重新选人。",
      teamId ? "确认后邀请加入现有队伍。" : "确认后才会创建私人房并发送邀请。",
      selected && "在此提及会在当前频道或帖子发一张邀请卡。",
    ]
      .filter(Boolean)
      .join("\n"),
    [[memberSelect(game, remaining, teamId, selected)], [...controls, cancel]],
    { color: palette.rose, footer: "好友有 5 分钟回应  ·  已接受后持续保留席位" },
  );
}

function goBrowse(game?: Game, page = 1, label = "浏览房间") {
  return control(`browse:${game ?? "all"}:${page}`, label, "🔎");
}
function goWatch(game?: Game, page = 1, label = "观战", back?: Intent["browseBack"]) {
  return control(`watchList:${game ?? "all"}:${page}${watchBack(back)}`, label, "👀");
}
function gameFilter(active: readonly Game[], game?: Game, custom_id = "og:p:filter"): Control {
  return {
    type: 3,
    custom_id,
    min_values: 1,
    max_values: 1,
    placeholder: game ? `筛选游戏  ·  ${games[game][0]}` : "筛选游戏  ·  全部",
    options: [
      { label: "全部游戏", value: "all", description: "仅当前获准区域", emoji: { name: "🔎" } },
      ...products(active).map(product),
    ],
  };
}

function watchCard(
  intent: Omit<Intent, "op"> & { op: string },
  result: FriendResult,
  enabled: readonly Game[],
  origin: string,
  actorId?: string,
) {
  const back = button("panel");
  const blocked = (heading: string, text: string, actions: Control[] = [back]) =>
    card(heading, text, [actions], { color: palette.amber });
  const { status, features } = result;
  if (!isId(actorId) || status === "forbidden")
    return blocked("🔒  无法观战", "请确认你具有游戏资格，并在获准的频道或帖子操作。");
  if (status === "wrong_area")
    return blocked("🧭  请回到原区域", "请回到原频道或帖子，从游戏面板重新选择观战。");
  if (result.siteClosed || status === "paused") return blocked("🔒  服务维护中", feedback.paused);
  if (!Array.isArray(features) || !features.includes("watch"))
    return blocked("🔒  观战暂未开放", "请返回游戏面板，查看当前开放的功能。");
  const { browseBack } = intent;
  const game = intent.browseAll ? undefined : intent.game;
  const list = control(
    `watchReturn:${game ?? "all"}:${intent.page ?? 1}${watchBack(browseBack)}`,
    "返回观战列表",
    "↩️",
  );
  if (status === "occupied")
    return blocked("🏠  你已有房间", "请从「我的房间」返回原桌，离席后再来观战。", [
      button("mine"),
      list,
    ]);
  if (status === "expired" || status === "no_room")
    return blocked("⌛  观战入口已失效", "对局可能已结束或入口已过期，请返回列表重新选择。", [
      list,
    ]);
  if (status !== "ok")
    return blocked("🌥️  暂时无法观战", "请稍后重新查看本区域的观战列表。", [list, back]);
  if (intent.op === "watch") {
    const entry = watchEntry(intent, result, enabled, origin);
    if (!entry)
      return blocked("⌛  观战入口已失效", "请返回列表，重新选择仍在进行的对局。", [list]);
    return card(
      `${gameMarks[entry.game]}  ${games[entry.game][0]}  ·  观战`,
      `仅查看公开牌桌，不占席，不能操作。\n⏳  个人入口 <t:${entry.expiresAt}:R> 到期，请勿转发。\n\n退出网页后，可从本卡返回观战列表。`,
      [[{ type: 2, style: 5, label: "进入观战", url: entry.link, emoji: { name: "👀" } }, list]],
      { color: palette.iris, footer: "仅你可见  ·  本区观战" },
    );
  }
  const directory = watchDirectory(intent, result, enabled);
  if (!directory)
    return blocked("📋  列表已变化", "请重新查看本区域开放观战的牌桌。", [
      goWatch(game, 1, "刷新", browseBack),
      back,
    ]);
  const { active, rooms, page, pages } = directory;
  const source = watchBack(browseBack);
  return card(
    "👀  正在对局  ·  只可观战",
    rooms.length
      ? [
          "只看公开牌桌，不占席，不能操作。",
          ...rooms.map(
            (r, i) =>
              `**${i + 1}**　${gameMarks[r.game]} ${games[r.game][0]}　·　${r.count} 人开局`,
          ),
        ].join("\n\n")
      : "本区暂无符合筛选的可观战对局。可切换游戏，或稍后刷新。",
    [
      [gameFilter(active, game, `og:p:watchFilter${source}`)],
      rooms.map((r, i) =>
        control(
          `watch:${r.teamId}:${r.game}:${browseSource(page, !game)}:${r.ref}${source}`,
          `观战 ${i + 1}`,
          "👀",
          1,
        ),
      ),
      [
        ...(page > 1 ? [goWatch(game, page - 1, "上一页", browseBack)] : []),
        ...(page < pages ? [goWatch(game, page + 1, "下一页", browseBack)] : []),
        goWatch(game, page, "刷新", browseBack),
        ...(browseBack && features.includes("browse")
          ? [goBrowse(browseBack.game, browseBack.page, "返回可入座列表")]
          : []),
        back,
      ],
    ],
    { color: palette.iris, footer: `第 ${page} / ${pages} 页  ·  仅当前区域  ·  仅你可见` },
  );
}
function startOptions(game: Game | undefined, features: readonly RoomFeature[]) {
  return features.includes("recruit") && features.includes("public")
    ? control(game ? `createRecruit:${game}` : "new", "建桌招人", "📣", 3)
    : button("create", game, game ? "创建私人房" : "选择游戏");
}

function browseCard(
  result: FriendResult,
  active: readonly Game[],
  features: readonly RoomFeature[],
  game?: Game,
) {
  const { page, pages } = result;
  if (
    !count(page) ||
    !count(pages) ||
    page < 1 ||
    pages > 999999 ||
    page > Math.max(pages, 1) ||
    !Array.isArray(result.rooms)
  )
    return card("📋  房间列表已变化", "请重新查看本区域的房间。", [
      [goBrowse(game), button("panel")],
    ]);
  const rooms = result.rooms
    .filter(
      (room: BrowseRoom) =>
        room &&
        isTeamId(room.teamId) &&
        isId(room.hostId) &&
        active.includes(room.game) &&
        (!game || game === room.game) &&
        (room.mode === "public" || room.mode === "mixed") &&
        room.capacity === games[room.game][2] &&
        count(room.members) &&
        room.members > 0 &&
        count(room.publicSlots) &&
        room.publicSlots > 0 &&
        room.members + room.publicSlots <= room.capacity,
    )
    .slice(0, 5) as BrowseRoom[];
  const watch = features.includes("watch") && active.length > 0;
  const actions: Control[] = [
    ...(page > 1 ? [goBrowse(game, page - 1, "上一页")] : []),
    ...(page < pages ? [goBrowse(game, page + 1, "下一页")] : []),
    ...(rooms.length
      ? [control(`quick:${game ?? "all"}`, "快速加入", "⚡", 3)]
      : [result.hasSeat ? button("mine") : startOptions(game, features)]),
    goBrowse(game, page, "刷新"),
    ...(watch ? [] : [button("panel")]),
  ];
  return card(
    "🔎  可加入的房间",
    rooms.length
      ? rooms
          .map(
            (r, i) =>
              `**${i + 1}**　${gameMarks[r.game]} ${games[r.game][0]}　·　${r.mode === "mixed" ? "混合" : "公开"}　·　${r.members}/${r.capacity} 人　·　余 **${r.publicSlots}** 席\n房主 <@${r.hostId}>`,
          )
          .join("\n\n")
      : "当前区域暂无可加入的房间。",
    [
      [gameFilter(active, game)],
      rooms.map(({ teamId, game: actual }, i) =>
        control(
          `publicJoin:${teamId}:${actual}:${browseSource(page, !game)}`,
          `加入 ${i + 1}`,
          "🪑",
          1,
        ),
      ),
      actions,
      watch ? [goWatch(game, 1, "观战", { page, ...(game ? { game } : {}) }), button("panel")] : [],
    ],
    {
      color: palette.iris,
      footer: `第 ${page} / ${Math.max(1, pages)} 页  ·  仅当前区域  ·  免费局`,
    },
  );
}

// 区域管理由收发层单独路由，不把管理控件当作玩家动作。
export function createFriendCards(released: readonly Game[], origin: string) {
  const cards = createCards(
    supportedGames.filter((game) => released.includes(game)),
    origin,
  );
  const { enabledGames } = cards;
  function privateLink(result: FriendResult) {
    if (
      result.status !== "ok" ||
      !matchesGame(result) ||
      result.siteClosed ||
      !enabledGames.length ||
      (result.game &&
        (!enabledGames.includes(result.game) ||
          (result.games && !result.games.includes(result.game))))
    )
      return;
    return privateUrl(origin, result.link);
  }
  function decode(data: ComponentData) {
    if (!enabledGames.length) return;
    if (data.custom_id.startsWith("og:p:")) return decodeLobby(data, enabledGames);
    if (data.custom_id.startsWith("og:team:")) {
      const [op, teamId, code, ...extra] = data.custom_id.slice(8).split(":");
      if (!isTeamId(teamId) || extra.length) return;
      if (op === "invite") {
        const game = enabledGames.find((id) => code === id);
        const targetId = data.values?.[0];
        if (game && data.component_type === 5 && data.values?.length === 1 && isId(targetId))
          return { op, game, teamId, targetId } as const;
        return;
      }
      if (code !== undefined && (!isFenghuo(code) || !enabledGames.includes(code))) return;
      if (data.component_type !== 2 || data.values !== undefined) return;
      const room = { teamId, ...(code ? { game: code } : {}) };
      if (op === "teamDisband") return { op: "team", view: "disband", ...room } as const;
      if (op === "team" || op === "teamLeave" || op === "enter") return { op, ...room } as const;
      return;
    }
    if (
      data.component_type === 5 &&
      data.custom_id === "og:1:invite" &&
      Array.isArray(data.values) &&
      data.values.length === 1 &&
      isId(data.values[0])
    ) {
      return { op: "invite", targetId: data.values[0] } as const;
    }
    // 开发中项只展示个人说明，不生成可选人的建房动作。
    if (data.component_type === 3 && data.custom_id === "og:1:game" && data.values?.length === 1) {
      const preview = order.find((id) => data.values?.[0] === `preview:${id}`);
      if (preview) return { op: "game", preview } as const;
    }
    const intent = cards.decode(data);
    if (intent?.op === "join" && "game" in intent) return;
    return intent;
  }
  function render(
    intent: Omit<Intent, "op"> & { op: string },
    result: FriendResult,
    actorId?: string,
  ) {
    const { op } = intent;
    const { status, online, waiting, playing, members, capacity, expiresAt } = result;
    if (op === "watch" || op === "watchList")
      return watchCard(intent, result, enabledGames, origin, actorId);
    if (
      watchSetting(op) &&
      status === "ok" &&
      (!isId(actorId) || !changedWatch(intent, result, actorId, enabledGames))
    )
      return card("🔒  组队已更新", "请从「我的房间」重新查看观战设置。", [[button("mine")]]);
    const game = result.game ?? intent.game;
    const catalog = result.games && activeGames(enabledGames, result.games);
    const features =
      Array.isArray(result.features) && !result.siteClosed
        ? (result.features as RoomFeature[])
        : [];
    const menu = {
      features,
      ...(catalog ? { games: catalog } : {}),
      ...(result.restricted ? { restricted: result.restricted } : {}),
    };
    const back = button("panel");
    const mine = button("mine");
    if (op === "publish" && status !== "ok") throw Error("无法确认面板发布条件。");
    if (!matchesGame(result, intent.game) || (isFenghuo(game) && !catalog?.includes(game)))
      return card("📋  目录已更新", "请返回面板，重新选择游戏和人数。", [[back]]);
    if (
      status === "ok" &&
      ((op === "game" && !game && !intent.preview) ||
        (op === "panel" && intent.view?.startsWith("fh")))
    ) {
      const recruit = intent.view === "fhRecruit";
      const browse = intent.view === "fhBrowse";
      const watch = intent.view === "fhWatch";
      if (
        !hasFenghuo(catalog) ||
        (recruit && (!features.includes("recruit") || !features.includes("public"))) ||
        (browse && !features.includes("browse")) ||
        (watch && !features.includes("watch"))
      )
        return card("📋  目录已更新", "请返回面板，查看当前开放的游戏。", [[back]]);
      return card(
        "🏯  烽火三国 · 经典身份局",
        recruit
          ? "选择人数后，将创建公开房并在当前区域招募。"
          : watch
            ? "请选择要观战的桌型。"
            : browse
              ? "请选择要浏览的桌型。"
              : "请选择人数。每桌须全员到场并准备后才开局。",
        [
          fenghuo.map((id) => {
            const label = playerCount(id);
            if (watch) return goWatch(id, 1, label, intent.browseBack);
            if (browse) return goBrowse(id, 1, label);
            return control(`${recruit ? "createRecruit" : "game"}:${id}`, label, gameMarks[id], 1);
          }),
          [back],
        ],
      );
    }
    if (
      op === "panel" &&
      status === "ok" &&
      intent.view === "recruit" &&
      catalog?.length &&
      features.includes("recruit") &&
      features.includes("public")
    ) {
      return card(
        "📣  建桌招人",
        "选择游戏后，会在当前区域创建免费公开房并发布一张招募卡。",
        [
          [
            {
              type: 3,
              custom_id: "og:p:new",
              placeholder: "选择游戏并在此发布招募",
              min_values: 1,
              max_values: 1,
              options: products(catalog).map(product),
            },
          ],
          [goBrowse(undefined, 1, "取消并返回列表"), back],
        ],
        { color: palette.iris },
      );
    }
    if ((op === "panel" || op === "publish") && status === "ok")
      return cards.render(intent, {
        ...menu,
        ...(result.siteClosed ? { status: "paused" } : {}),
        online,
        waiting,
        playing,
        actions:
          !enabledGames.length || catalog?.length === 0
            ? []
            : result.siteClosed
              ? ["help"]
              : ["join", "mine", "help"],
      });
    if (op === "game" && status === "ok" && intent.preview && catalog) {
      const id = intent.preview;
      if (!catalog.some((key) => key === id))
        return card(
          result.restricted?.includes(id) ? "本区未开放" : "🛠️  开发中",
          `${gameMarks[id]}  **${games[id][0]}**　·　${playerCount(id)}　·　免费私人房\n\n暂时不能开桌，请返回面板选择已开放的游戏。`,
          [[back]],
          { color: palette.iris },
        );
    }
    if (catalog && (intent.preview || (game && !catalog.some((key) => key === game))))
      return card("📋  目录已更新", "请返回面板，查看当前开放的游戏。", [[back]]);
    if (!enabledGames.length) return card("⏳  暂不可用", "当前没有开放的游戏。", []);
    if (catalog?.length === 0 && (op === "create" || op === "help"))
      return card("🕰️  暂无开放的游戏", "你可以返回面板，查看各款游戏的开放情况。", [[back]]);
    if (result.siteClosed && status === "ok") {
      if (op === "game")
        return cards.render(intent, { ...menu, status: "paused", actions: ["rules"] });
      if (op === "create") return card("🔒  服务维护中", feedback.paused, [[back]]);
      if (op === "help")
        return card(
          "📖  游戏指南",
          "服务维护中，暂时不能组局。\n返回面板选择一款游戏，点「游戏规则」查看人数和玩法。标有「开发中」的游戏可查看进度。",
          [[back]],
          { color: palette.iris },
        );
    }
    if (result.siteClosed && !["help", "rules"].includes(op))
      return card("🔒  服务维护中", feedback.paused, [[back]]);
    const filter = intent.browseAll ? undefined : intent.game;
    if (
      status === "confirm_switch" &&
      features.includes("switch") &&
      game &&
      result.game === game &&
      (!intent.game || intent.game === game) &&
      enabledGames.includes(game) &&
      isTeamId(result.teamId) &&
      isTeamId(result.switchFrom) &&
      result.switchFrom !== result.teamId &&
      (!intent.teamId || intent.teamId === result.teamId) &&
      ((op === "join" && result.inviteId && /^[A-Za-z0-9_-]{22}$/.test(result.inviteId)) ||
        ((op === "quick" || op === "publicJoin") &&
          result.inviteId === undefined &&
          intent.recruitVersion === result.recruitVersion &&
          (result.recruitVersion === undefined ||
            (count(result.recruitVersion) && result.recruitVersion > 0))))
    ) {
      // 两个房间各 32 位。来源最多 22 位，保留招募代次或浏览筛选，完整按钮不超过 100 字符。
      const source = result.recruitVersion
        ? `r${result.recruitVersion}`
        : intent.page
          ? browseSource(intent.page, !!intent.browseAll)
          : "q";
      // 邀请附带完整引用，改用规格作短前缀，给换桌按钮保留 100 字符以内的空间。
      const prefix = result.inviteId && isFenghuo(game) ? game : "switch";
      const action = `${prefix}:${result.teamId.replaceAll("-", "")}:${result.switchFrom.replaceAll("-", "")}:${result.inviteId ?? `${game}:${source}`}`;
      return card(
        "🪑  是否换桌？",
        `当前已有等待席，确定改为加入 **${games[game][0]}** 吗？\n\n${feedback.confirm_switch}`,
        [
          [
            control(action, "确认换桌", "🔄", 1),
            button("mine", undefined, "留在原桌"),
            ...(intent.page && features.includes("browse")
              ? [goBrowse(filter, intent.page, "返回列表")]
              : []),
          ],
        ],
        { color: palette.amber },
      );
    }
    if (
      (op === "quick" || op === "publicJoin") &&
      (status === "no_room" || status === "full" || status === "expired") &&
      features.includes("browse")
    ) {
      return card(
        status === "full"
          ? "🈵  刚好满员"
          : intent.recruitVersion && status === "expired"
            ? "⌛  本次招募已结束"
            : "🪑  暂无空位",
        intent.switchFrom
          ? "未能换桌，你的原席仍保留。"
          : result.hasSeat
            ? "暂无其他空位。可从「我的房间」返回原桌。"
            : "请浏览其他房间，或自己建桌。",
        [
          [
            ...(status === "full" ? [control(`quick:${filter ?? "all"}`, "换一桌", "⚡", 3)] : []),
            ...(result.hasSeat ? [] : [startOptions(filter, features)]),
            goBrowse(filter, intent.page ?? 1),
            ...(result.hasSeat || intent.switchFrom ? [mine] : []),
            back,
          ],
        ],
        { color: palette.amber },
      );
    }
    const inviteBlocked = op === "invite" && status === "full";
    if (status !== "ok" && status !== "invited" && !inviteBlocked) {
      if (op === "join" && ["no_room", "expired", "forbidden"].includes(status))
        return cards.render(intent, {});
      const heading = {
        busy: "⏳  房间更新中",
        confirm_switch: "🪑  是否换桌",
        paused: "🔒  服务维护中",
        no_room: "🪑  暂无组队",
        not_host: "🔒  仅限房主",
        full: "🈵  房间已满",
        expired: "⌛  邀请已过期",
        cooldown: "⏳  请稍等",
        unavailable: "🌥️  暂时无法连接",
        occupied: "🏠  你已有房间",
        wrong_area: "🧭  请回到原区域",
        forbidden: "🔒  暂时无法使用",
      }[status];
      return card(heading, feedback[status], [[...(status === "occupied" ? [mine] : []), back]], {
        color: palette.amber,
      });
    }
    if (
      (game && !enabledGames.includes(game)) ||
      (intent.game && result.game && intent.game !== result.game)
    )
      return card("⏳  暂不可用", feedback.unavailable, [[back]]);
    if (
      (op === "friends" ||
        (op === "invite" && !intent.targetId && result.remaining !== undefined)) &&
      game &&
      isId(actorId) &&
      status === "ok" &&
      features.includes("friends")
    )
      return friendsCard(game, result, intent, actorId, features);
    if (op === "browse" && status === "ok" && features.includes("browse"))
      return browseCard(result, catalog ?? activeGames(enabledGames), features, intent.game);
    if ((op === "teamLeave" || op === "teamDisband") && status === "ok")
      return op === "teamLeave"
        ? card("👋  已退出组队", "你的名额已释放，可返回面板选择游戏。", [[back]])
        : card("🏁  房间已解散", "本次组队已结束，未接受的邀请也已失效。", [[back]]);
    // 牌桌暂时隐藏名册时只返回站点首页，由网页通过当前会话恢复原席。
    if (
      (op === "mine" || op === "team" || op === "enter") &&
      result.team === undefined &&
      result.game &&
      isId(actorId) &&
      isTeamId(result.teamId) &&
      (!intent.teamId || intent.teamId === result.teamId) &&
      privateLink(result) === `${origin}/`
    )
      return card(`🎮  ${games[result.game][0]} · 继续对局`, "直接返回原桌，查看最新局面。", [
        enter(result.link, "返回原桌"),
      ]);
    if (
      (op === "create" && intent.game) ||
      [
        "mine",
        "join",
        "team",
        "enter",
        "quick",
        "publicJoin",
        "inviteMany",
        "cancelInvite",
        "transfer",
        "kick",
        "recruit",
        "publishRoom",
        "stopPublic",
        "withdraw",
        "lock",
        "unlock",
        "openWatch",
        "closeWatch",
      ].includes(op)
    ) {
      if (
        status !== "ok" ||
        !result.team ||
        result.siteClosed ||
        !game ||
        !isId(actorId) ||
        (intent.teamId !== undefined && intent.teamId !== result.team.id) ||
        !count(capacity) ||
        capacity !== games[game][2] ||
        !validTeam(result.team, actorId, members, capacity, game)
      )
        return card("🔒  组队已更新", "点击「我的房间」查看最新状态。", [[mine]]);
      return teamCard(
        game,
        result.team,
        actorId,
        capacity,
        privateLink(result),
        features,
        intent.view,
        result.remaining,
        intent.memberId,
      );
    }
    // 邀请操作仅返回本房汇总，不凭玩法补造成员信息。
    const numbered =
      game &&
      count(members) &&
      count(capacity) &&
      members > 0 &&
      members <= capacity &&
      capacity === games[game][2];
    const description = numbered
      ? `${modes[result.mode ?? "friends"]}　·　👥 **${members}/${capacity} 人**`
      : game
        ? `🔒 免费私人房　·　👥 **开局需 ${playerCount(game)}**`
        : "🔒 免费私人房";
    // 房间暂时没有有效邀请入口也会返回 full，只有席位数据能确认满员。
    const full = numbered && members === capacity;
    if (inviteBlocked || (op === "invite" && status === "ok" && full)) {
      const hint = full ? "房间已满，暂无可邀请的空位。" : "暂时不能邀请好友，请查看「我的房间」。";
      return card(
        full ? "🈵  房间已满" : "🔒  暂不可邀请",
        `${description}\n\n${hint}`,
        [[mine, back]],
        { color: palette.amber },
      );
    }
    if (status === "invited" && op === "invite") {
      const until = count(expiresAt) && expiresAt > 0 ? `\n\n⏳  <t:${expiresAt}:R> 到期` : "";
      return card(
        game ? `💌  ${games[game][0]} · 已生成好友邀请` : "💌  已生成好友邀请",
        `${description}\n\n好友可在原区域点「加入房间」。也可用下方按钮发送带有「接受邀请」和「拒绝邀请」的卡片。\n**尚未公开通知。**${until}`,
        [[mine, back]],
        { color: palette.rose, footer: "邀请仅限本人使用  ·  请勿转发个人入口" },
      );
    }
    if (status !== "ok") return card("⏳  暂不可用", feedback.unavailable, [[back]]);
    if (op === "rules" && game && Object.hasOwn(friendRules, game))
      return cards.render(
        { op, game },
        { ...menu, rules: `${playerCount(game)} 开局。${friendRules[game as FriendGame]}` },
      );
    if (op === "game" || op === "help" || (op === "create" && !intent.game)) {
      const options = !result.hasSeat
        ? ["create" as const]
        : count(result.remaining) && result.remaining > 0
          ? ["invite" as const]
          : [];
      return cards.render(intent, {
        ...menu,
        ...(count(result.available) ? { available: result.available } : {}),
        actions: result.siteClosed ? [] : [...options, "mine", "rules"],
      });
    }
    if (op === "invite" && !intent.targetId) {
      return card(
        game ? `${gameMarks[game]}  ${games[game][0]}  ·  邀请好友` : "💌  邀请好友",
        `${description}\n\n从下方选一位好友。只有本人可以接受邀请。`,
        [[pickerFor(game, isTeamId(result.teamId) ? result.teamId : undefined)], [mine, back]],
        { color: palette.rose, footer: "邀请有效期 5 分钟  ·  选人不会自动公开提及" },
      );
    }
    return card("⏳  暂不可用", feedback.unavailable, [[back]]);
  }
  return { enabledGames, privateLink, decode, render };
}

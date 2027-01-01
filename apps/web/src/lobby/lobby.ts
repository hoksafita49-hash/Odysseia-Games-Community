import { allFreeGames, type FreeGameId, isIdentityGame } from "../free-rooms.js";

export type LobbyGameId = Lowercase<FreeGameId>;
type GameAction = "quick" | "friends" | "create" | "rules";

// 在线按人，其余按桌。只接收本人在当前区服、区域获准看见的统计。
export interface LobbyCounts {
  online?: number | null;
  waiting?: number | null;
  playing?: number | null;
  joinable?: number | null;
  watchable?: number | null;
}

export interface LobbyGame {
  game: LobbyGameId;
  counts: LobbyCounts;
  actions: readonly (GameAction | "browse" | "watch")[];
}

// 只接公开摘要。roomId 对界面不透明，host 为获准展示的昵称，不传成员或个人入口。
export interface LobbyRoom {
  roomId: string;
  game: LobbyGameId;
  phase: "waiting" | "playing";
  mode: "public" | "mixed" | "watch";
  host?: string;
  avatar?: string;
  members: number;
  capacity: number;
  publicSlots: number;
  joinable: boolean;
  watchable: boolean;
}

export interface LobbyView {
  server: string;
  region: string;
  regions: readonly { id: string; name: string; server?: string }[];
  counts: LobbyCounts;
  games: readonly LobbyGame[];
  rooms: readonly LobbyRoom[];
  // 同时给出时，rooms 已是服务端当前页（两类各最多十桌），不再本地截断。
  page?: number;
  pages?: number;
  resume?: { game: LobbyGameId; roomId: string; phase: "waiting" | "playing" | "finished" };
  profile?: boolean;
  settings?: boolean;
}

export type LobbyAction =
  | { type: GameAction; region: string; game: LobbyGameId }
  | { type: "join" | "watch" | "resume"; region: string; game: LobbyGameId; roomId: string }
  | { type: "region"; region: string }
  | { type: "profile" | "settings" };

export type LobbyFilter = "all" | "open" | "near" | "waiting" | "playing" | "watchable";

// 宿主在原会话中保管，观战或进桌返回时传回。不保存房间或凭据。
export interface LobbyState {
  region: string;
  view: "games" | "rooms";
  selected: LobbyGameId | null;
  game: LobbyGameId | "all";
  filter: LobbyFilter;
  page: number;
  gamesTop: number;
  roomsTop: number;
}

export function catalog(view: LobbyView) {
  if (!view.regions.some((item) => item.id === view.region)) return [];
  return allFreeGames.flatMap((cover) => {
    const item = view.games.find((g) => g.game === cover.id.toLowerCase());
    return item
      ? [
          {
            ...item,
            ...cover,
            name: isIdentityGame(cover.id) ? `${cover.name} · ${cover.seats}人` : cover.name,
          },
        ]
      : [];
  });
}

export type Entry = ReturnType<typeof catalog>[number];

export function initialState(view: LobbyView): LobbyState {
  return {
    region: view.region,
    view: "games",
    selected: view.resume?.game ?? null,
    game: "all",
    filter: "all",
    page: view.page ?? 1,
    gamesTop: 0,
    roomsTop: 0,
  };
}

// 名额已扣定向留位。即将满员只看最后一个公开名额，不推断真实预留人数。
export function tableRows(rooms: readonly LobbyRoom[], games: readonly Entry[]) {
  const entries = new Map(games.map((g) => [g.game, g]));
  return rooms.flatMap((room) => {
    const entry = entries.get(room.game);
    if (!entry || !["public", "mixed", "watch"].includes(room.mode)) return [];
    const join =
      room.mode !== "watch" &&
      room.phase === "waiting" &&
      entry.actions.includes("browse") &&
      room.joinable === true &&
      room.publicSlots > 0 &&
      room.members + room.publicSlots <= room.capacity;
    const watch =
      room.phase === "playing" && entry.actions.includes("watch") && room.watchable === true;
    return join || watch ? [{ room, entry, join, watch }] : [];
  });
}

export type Row = ReturnType<typeof tableRows>[number];

export function pageRows(view: Pick<LobbyView, "page" | "pages">, requested: number, rows: Row[]) {
  if (view.page !== undefined && view.pages !== undefined) {
    return { remote: true, page: view.page, pages: view.pages, shown: rows };
  }
  const size = 10;
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const page = Math.max(1, Math.min(requested, pages));
  return { remote: false, page, pages, shown: rows.slice((page - 1) * size, page * size) };
}

export function matches(row: Row, game: LobbyState["game"], filter: LobbyFilter) {
  if (game !== "all" && row.room.game !== game) return false;
  switch (filter) {
    case "all":
      return true;
    case "open":
      return row.join;
    case "near":
      return row.join && row.room.publicSlots === 1;
    case "watchable":
      return row.watch;
    default:
      return row.room.phase === filter;
  }
}

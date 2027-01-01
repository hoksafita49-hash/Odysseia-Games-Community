import { isId } from "./config.js";
import type { ComponentData, GameCode, Intent, LobbyAction } from "./live-types.js";
import { isTeamId } from "./team-panels.js";

export const games = {
  d1: ["斗地主", 3, 3],
  x1: ["中国象棋", 2, 2],
  m1: ["大众麻将", 4, 4],
  m2: ["四川麻将", 4, 4],
  fuse: ["炸弹猫", 2, 5],
  fog: ["骗子酒馆", 4, 4],
  fh5: ["烽火三国 · 5 人", 5, 5],
  fh8: ["烽火三国 · 8 人", 8, 8],
} as const;
export const gameMarks = {
  d1: "🃏",
  x1: "🏮",
  m1: "🀄",
  m2: "🎋",
  fuse: "💣",
  fog: "🎭",
  fh5: "🏯",
  fh8: "🏯",
} as const;
export const fenghuo = ["fh5", "fh8"] as const;
export function isFenghuo(game: unknown): game is (typeof fenghuo)[number] {
  return game === "fh5" || game === "fh8";
}
export function hasFenghuo(catalog: unknown) {
  return Array.isArray(catalog) && fenghuo.every((code) => catalog.includes(code));
}
// 配置只表示 Bot 能识别的路由，实际开放以本次服务端回执为准。
export function activeGames(enabled: readonly GameCode[], catalog?: readonly GameCode[]) {
  if (catalog !== undefined && !Array.isArray(catalog)) return [];
  const pair = hasFenghuo(enabled) && hasFenghuo(catalog);
  const source: readonly GameCode[] = catalog ?? enabled;
  return source.filter((id) => enabled.includes(id) && (!isFenghuo(id) || pair));
}

export function matchesGame(
  result: { game?: unknown; games?: unknown; capacity?: unknown; team?: unknown; link?: unknown },
  expected?: GameCode,
) {
  const { game, capacity } = result;
  if (!isFenghuo(game) && !isFenghuo(expected)) return capacity !== 8;
  const route = game ?? expected;
  return (
    isFenghuo(route) &&
    (game !== undefined || (result.team === undefined && result.link === undefined)) &&
    (!expected || route === expected) &&
    hasFenghuo(result.games) &&
    (capacity === undefined || capacity === games[route][2])
  );
}

export type LobbyControl =
  | { type: 2; style: 1 | 2 | 3 | 4; label: string; emoji: { name: string }; custom_id: string }
  | {
      type: 3;
      custom_id: string;
      placeholder: string;
      min_values: 1;
      max_values: 1;
      options: { label: string; value: string; description: string; emoji: { name: string } }[];
    }
  | {
      type: 5;
      custom_id: string;
      placeholder: string;
      min_values: 1;
      max_values: number;
      default_values?: { id: string; type: "user" }[];
    };

export function control(
  action: string,
  label: string,
  icon: string,
  style: 1 | 2 | 3 | 4 = 2,
): LobbyControl {
  const custom_id = `og:p:${action}`;
  if (custom_id.length > 100) throw Error("组队控件过长");
  return { type: 2, custom_id, label, style, emoji: { name: icon } };
}

export function memberSelect(
  game: GameCode,
  max: number,
  room?: string,
  selected?: readonly string[],
): LobbyControl {
  return {
    type: 5,
    custom_id: `og:p:pick:${game}:${room ?? ""}`,
    placeholder: `💌  邀请好友  ·  最多 ${max} 人`,
    min_values: 1,
    max_values: max,
    ...(selected ? { default_values: selected.map((id) => ({ type: "user" as const, id })) } : {}),
  };
}

export function invitees(ids: unknown, max = games.fh8[2] - 1): ids is string[] {
  return (
    Array.isArray(ids) &&
    ids.length > 0 &&
    ids.length <= max &&
    ids.every(isId) &&
    new Set(ids).size === ids.length
  );
}

const controls = [
  "recruit",
  "publishRoom",
  "stopPublic",
  "withdraw",
  "lock",
  "unlock",
] as const satisfies readonly LobbyAction[];

// 公开席按玩家看到的具体游戏校验。筛选“全部”只用于返回页，不代表可以更换玩法。
export function browseSource(page: number, all: boolean) {
  return `${all ? "a" : "p"}${page}`;
}

// 入座列表和观战列表各有自己的筛选与页码。返回位置不参与服务端的入席或观战授权。
export function watchBack(back?: Intent["browseBack"]) {
  return back ? `:${back.game ?? "all"}-${back.page}` : "";
}

function watchPage(
  data: ComponentData,
  parts: string[],
  enabled: readonly GameCode[],
): Intent | undefined {
  const [op, key, param, from, ref] = parts;
  const list = op === "watchList" || op === "watchReturn";
  const length = op === "watch" ? 5 : list ? 3 : 1;
  let back: Pick<Intent, "browseBack"> = {};
  if (parts.length === length + 1) {
    const match = /^([a-z0-9]+)-([1-9]\d{0,5})$/.exec(parts[length] ?? "");
    if (!match) return;
    const game = enabled.find((id) => id === match[1]);
    if (!game && match[1] !== "all") return;
    back = { browseBack: { page: Number(match[2]), ...(game ? { game } : {}) } };
  } else if (parts.length !== length) return;
  if (op === "watchFilter") {
    if (data.component_type !== 3 || data.values?.length !== 1) return;
    const filter = data.values[0];
    if (filter === "fh" && hasFenghuo(enabled)) return { op: "panel", view: "fhWatch", ...back };
    const game = enabled.find((id) => id === filter);
    if (filter !== "all" && !game) return;
    return { op: "watchList", page: 1, ...(game ? { game } : {}), ...back };
  }
  if (data.component_type !== 2 || data.values !== undefined) return;
  if (list) {
    const game = enabled.find((id) => id === key);
    if ((!game && key !== "all") || !param || !/^[1-9]\d{0,5}$/.test(param)) return;
    return { op: "watchList", page: Number(param), ...(game ? { game } : {}), ...back };
  }
  const game = enabled.find((id) => id === param);
  if (
    !isTeamId(key) ||
    !game ||
    !from ||
    !/^[ap][1-9]\d{0,5}$/.test(from) ||
    !ref ||
    !/^[A-Za-z0-9_-]{22}$/.test(ref)
  )
    return;
  return {
    op: "watch",
    teamId: key,
    game,
    watchRef: ref,
    page: Number(from.slice(1)),
    ...(from[0] === "a" ? { browseAll: true } : {}),
    ...back,
  };
}
function publicSeat(
  teamId: string,
  game: GameCode,
  source: string,
  switchFrom?: string,
): Intent | undefined {
  const request = {
    op: "publicJoin",
    teamId,
    game,
    ...(switchFrom ? { switchFrom } : {}),
  } as const;
  if (/^[ap][1-9]\d{0,5}$/.test(source))
    return {
      ...request,
      page: Number(source.slice(1)),
      ...(source[0] === "a" ? { browseAll: true } : {}),
    };
  if (!switchFrom) return;
  if (source === "q") return request;
  if (/^r[1-9]\d{0,15}$/.test(source)) {
    const recruitVersion = Number(source.slice(1));
    if (Number.isSafeInteger(recruitVersion)) return { ...request, recruitVersion };
  }
  return;
}

// 旧六款的房间控件只有房号。新规格还要带上点击时看到的玩法，不能只用最新房号补猜。
export function teamAction(action: string, team: string, game: GameCode) {
  return `${action}:${team}${isFenghuo(game) ? `:${game}` : ""}`;
}

// 每个按钮由 Bot 自己的消息签发。此处只解读位置与意图，资格和人数由房间服务最终裁定。
export function decodeLobby(data: ComponentData, enabled: readonly GameCode[]): Intent | undefined {
  if (!data.custom_id.startsWith("og:p:") || data.custom_id.length > 100) return;
  const parts = data.custom_id.slice(5).split(":");
  const [op, key, param, from, ref] = parts;
  const game = enabled.find((code) => code === key);
  const { component_type: type, values, selection } = data;
  const roomKey = (size: number) => {
    if (!isTeamId(key)) return;
    if (parts.length === size) return { teamId: key };
    const route = parts[size];
    if (parts.length === size + 1 && isFenghuo(route) && hasFenghuo(enabled))
      return { teamId: key, game: route };
    return;
  };
  if (op === "watch" || op === "watchList" || op === "watchFilter" || op === "watchReturn")
    return watchPage(data, parts, enabled);
  if (
    type === 5 &&
    op === "pick" &&
    game &&
    parts.length === 3 &&
    (param === "" || isTeamId(param)) &&
    invitees(values, games[game][2] - 1)
  ) {
    return {
      op: "friends",
      view: "select",
      targetIds: values,
      game,
      ...(param ? { teamId: param } : {}),
    };
  }
  if (type === 3 && values?.length === 1) {
    const choice = values[0];
    if (choice === "fh" && parts.length === 1 && hasFenghuo(enabled)) {
      if (op === "new") return { op: "panel", view: "fhRecruit" };
      if (op === "filter") return { op: "panel", view: "fhBrowse" };
    }
    if (op === "new" && parts.length === 1) {
      const selected = enabled.find((id) => id === choice);
      if (selected) return { op: "create", game: selected, recruit: true };
      return;
    }
    if (op === "filter" && parts.length === 1) {
      if (choice === "all") return { op: "browse", page: 1 };
      const selected = enabled.find((id) => id === choice);
      if (selected) return { op: "browse", game: selected, page: 1 };
    }
    const room = roomKey(2);
    if (room && choice) {
      if (op === "cancel" && /^[A-Za-z0-9_-]{22}$/.test(choice))
        return { op: "cancelInvite", ...room, inviteId: choice };
      if (op === "member" && isId(choice))
        return { op: "team", ...room, view: "member", memberId: choice };
    }
    return;
  }
  if (type !== 2 || values !== undefined) return;
  if (op === "game" && isFenghuo(game) && hasFenghuo(enabled) && parts.length === 2)
    return { op, game };
  if (
    op === "browse" &&
    (game || key === "all") &&
    parts.length === 3 &&
    param &&
    /^[1-9]\d{0,5}$/.test(param)
  )
    return { op, page: Number(param), ...(game ? { game } : {}) };
  if (op === "new" && parts.length === 1) return { op: "panel", view: "recruit" };
  if (op === "createRecruit" && game && parts.length === 2)
    return { op: "create", game, recruit: true };
  if (op === "quick" && (game || key === "all") && parts.length === 2)
    return { op, ...(game ? { game } : {}) };
  if (op === "friends" && game && parts.length === 3 && (param === "" || isTeamId(param)))
    return { op, game, ...(param ? { teamId: param } : {}) };
  if (
    (op === "channel" || op === "dm") &&
    game &&
    parts.length === 3 &&
    (param === "" || isTeamId(param)) &&
    invitees(selection, games[game][2] - 1)
  ) {
    return {
      op: "inviteMany",
      delivery: op,
      game,
      targetIds: selection,
      ...(param ? { teamId: param } : {}),
    };
  }
  if ((op === "transfer" || op === "kick") && isId(param)) {
    const room = roomKey(3);
    return room ? { op, ...room, targetId: param } : undefined;
  }
  // 同一房间可以更换游戏。旧按钮缺少当时的玩法时，不能按现有房间补猜。
  if ((op === "openWatch" || op === "closeWatch") && parts.length === 3 && isTeamId(key)) {
    const actual = enabled.find((id) => id === param);
    if (actual) return { op, teamId: key, game: actual };
    return;
  }
  if (op === "publicJoin" && parts.length === 4 && isTeamId(key) && from) {
    const actual = enabled.find((id) => id === param);
    if (actual) return publicSeat(key, actual, from);
    return;
  }
  const invitedGame = isFenghuo(op) && hasFenghuo(enabled) ? op : undefined;
  if (
    (op === "switch" && (parts.length === 4 || parts.length === 5)) ||
    (invitedGame && parts.length === 4)
  ) {
    const unpack = (str?: string) =>
      str?.replace(
        /^([a-f\d]{8})([a-f\d]{4})([a-f\d]{4})([a-f\d]{4})([a-f\d]{12})$/,
        "$1-$2-$3-$4-$5",
      );
    const teamId = unpack(key),
      switchFrom = unpack(param);
    if (!isTeamId(teamId) || !isTeamId(switchFrom) || teamId === switchFrom || !from) return;
    if (parts.length === 4 && /^[A-Za-z0-9_-]{22}$/.test(from))
      return {
        op: "join",
        teamId,
        switchFrom,
        inviteId: from,
        ...(invitedGame ? { game: invitedGame } : {}),
      };
    const actual = enabled.find((id) => id === from);
    if (actual && ref) return publicSeat(teamId, actual, ref, switchFrom);
    return;
  }
  const room = roomKey(2);
  if (!room) return;
  if (op === "more" || op === "disband") return { op: "team", ...room, view: op };
  if (op === "confirm") return { op: "teamDisband", ...room };
  const action = controls.find((name) => name === op);
  if (action) return { op: action, ...room };
  return;
}

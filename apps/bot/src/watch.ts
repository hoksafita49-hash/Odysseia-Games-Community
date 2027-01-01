import { record } from "./discord-rest.js";
import type { GameCode, Intent, WatchRoom } from "./live-types.js";
import { activeGames, games, matchesGame } from "./lobby.js";
import { isTeamId, validTeam } from "./team-panels.js";

const common = ["status", "online", "waiting", "playing", "features", "games"];
const listKeys = new Set([...common, "spectating", "page", "pages"]);
const linkKeys = new Set([...common, "game", "link", "expiresAt"]);
const roomKeys = new Set(["teamId", "game", "count", "ref"]);
function integer(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

// 观战和入座共用入口路径，不能凭同源网址判断权限。只接受当前操作的完整回执。
function catalog(result: Record<string, unknown>, keys: Set<string>, enabled: readonly GameCode[]) {
  const { features, games: released } = result;
  if (
    result.status !== "ok" ||
    !Object.keys(result).every((k) => keys.has(k)) ||
    !integer(result.online) ||
    !integer(result.waiting) ||
    !integer(result.playing) ||
    !Array.isArray(features) ||
    !features.includes("watch") ||
    !Array.isArray(released) ||
    !released.length ||
    !released.every((game) => typeof game === "string" && Object.hasOwn(games, game)) ||
    new Set(released).size !== released.length
  )
    return;
  const active = activeGames(enabled, released);
  return active.length ? active : undefined;
}

export function watchDirectory(
  intent: Pick<Intent, "page" | "game">,
  result: unknown,
  enabled: readonly GameCode[],
) {
  if (!record(result)) return;
  const active = catalog(result, listKeys, enabled);
  const { page, pages, spectating } = result;
  if (
    !active ||
    (intent.game && !active.includes(intent.game)) ||
    !integer(page) ||
    !integer(pages) ||
    page < 1 ||
    pages > 999999 ||
    page !== Math.min(intent.page ?? 1, Math.max(1, pages)) ||
    !Array.isArray(spectating) ||
    spectating.length > 4 ||
    (pages === 0 && spectating.length)
  )
    return;
  const rooms: WatchRoom[] = [];
  for (const row of spectating as unknown[]) {
    if (!record(row) || !Object.keys(row).every((key) => roomKeys.has(key))) return;
    const { teamId, ref, count } = row;
    const game = active.find((id) => id === row.game);
    if (
      !game ||
      (intent.game && game !== intent.game) ||
      !isTeamId(teamId) ||
      !integer(count) ||
      count < games[game][1] ||
      count > games[game][2] ||
      typeof ref !== "string" ||
      !/^[A-Za-z0-9_-]{22}$/.test(ref) ||
      rooms.some((r) => r.teamId === teamId || r.ref === ref)
    )
      return;
    rooms.push({ teamId, game, count, ref });
  }
  return { active, page, pages: Math.max(1, pages), rooms };
}

export function watchEntry(
  intent: Pick<Intent, "game" | "watchRef" | "teamId">,
  result: unknown,
  enabled: readonly GameCode[],
  origin: string,
) {
  if (
    !record(result) ||
    !intent.game ||
    !isTeamId(intent.teamId) ||
    !intent.watchRef ||
    !/^[A-Za-z0-9_-]{22}$/.test(intent.watchRef) ||
    !catalog(result, linkKeys, enabled)?.includes(intent.game) ||
    result.game !== intent.game
  )
    return;
  const { link, expiresAt } = result;
  const prefix = `${origin}/invite#locator=`;
  if (
    typeof link !== "string" ||
    !link.startsWith(prefix) ||
    !/^[A-Za-z0-9_-]{43}$/.test(link.slice(prefix.length)) ||
    !integer(expiresAt) ||
    expiresAt * 1000 <= Date.now()
  )
    return;
  return { link, expiresAt, game: intent.game };
}

export function watchSetting(op: string) {
  return op === "openWatch" || op === "closeWatch";
}

export function changedWatch(
  intent: Pick<Intent, "game" | "teamId"> & { op: string },
  result: unknown,
  actor: string,
  enabled: readonly GameCode[],
) {
  if (
    !record(result) ||
    result.status !== "ok" ||
    !matchesGame(result, intent.game) ||
    result.siteClosed ||
    !Array.isArray(result.features) ||
    !result.features.includes("watch")
  )
    return false;
  const game = enabled.find((id) => id === result.game);
  const { team, members, capacity } = result;
  return (
    !!game &&
    game === intent.game &&
    capacity === games[game][2] &&
    validTeam(team, actor, members, capacity, game) &&
    !team.playing &&
    team.id === intent.teamId &&
    (result.teamId === undefined || result.teamId === team.id) &&
    team.hostId === actor &&
    !!team.watchable === (intent.op === "openWatch")
  );
}

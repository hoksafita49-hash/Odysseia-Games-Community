import { isId } from "../config.js";

export const mysteryGames = ["mute", "name", "duel", "devil", "pressure"] as const;
export const tableGames = ["x1", "d1", "m1", "m2", "fog", "fuse", "fh5", "fh8"] as const;
export type MysteryGame = (typeof mysteryGames)[number];
export type TableGame = (typeof tableGames)[number];
export type GameKey = MysteryGame | TableGame;
export type AccessTarget = GameKey | "table" | "mystery";
export type AccessArea = {
  guildId?: string;
  channelId: string;
  parentId?: string;
  excluded: boolean;
  tableAllowed: boolean;
};
type Actor = "manager" | "owner" | "member";
type Switches = Partial<Record<AccessTarget, boolean>>;
type Timings = Partial<Record<MysteryGame | "mystery", number>>;
type Setting = { manager?: Switches; owner?: Switches; minutes?: Timings };
// 每个获准服务器使用独立状态，冷却键不带频道或帖子。
export type GameAccess = { areas: Record<string, Setting>; cooldowns: Record<string, number> };
export function emptyAccess(): GameAccess {
  return { areas: {}, cooldowns: {} };
}
const targets: readonly string[] = ["table", "mystery", ...mysteryGames, ...tableGames];
function isMystery(target: string): target is MysteryGame {
  return mysteryGames.some((g) => g === target);
}
function validMinutes(n: unknown) {
  return typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 1440;
}
function dictionary(raw: unknown, check: (key: string, value: unknown) => boolean) {
  return (
    raw !== null &&
    typeof raw === "object" &&
    !Array.isArray(raw) &&
    Object.entries(raw).every(([k, v]) => check(k, v))
  );
}
export function isGameAccess(value: unknown): value is GameAccess {
  if (
    !value ||
    typeof value !== "object" ||
    !("areas" in value) ||
    !("cooldowns" in value) ||
    Object.keys(value).length !== 2
  )
    return false;
  return (
    dictionary(
      value.areas,
      (id, setting) =>
        isId(id) &&
        dictionary(setting, (field, entries) => {
          if (field === "minutes")
            return dictionary(
              entries,
              (key, n) => (key === "mystery" || isMystery(key)) && validMinutes(n),
            );
          return (
            (field === "owner" || field === "manager") &&
            dictionary(entries, (key, b) => targets.includes(key) && typeof b === "boolean")
          );
        }),
    ) &&
    dictionary(value.cooldowns, (key, expiry) => {
      const parts = key.split(":");
      return (
        parts.length === 2 &&
        isId(parts[0]) &&
        isMystery(parts[1] ?? "") &&
        typeof expiry === "number" &&
        Number.isSafeInteger(expiry) &&
        expiry > 0
      );
    })
  );
}
function available(area: AccessArea) {
  return (
    area.excluded === false &&
    (area.guildId === undefined || isId(area.guildId)) &&
    isId(area.channelId) &&
    (area.parentId === undefined || (isId(area.parentId) && area.parentId !== area.channelId))
  );
}
function manage(area: AccessArea, actor: Actor) {
  return available(area) && (actor === "manager" || (actor === "owner" && !!area.parentId));
}
function category(target: AccessTarget) {
  return target === "mystery" || isMystery(target) ? "mystery" : "table";
}
function denied(state: GameAccess, area: AccessArea, target: AccessTarget) {
  const ban = (id: string) =>
    state.areas[id]?.manager?.[target] === false ||
    state.areas[id]?.manager?.[category(target)] === false;
  return (
    ban(area.channelId) ||
    !!(area.parentId && ban(area.parentId)) ||
    !!(area.guildId && ban(area.guildId))
  );
}
// 五人与八人共用一款桌游的开关，保留服务端分别识别的两种开桌规格。
function keys(target: AccessTarget): readonly AccessTarget[] {
  return target === "fh5" || target === "fh8" ? ["fh5", "fh8"] : [target];
}
export function gameOpen(state: GameAccess, area: AccessArea, target: AccessTarget): boolean {
  return keys(target).every((key) => open(state, area, key));
}
function open(state: GameAccess, area: AccessArea, target: AccessTarget): boolean {
  if (!available(area) || !targets.includes(target) || denied(state, area, target)) return false;
  const group = category(target);
  // 桌游只能收窄原区域授权。普通论坛授权不会自动传播给其他帖子。
  if (group === "table" && area.tableAllowed !== true) return false;
  const local = state.areas[area.channelId];
  const parent = area.parentId ? state.areas[area.parentId]?.manager : undefined;
  const guild = area.guildId ? state.areas[area.guildId]?.manager : undefined;
  const allow = (key: AccessTarget, fallback: boolean) =>
    local?.manager?.[key] ?? local?.owner?.[key] ?? parent?.[key] ?? guild?.[key] ?? fallback;
  return allow(group, group === "table") && (target === group || allow(target, true));
}
export function setGameOpen(
  state: GameAccess,
  area: AccessArea,
  actor: Actor,
  target: AccessTarget,
  enabled: boolean | null,
): boolean {
  if (
    !manage(area, actor) ||
    actor === "member" ||
    !targets.includes(target) ||
    (enabled !== null && typeof enabled !== "boolean")
  )
    return false;
  const controls = keys(target);
  if (actor === "owner" && enabled === true && controls.some((key) => denied(state, area, key)))
    return false;
  const setting = state.areas[area.channelId] ?? {};
  state.areas[area.channelId] = setting;
  // 管理员在本级明确开启时，不能向帖主回执一个实际无效的关闭。
  if (
    actor === "owner" &&
    enabled !== null &&
    controls.some((key) => setting.manager?.[key] !== undefined)
  )
    return false;
  setting[actor] ??= {};
  const switches = setting[actor];
  for (const key of controls) {
    if (enabled === null) delete switches[key];
    else switches[key] = enabled;
  }
  return true;
}
export function setCooldown(
  state: GameAccess,
  area: AccessArea,
  actor: Actor,
  target: MysteryGame | "mystery",
  minutes: number | null,
): boolean {
  if (
    !manage(area, actor) ||
    (target !== "mystery" && !isMystery(target)) ||
    (minutes !== null && !validMinutes(minutes))
  )
    return false;
  const setting = state.areas[area.channelId] ?? {};
  state.areas[area.channelId] = setting;
  setting.minutes ??= {};
  const values = setting.minutes;
  if (minutes === null) delete values[target];
  else values[target] = minutes;
  return true;
}
export function cooldownMinutes(state: GameAccess, area: AccessArea, game: MysteryGame) {
  function local(id: string) {
    const values = state.areas[id]?.minutes;
    return values?.[game] ?? values?.mystery;
  }
  return (
    local(area.channelId) ??
    (area.parentId ? local(area.parentId) : undefined) ??
    (area.guildId ? local(area.guildId) : undefined) ??
    15
  );
}
export function cooldownUntil(state: GameAccess, actorId: string, game: MysteryGame, now: number) {
  const until = state.cooldowns[`${actorId}:${game}`] ?? 0;
  return until > now ? until : 0;
}
// 仅在单人操作成功或多人正式开局后，对发起人写一次。后续配置变化不追溯。
export function chargeCooldown(
  state: GameAccess,
  area: AccessArea,
  actorId: string,
  game: MysteryGame,
  now: number,
): boolean {
  if (
    !isId(actorId) ||
    !isMystery(game) ||
    !Number.isSafeInteger(now) ||
    now < 0 ||
    cooldownUntil(state, actorId, game, now)
  )
    return false;
  const minutes = cooldownMinutes(state, area, game);
  const until = now + minutes * 60000;
  if (!Number.isSafeInteger(until)) return false;
  for (const [key, ends] of Object.entries(state.cooldowns))
    if (ends <= now) delete state.cooldowns[key];
  if (minutes) state.cooldowns[`${actorId}:${game}`] = until;
  return true;
}

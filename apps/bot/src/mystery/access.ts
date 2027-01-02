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
  excludedId?: string;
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
function groupKeys(target: AccessTarget): readonly GameKey[] {
  return category(target) === "table" ? tableGames : mysteryGames;
}
function keys(target: AccessTarget): readonly GameKey[] {
  if (target === "table" || target === "mystery") return groupKeys(target);
  return target === "fh5" || target === "fh8" ? ["fh5", "fh8"] : [target];
}

const originalTables = tableGames.filter((k) => k !== "fh5" && k !== "fh8");
// 旧管理多选保存完整的一组布尔值。把它当成本区普通选择，不能把未选项当作下级禁令。
// 旧整类禁止和稀疏单项禁止继续保留。新禁令用 manager 中的 false，满组压缩为组键，
// owner 存普通选择。沿用原备份格式，读取旧数据时不写盘。
function localSwitches(setting: Setting | undefined, target: AccessTarget) {
  const group = category(target);
  const entries = groupKeys(target);
  const { manager = {}, owner = {} } = setting ?? {};
  const legacySix =
    group === "table" &&
    manager.fh5 === undefined &&
    manager.fh8 === undefined &&
    originalTables.every((k) => manager[k] !== undefined);
  const batch = legacySix || entries.every((k) => manager[k] !== undefined);
  // 历史三国选择必定成对保存。单独的 fh5=true 只标识“前六款全部禁止”，不代表开放三国。
  const sixBans =
    group === "table" &&
    manager.fh5 === true &&
    manager.fh8 === undefined &&
    originalTables.every((k) => manager[k] === false);
  const blocked = new Set<GameKey>();
  const ordinary: Switches = {};
  const enabled = manager[group] === true ? true : owner[group];
  if (enabled !== undefined) ordinary[group] = enabled;
  for (const k of entries) {
    if (manager[group] === false || (!batch && manager[k] === false)) blocked.add(k);
    const choice =
      (batch && manager[k] !== undefined) || (manager[k] === true && !sixBans)
        ? manager[k]
        : owner[k];
    if (choice !== undefined) ordinary[k] = choice;
  }
  return { blocked, ordinary };
}

function saveGroup(
  setting: Setting,
  target: AccessTarget,
  ordinary: Switches,
  blocked: Set<GameKey>,
) {
  const group = category(target);
  const entries = groupKeys(target);
  setting.owner ??= {};
  const owner = setting.owner;
  setting.manager ??= {};
  const manager = setting.manager;
  for (const key of [group, ...entries] as const) {
    delete manager[key];
    delete owner[key];
    if (ordinary[key] !== undefined) owner[key] = ordinary[key];
  }
  if (blocked.size === entries.length) manager[group] = false;
  else {
    for (const k of blocked) manager[k] = false;
    if (
      group === "table" &&
      blocked.size === originalTables.length &&
      originalTables.every((k) => blocked.has(k))
    )
      manager.fh5 = true;
  }
  if (!Object.keys(manager).length) delete setting.manager;
  if (!Object.keys(owner).length) delete setting.owner;
}

export function localBan(state: GameAccess, id: string, target: AccessTarget): boolean {
  const { blocked } = localSwitches(state.areas[id], target);
  if (target === "table" || target === "mystery")
    return keys(target).every((key) => blocked.has(key));
  return keys(target).some((k) => blocked.has(k));
}

export function banSource(
  state: GameAccess,
  area: AccessArea,
  target: AccessTarget,
): string | undefined {
  const excluded = area.excluded ? (area.excludedId ?? area.channelId) : undefined;
  for (const id of [area.guildId, area.parentId, area.channelId]) {
    if (id && (id === excluded || localBan(state, id, target))) return id;
  }
  return undefined;
}

// 仅管理路由可调用。增删本级禁止不改变普通勾选，不修改其余层级。
export function setBan(
  state: GameAccess,
  area: AccessArea,
  target: AccessTarget,
  blocked: boolean,
): boolean {
  if (
    !available({ ...area, excluded: false }) ||
    !targets.includes(target) ||
    typeof blocked !== "boolean"
  )
    return false;
  const local = state.areas[area.channelId] ?? {};
  state.areas[area.channelId] = local;
  const current = localSwitches(local, target);
  for (const key of keys(target)) {
    if (blocked) current.blocked.add(key);
    else current.blocked.delete(key);
  }
  saveGroup(local, target, current.ordinary, current.blocked);
  return true;
}

export function ordinaryOpen(state: GameAccess, area: AccessArea, target: AccessTarget): boolean {
  if (!targets.includes(target)) return false;
  const group = category(target);
  const { ordinary } = localSwitches(state.areas[area.channelId], target);
  if (!(ordinary[group] ?? (group === "table" && area.tableAllowed))) return false;
  const selected = (key: GameKey) => ordinary[key] !== false;
  return target === group ? keys(target).some(selected) : keys(target).every(selected);
}

export function gameOpen(state: GameAccess, area: AccessArea, target: AccessTarget): boolean {
  if (!available(area) || !targets.includes(target)) return false;
  if (target === "table" || target === "mystery")
    return keys(target).some((k) => gameOpen(state, area, k));
  if (category(target) === "table" && area.tableAllowed !== true) return false;
  return !banSource(state, area, target) && ordinaryOpen(state, area, target);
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
  if (
    actor === "owner" &&
    enabled === true &&
    keys(target).some((key) => banSource(state, area, key))
  )
    return false;
  const local = state.areas[area.channelId] ?? {};
  state.areas[area.channelId] = local;
  const { ordinary, blocked } = localSwitches(local, target);
  const group = category(target);
  if (target === group) {
    if (enabled === null) delete ordinary[group];
    else ordinary[group] = enabled;
  } else {
    // 首次逐款保存时展开旧大类，初始化为原普通选择，不给被隐藏的选项额外授权。
    if (enabled !== null) {
      if (!(ordinary[group] ?? (group === "table" && area.tableAllowed)))
        for (const key of groupKeys(target)) ordinary[key] = false;
      ordinary[group] = true;
    }
    for (const key of keys(target)) {
      if (enabled === null) delete ordinary[key];
      else ordinary[key] = enabled;
    }
  }
  saveGroup(local, target, ordinary, blocked);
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
  return local(area.channelId) ?? (area.guildId ? local(area.guildId) : undefined) ?? 15;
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

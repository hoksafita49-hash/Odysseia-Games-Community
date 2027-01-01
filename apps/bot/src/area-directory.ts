import { type AreaRules, areaAllowed } from "./access.js";
import { isId } from "./config.js";

export type Area = Readonly<{
  guildId: string;
  id: string;
  name: string;
  kind: "text" | "forum" | "thread" | "post";
  parentId?: string;
}>;
export type AreaOperation = "read" | "forum" | "allow" | "exclude" | "remove";
export type AreaStatus = Readonly<{
  area: Area;
  action: AreaOperation;
  changed: boolean;
  rule: "allow" | "owner" | "forum" | "exclude" | "unset";
  allowed: boolean;
  source: "self" | "parent" | "default";
}>;

function matches(value: unknown, guildId: string, id: unknown): value is Record<string, unknown> {
  return (
    isId(id) &&
    id !== guildId &&
    !!value &&
    typeof value === "object" &&
    "guild_id" in value &&
    value.guild_id === guildId &&
    "id" in value &&
    value.id === id
  );
}

// 只接受本次受限查询返回的频道。文字频道和论坛的类别不参与游戏准入。
export function describeArea(
  guildId: string,
  targetId: string,
  target: unknown,
  parent?: unknown,
): Area {
  const invalid = () => Error("无法确认本服区域，请核对区域 ID。");
  if (
    !isId(guildId) ||
    !matches(target, guildId, targetId) ||
    typeof target.name !== "string" ||
    !target.name.trim()
  )
    throw invalid();
  const area = { guildId, id: targetId, name: target.name.trim() };
  const parentId = target.parent_id;
  if (target.type === 0 || target.type === 15) {
    if (parent != null && (!matches(parent, guildId, parentId) || parent.type !== 4))
      throw invalid();
    return { ...area, kind: target.type === 0 ? "text" : "forum" };
  }
  if (
    (target.type !== 11 && target.type !== 12) ||
    !isId(parentId) ||
    parentId === targetId ||
    !matches(parent, guildId, parentId)
  )
    throw invalid();
  if (parent.type === 0) return { ...area, kind: "thread", parentId };
  if (parent.type === 15 && target.type === 11) return { ...area, kind: "post", parentId };
  throw invalid();
}

export function directRule(rules: AreaRules, id: string): AreaStatus["rule"] {
  if (rules.excludedIds.includes(id)) return "exclude";
  if (rules.ownerIds?.includes(id)) return "owner";
  if (rules.forumIds?.includes(id)) return "forum";
  return rules.allowedIds.includes(id) || rules.textIds?.includes(id) ? "allow" : "unset";
}

// 本级记录与实际生效状态分开显示。上级排除时，本级允许也不能开放。
export function areaStatus(
  rules: AreaRules,
  area: Area,
  action: AreaOperation,
  changed: boolean,
  inheritText = true,
): AreaStatus {
  if (area.guildId !== rules.guildId) throw Error("区域归属不一致。");
  const rule = directRule(rules, area.id);
  const parent = area.parentId ? directRule(rules, area.parentId) : "unset";
  const allowed =
    areaAllowed(rules, area.parentId ? [area.id, area.parentId] : [area.id]) ||
    (inheritText && area.kind === "thread" && rule !== "exclude" && parent === "allow");
  const source =
    rule === "exclude" || (rule !== "unset" && allowed)
      ? "self"
      : parent === "exclude" || allowed
        ? "parent"
        : "default";
  return { area, action, changed, rule, allowed, source };
}

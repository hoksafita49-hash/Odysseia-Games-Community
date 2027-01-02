import { authorization } from "./config/authorization.js";
import { isId } from "./config.js";

type Location = Readonly<{ guildId: string; channelId: string }>;
type Member = Readonly<{ actorId: string; roleIds: readonly string[] }>;

// 从已核实的成员、频道和帖子权限生成。必须证明本人能访问实际位置，
// 不能用 Bot 可见、父级可见、持有链接或客户端声明代替。
export type AccessProof = Location &
  Readonly<{
    actorId: string;
    canView: boolean;
    /** 从直接父级向上的已核实路径。无父级传空数组。 */
    ancestorIds: readonly string[];
  }>;

// 本服区域策略只能缩小入口范围，不能指定开发者、身份组或开放其他服务器。
export type AreaRules = Readonly<{
  guildId: string;
  allowedIds: readonly string[];
  excludedIds: readonly string[];
  /** 三类均为频道 ID。旧 allowedIds 只直接授权，未核实类型时不向子级扩权。 */
  ownerIds?: readonly string[];
  forumIds?: readonly string[];
  textIds?: readonly string[];
}>;

export type AccessInput = Location &
  Member &
  Readonly<{
    channelType: number;
    parentId?: string;
    op: string;
    /** 仅核实旧招募原位置的玩家资格。原卡、邀请或在席关系由房间服务再核对。 */
    existingRecruitment?: true;
    areas?: AreaRules;
    proof?: AccessProof;
    targetId?: string;
    target?: Member & { proof: AccessProof };
  }>;

function ids(list: unknown) {
  return Array.isArray(list) && Array.from(list).every(isId);
}

export function allowsGuild(guildId: string): boolean {
  const { developerId, playerRoleIds, managerRoleIds } = authorization;
  return (
    guildId === authorization.guildId &&
    isId(guildId) &&
    isId(developerId) &&
    ids(playerRoleIds) &&
    playerRoleIds.length > 0 &&
    ids(managerRoleIds) &&
    // 服务器自己的 ID 表示全员角色，不能用于准入或管理。
    !playerRoleIds.includes(guildId) &&
    !managerRoleIds.includes(guildId)
  );
}

// 登录只投影正式服的玩家组，管理组和开发者没有登录豁免。
export function loginRules(guildId: string): { guildId: string; roleIds: string[] }[] {
  return allowsGuild(guildId) ? [{ guildId, roleIds: [...authorization.playerRoleIds] }] : [];
}

function visible(entry: AccessInput, actorId: string, proof: AccessProof | undefined) {
  if (
    proof?.canView !== true ||
    proof.guildId !== entry.guildId ||
    proof.channelId !== entry.channelId ||
    proof.actorId !== actorId ||
    !isId(actorId)
  )
    return false;
  const path = proof.ancestorIds;
  if (
    !ids(path) ||
    path[0] !== entry.parentId ||
    path.includes(entry.channelId) ||
    new Set(path).size !== path.length
  )
    return false;
  // 普通文字、论坛可无父级。帖子和讨论串缺失原父级时不能判断排除项。
  switch (entry.channelType) {
    case 0:
    case 15:
      return true;
    case 2:
    case 5:
    case 13:
    case 16:
      return entry.op === "admin" || entry.op === "areas";
    case 10:
    case 11:
    case 12:
      return path.length > 0;
    default:
      return false;
  }
}

export function validAreas(areas: unknown, guildId: string): areas is AreaRules {
  return (
    !!areas &&
    typeof areas === "object" &&
    "guildId" in areas &&
    areas.guildId === guildId &&
    "allowedIds" in areas &&
    ids(areas.allowedIds) &&
    "excludedIds" in areas &&
    ids(areas.excludedIds) &&
    (["ownerIds", "forumIds", "textIds"] as const).every(
      (k) => !(k in areas) || ids(Reflect.get(areas, k)),
    )
  );
}

export function authorizedIds(areas: AreaRules) {
  return [
    ...areas.allowedIds,
    ...(areas.textIds ?? []),
    ...(areas.forumIds ?? []),
    ...(areas.ownerIds ?? []),
  ];
}
export function areaAllowed(areas: AreaRules, path: readonly string[]) {
  const [id, parent] = path;
  if (!id || path.some((x) => areas.excludedIds.includes(x))) return false;
  return (
    areas.allowedIds.includes(id) ||
    areas.textIds?.includes(id) === true ||
    areas.forumIds?.includes(id) === true ||
    (!!parent &&
      (areas.ownerIds?.includes(id) === true ||
        areas.textIds?.includes(parent) === true ||
        areas.forumIds?.includes(parent) === true))
  );
}
export function accessArea(areas: AreaRules, channelId: string, parentId?: string) {
  const path = parentId ? [channelId, parentId] : [channelId];
  return {
    guildId: areas.guildId,
    channelId,
    ...(parentId ? { parentId } : {}),
    excluded: path.some((id) => areas.excludedIds.includes(id)),
    tableAllowed: areaAllowed(areas, path),
  };
}
export function postMember(entry: AccessInput, requireRole: boolean) {
  return (
    allowsGuild(entry.guildId) &&
    isId(entry.channelId) &&
    (entry.channelType === 11 || entry.channelType === 12) &&
    visible(entry, entry.actorId, entry.proof) &&
    entry.proof?.ancestorIds.length === 1 &&
    ids(entry.roleIds) &&
    (!requireRole || authorization.playerRoleIds.some((id) => entry.roleIds.includes(id)))
  );
}

/** 仅判断本次 Discord 入口。登录、房主、席位和对局状态仍由游戏服务核定。 */
export function authorize(entry: AccessInput): boolean {
  if (!allowsGuild(entry?.guildId) || !isId(entry.channelId) || !ids(entry.roleIds)) return false;
  const player = (member: Member) =>
    authorization.playerRoleIds.some((id) => member.roleIds.includes(id));
  const { proof, areas } = entry;
  if (!proof || !visible(entry, entry.actorId, proof)) return false;
  const developer = entry.actorId === authorization.developerId;
  const managesGuild =
    developer || authorization.managerRoleIds.some((id) => entry.roleIds.includes(id));
  // 设区只要求本服管理资格和当前位置访问证明。管理组为空时仅开发者可设区。
  if (entry.op === "admin" || entry.op === "areas") return managesGuild;
  if (!areas || !validAreas(areas, entry.guildId)) return false;
  const path = [entry.channelId, ...proof.ancestorIds];
  if (!areaAllowed(areas, path))
    return (
      entry.existingRecruitment === true &&
      [
        "publicJoin",
        "join",
        "mine",
        "team",
        "teamLeave",
        "teamDisband",
        "enter",
        "withdraw",
      ].includes(entry.op) &&
      player(entry)
    );
  switch (entry.op) {
    case "maintenance":
      return developer;
    case "publish":
    case "refresh":
    case "remove":
    case "status":
    case "abnormalRoom":
      return managesGuild;
    case "invite": {
      // 无目标只可打开选择器。频道邀请和私信投递使用同一目标判断。
      if (!player(entry)) return false;
      const { targetId, target } = entry;
      if (targetId === undefined && target === undefined) return true;
      if (
        !target ||
        target.actorId !== targetId ||
        !ids(target.roleIds) ||
        !player(target) ||
        !visible(entry, target.actorId, target.proof)
      )
        return false;
      // 双方必须指向同一条完整路径，不能混用频道移动前后的访问证明。
      const ancestry = proof.ancestorIds;
      return (
        ancestry.length === target.proof.ancestorIds.length &&
        ancestry.every((id, index) => id === target.proof.ancestorIds[index])
      );
    }
    case "panel":
    case "game":
    case "create":
    case "join":
    case "mine":
    case "team":
    case "teamLeave":
    case "teamDisband":
    case "enter":
    case "friends":
    case "inviteMany":
    case "cancelInvite":
    case "transfer":
    case "kick":
    case "recruit":
    case "publishRoom":
    case "stopPublic":
    case "withdraw":
    case "lock":
    case "unlock":
    case "publicJoin":
    case "help":
    case "rules":
    case "browse":
    case "quick":
    case "spectate":
      return player(entry);
    default:
      return false;
  }
}

// 私信只承载邀请。用服务端存证的原服、原频道和指定目标，重新核对收件人此刻的资格。
// 此处的 entry 是在原区域核实的本人，不能把私信频道当成授权区域。
export function acceptsInvitation(
  entry: AccessInput,
  invitation: Location & { targetId: string },
): boolean {
  return (
    !!entry &&
    !!invitation &&
    invitation.guildId === entry.guildId &&
    invitation.channelId === entry.channelId &&
    invitation.targetId === entry.actorId &&
    entry.op === "join" &&
    authorize(entry)
  );
}

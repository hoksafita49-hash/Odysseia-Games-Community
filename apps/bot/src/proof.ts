import { isId } from "./config.js";
import { type Rest, record } from "./discord-rest.js";
import type { AccessProof, Entry } from "./live-types.js";

const view = 1n << 10n;
const manageThreads = 1n << 34n;

function permissions(value: unknown) {
  if (typeof value !== "string" || !/^(0|[1-9]\d{0,19})$/.test(value)) return 0n;
  const bits = BigInt(value);
  return bits < 1n << 64n ? bits : 0n;
}

function confirmed({ actorId, guildId, channelId, parentId }: Entry): AccessProof {
  return { actorId, guildId, channelId, canView: true, ancestorIds: parentId ? [parentId] : [] };
}

// 只接受 Gateway 交互本人的 member.permissions。普通文字频道、论坛上的 parent_id 是类别。
export async function interactionArea(
  rest: Rest,
  guildId: string,
  channelId: string,
  actorId: string,
  place: unknown,
  memberPermissions: unknown,
  management = false,
) {
  if (
    !(permissions(memberPermissions) & view) ||
    !record(place) ||
    place.id !== channelId ||
    (place.guild_id !== undefined && place.guild_id !== guildId)
  )
    return;
  const channelType = place.type;
  const location = { actorId, guildId, channelId };
  if (
    channelType === 0 ||
    channelType === 15 ||
    (management &&
      (channelType === 2 || channelType === 5 || channelType === 13 || channelType === 16))
  )
    return { entry: location, channelType, proof: confirmed(location) };
  if (channelType !== 11 && channelType !== 12 && !(management && channelType === 10)) return;
  let parentId = place.parent_id;
  if (parentId === undefined || parentId === null) {
    const thread = await rest("GET", `/channels/${channelId}`);
    if (
      !record(thread) ||
      thread.id !== channelId ||
      thread.guild_id !== guildId ||
      thread.type !== channelType
    )
      return;
    parentId = thread.parent_id;
  }
  if (!isId(parentId) || parentId === channelId || parentId === guildId) return;
  const entry = { ...location, parentId };
  return { entry, channelType, proof: confirmed(entry) };
}

// resolved 的同服角色不证明能看见该位置。只对已选定的一人查此频道的有效权限。
// 私有线程沿用父级权限覆盖，另需目标的线程成员证明或 Discord 本身授予的管理线程可见权。
// https://docs.discord.com/developers/resources/channel#get-channel-member-permissions
export async function targetProof(
  rest: Rest,
  entry: Entry,
  channelType: number,
  targetId: string,
  signal: AbortSignal,
) {
  if (targetId === entry.actorId) return;
  return memberProof(rest, entry, channelType, targetId, signal);
}

export async function memberProof(
  rest: Rest,
  entry: Entry,
  channelType: number,
  targetId: string,
  signal: AbortSignal,
) {
  if (!isId(targetId) || signal.aborted) return;
  const path = `/channels/${entry.channelId}`;
  const response = await rest("GET", `${path}/permissions/member/${targetId}`);
  const effective = record(response) ? permissions(response.permissions) : 0n;
  if (!(effective & view) || signal.aborted) return;
  if (channelType === 12 && !(effective & manageThreads)) {
    const member = await rest("GET", `${path}/thread-members/${targetId}`);
    if (
      !record(member) ||
      member.id !== entry.channelId ||
      member.user_id !== targetId ||
      signal.aborted
    )
      return;
  }
  return confirmed({ ...entry, actorId: targetId });
}

// 公开提及和更新另一位成员的私密组队卡前读取收件人的当前角色。
export async function currentRoles(rest: Rest, proof: AccessProof) {
  const member = await rest("GET", `/guilds/${proof.guildId}/members/${proof.actorId}`).catch(
    () => undefined,
  );
  if (
    !record(member) ||
    !record(member.user) ||
    member.user.id !== proof.actorId ||
    member.user.bot ||
    member.pending
  )
    return;
  return member.roles;
}

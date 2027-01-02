import { postMember } from "./access.js";
import { notice, palette } from "./appearance.js";
import { describeArea } from "./area-directory.js";
import type { areaStore } from "./area-store.js";
import { record } from "./discord-rest.js";
import type { BotPorts } from "./live-types.js";

export function postButton(id: string) {
  return `og:post:open:${id}`;
}

// 只在自助指令和关闭提示时查询。按钮只标识位置，每次重新向 Discord 确认当前帖主。
export function postInteractions(
  store: ReturnType<typeof areaStore>,
): NonNullable<BotPorts<unknown>["postArea"]> {
  return async (entry, action, signal, rest) => {
    const invalid = notice("invalid", "请在当前服务器的论坛帖子或普通子区内使用。");
    const { channelId, guildId, parentId } = entry;
    if (!parentId) return invalid;
    if (!postMember(entry, false)) return invalid;
    const target = await rest("GET", `/channels/${channelId}`);
    if (
      !record(target) ||
      target.id !== channelId ||
      target.type !== entry.channelType ||
      target.guild_id !== guildId ||
      target.parent_id !== parentId ||
      signal.aborted
    )
      return invalid;
    const parent = await rest("GET", `/channels/${parentId}`);
    signal.throwIfAborted();
    const area = describeArea(guildId, channelId, target, parent);
    if (area.kind !== "post" && area.kind !== "thread") return invalid;
    const eligible = postMember(entry, true);
    if (action !== "status" && !eligible) return notice("denied", "请先取得本服玩家身份组。");
    if ((action === "open" || action === "close") && target.owner_id !== entry.actorId)
      return notice("denied", "只有当前帖主或子区创建者可以自助修改这里的游戏设置。");
    if (action !== "close") {
      const policy = store.tableAllowed.postPolicy(channelId, parentId);
      if (!policy) return notice("failed", "暂时无法读取桌游设置，请稍后重试。");
      if (policy.blockedBy) {
        const scope =
          policy.blockedBy === guildId
            ? "全服"
            : policy.blockedBy === parentId
              ? area.kind === "thread"
                ? "整个频道"
                : "整个论坛"
              : area.kind === "thread"
                ? "本子区"
                : "本帖";
        return notice("denied", `管理组已禁止${scope}使用桌游。`);
      }
      if (!policy.permitted)
        return notice("denied", "本区暂未开放桌游。请使用 /游戏设置 查看可选游戏。");
    }
    const result = await store.post(
      entry,
      action === "denied" ? "status" : action,
      target,
      parent,
      signal,
    );
    const { allowed, owner, rule, source } = result;
    if (action === "denied" && allowed) return;
    const locked = !allowed && source !== "default";

    const reason = locked
      ? source === "parent"
        ? area.kind === "thread"
          ? "管理组已禁止整个频道使用游戏。"
          : "管理组已禁止整个论坛使用游戏。"
        : "管理组已禁止本帖使用游戏。"
      : allowed
        ? rule === "owner"
          ? "帖主自助开启"
          : "已开放桌游"
        : "默认关闭";
    const hint = locked
      ? "请联系管理组解除禁止。"
      : !allowed
        ? action === "close"
          ? "已关闭新组局。已有招募仍有效，进行中的对局可继续、重连和结算。"
          : owner && eligible
            ? "你可以开启本帖桌游，或使用 /游戏设置 选择具体游戏。"
            : "请联系帖主或子区创建者使用 /游戏设置 开启桌游。"
        : "使用 /桌游 面板 开始组局。使用 /游戏设置 查看开放的游戏。";
    return {
      embeds: [
        {
          title: allowed ? "本帖桌游已开启" : "本帖桌游已关闭",
          description: `${reason}\n${hint}`,
          color: allowed ? palette.jade : palette.amber,
        },
      ],
      components:
        owner && eligible && !allowed && !locked && action !== "close"
          ? [
              {
                type: 1,
                components: [
                  { type: 2, style: 3, label: "开启本帖游戏", custom_id: postButton(channelId) },
                ],
              },
            ]
          : [],
    };
  };
}

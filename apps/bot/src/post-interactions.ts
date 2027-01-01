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
    const invalid = notice("invalid", "请在当前服务器的论坛帖子内使用。");
    const { channelId, guildId, parentId } = entry;
    if (!parentId) return invalid;
    let parent: unknown;
    if (action === "denied") {
      const current = await store.read();
      if (current.allowedIds.includes(parentId)) {
        parent = await rest("GET", `/channels/${parentId}`);
        signal.throwIfAborted();
        if (record(parent) && parent.type === 0) {
          await store.classifyText(parent, parentId);
          return;
        }
      }
    }
    if (!postMember(entry, false)) return invalid;
    const target = await rest("GET", `/channels/${channelId}`);
    if (
      !record(target) ||
      target.id !== channelId ||
      target.type !== 11 ||
      target.guild_id !== guildId ||
      target.parent_id !== parentId ||
      signal.aborted
    )
      return invalid;
    parent ??= await rest("GET", `/channels/${parentId}`);
    signal.throwIfAborted();
    const area = describeArea(guildId, channelId, target, parent);
    if (area.kind === "thread" && action === "denied") return;
    if (area.kind !== "post") return invalid;
    const eligible = postMember(entry, true);
    if (action !== "status" && !eligible) return notice("denied", "请先取得本服玩家身份组。");
    if ((action === "open" || action === "close") && target.owner_id !== entry.actorId)
      return notice("denied", "只有当前帖主可以自助修改本帖的游戏设置。");
    const result = await store.post(
      entry,
      action === "denied" ? "status" : action,
      target,
      parent,
      signal,
    );
    const { allowed, owner, rule, source, forced } = result;
    if (action === "denied" && allowed) return;
    const locked = !allowed && source !== "default";
    const managed = rule === "allow" || forced;
    const reason = locked
      ? source === "parent"
        ? "管理组已排除整个论坛"
        : "管理组已排除本帖"
      : allowed
        ? forced
          ? "管理组全论坛开启"
          : rule === "owner"
            ? "帖主自助开启"
            : "管理组直接授权"
        : "默认关闭";
    const hint = locked
      ? "只有管理组或开发者可以解除排除。"
      : !allowed
        ? action === "close"
          ? "已禁止新组局。进行中的对局仍可继续、重连和结算。"
          : owner && eligible
            ? "你可以直接开启本帖游戏。"
            : "请联系帖主使用 /游戏 自助开启。"
        : managed
          ? "由管理组控制，帖主不能自行关闭。使用 /游戏 面板 开始组局。"
          : "使用 /游戏 面板 开始组局。帖主可用 /游戏 自助关闭。";
    return {
      embeds: [
        {
          title: allowed ? "本帖游戏已开启" : "本帖游戏已关闭",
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

import { readdir } from "node:fs/promises";
import { describeArea } from "./area-directory.js";
import type { FriendResult } from "./cards.js";
import { isId } from "./config.js";
import { MessageNotFound, type Rest, record } from "./discord-rest.js";
import { payload } from "./live-interactions.js";
import type { BotPorts } from "./live-types.js";
import { panelBinding } from "./panel-binding.js";

// 部署时显式调用一次。只处理本应用在指定服务器已绑定的常驻消息，不新发、不提及成员。
export async function refreshPublished(
  ports: Pick<
    BotPorts<FriendResult>,
    | "classifyText"
    | "guildId"
    | "applicationId"
    | "panelDirectory"
    | "banner"
    | "allowsGuild"
    | "game"
    | "render"
    | "origin"
  >,
  allowed: (channel: string, parent?: string) => boolean,
  rest: Rest,
  signal: AbortSignal,
) {
  const { guildId, applicationId: app, panelDirectory, banner } = ports;
  if (!ports.allowsGuild(guildId) || !isId(app) || !isId(guildId) || !banner)
    throw Error("缺少本服面板配置");
  const panels = panelBinding(panelDirectory, app, guildId, rest, banner);
  const prefix = `${app}-${guildId}-`;
  let updated = 0;
  for (const file of await readdir(panelDirectory, { withFileTypes: true })) {
    if (!file.isFile() || !file.name.startsWith(prefix) || !file.name.endsWith(".panel")) continue;
    signal.throwIfAborted();
    const channelId = file.name.slice(prefix.length, -6);
    if (!isId(channelId)) continue;
    const id = await panels.read(channelId);
    if (!id) continue;
    const path = `/channels/${channelId}`;
    const target = await rest("GET", path);
    if (!record(target) || target.guild_id !== guildId || target.id !== channelId) continue;
    // 归档帖不可编辑。保留原绑定，不解档，继续处理其他仍然开放的面板。
    if (record(target.thread_metadata) && target.thread_metadata.archived === true) continue;
    const parent =
      (target.type === 11 || target.type === 12) && isId(target.parent_id)
        ? await rest("GET", `/channels/${target.parent_id}`)
        : undefined;
    const area = describeArea(guildId, channelId, target, parent);
    if (area.kind === "thread" && area.parentId && !allowed(channelId, area.parentId)) {
      signal.throwIfAborted();
      await ports.classifyText?.(parent, area.parentId);
    }
    if (area.kind === "forum" || !allowed(channelId, area.parentId)) continue;
    // 只有 Discord 明确确认原消息已不存在，才保留其绑定、继续更新下一张。
    let original: unknown;
    try {
      original = await rest("GET", `${path}/messages/${id}`);
    } catch (error) {
      if (error instanceof MessageNotFound) continue;
      throw error;
    }
    if (
      !record(original) ||
      original.id !== id ||
      original.channel_id !== channelId ||
      !record(original.author) ||
      original.author.id !== app ||
      original.webhook_id ||
      (original.guild_id !== undefined && original.guild_id !== guildId) ||
      !Array.isArray(original.components) ||
      !original.components.some(
        (row) =>
          record(row) &&
          row.type === 1 &&
          Array.isArray(row.components) &&
          row.components.some(
            (item) => record(item) && item.type === 3 && item.custom_id === "og:1:game",
          ),
      )
    )
      continue;
    // 由本应用用其真实消息 ID 读取公开汇总，不代替任何玩家发起操作。
    const state = await ports.game.request(
      {
        op: "panel",
        guildId,
        channelId,
        actorId: app,
        interactionId: id,
        ...(area.parentId ? { parentId: area.parentId } : {}),
      },
      signal,
    );
    if (state.status !== "ok" || !ports.allowsGuild(guildId) || !allowed(channelId, area.parentId))
      continue;
    signal.throwIfAborted();
    try {
      await panels.refresh(
        channelId,
        id,
        payload(ports.render({ op: "publish" }, state), ports.origin),
      );
      updated++;
    } catch (error) {
      // 读取后、编辑前也可能删帖。保留该位置的绑定，继续其余面板，不自动补发。
      if (!(error instanceof MessageNotFound)) throw error;
    }
  }
  return updated;
}

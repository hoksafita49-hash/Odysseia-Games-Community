import { readdir } from "node:fs/promises";
import { type AccessInput, authorize } from "../access.js";
import { isId } from "../config.js";
import { record } from "../discord-rest.js";
import type { BotPorts, Message } from "../live-types.js";
import type { panelBinding } from "../panel-binding.js";
import type { AccessArea } from "./access.js";
export function tableControls<Result>(
  ports: BotPorts<Result>,
  panels: Pick<ReturnType<typeof panelBinding>, "publish" | "remove"> &
    Partial<Pick<ReturnType<typeof panelBinding>, "read">>,
  payload: (message: Message, origin: string) => Message,
  stop: AbortSignal,
) {
  const run = async (
    actorId: string,
    interactionId: string,
    area: AccessArea,
    action: "发布面板" | "删除面板",
    manager?: AccessInput,
  ): Promise<string> => {
    const { guildId } = ports;
    if (
      !isId(actorId) ||
      !isId(interactionId) ||
      !isId(area.channelId) ||
      (area.guildId && area.guildId !== guildId) ||
      !ports.allowsGuild(guildId) ||
      stop.aborted
    )
      return "操作未受理。";
    const channelId = area.channelId;
    const entry = {
      guildId,
      actorId,
      interactionId,
      channelId,
      ...(area.parentId ? { parentId: area.parentId } : {}),
    };
    const signal = AbortSignal.any([stop, AbortSignal.timeout(12000)]);
    if (
      !manager ||
      manager.actorId !== actorId ||
      manager.guildId !== guildId ||
      !authorize({ ...manager, op: "areas" })
    )
      return "仅管理组及开发者可以管理常驻面板。";
    if (channelId === guildId) return "请指定发布或删除桌游面板的频道、帖子或子区。";
    if (action === "删除面板") return panels.remove(channelId);
    const allowed = async () =>
      !signal.aborted &&
      ports.allowsGuild(guildId) &&
      ports.recruitAllowed?.(channelId, area.parentId) === true;
    if (action !== "发布面板" || !area.tableAllowed || area.excluded || !(await allowed()))
      return "请先开启本区网页桌游。";
    const result = await ports.game.request({ ...entry, op: "publish" }, signal);
    if (
      !record(result) ||
      result.status !== "ok" ||
      !Array.isArray(result.games) ||
      !result.games.length ||
      !(await allowed())
    )
      return "请确认本区已有开放的桌游。";
    const body = payload(ports.render({ op: "publish" }, result), ports.origin);
    return panels.publish(channelId, interactionId, body, allowed);
  };
  async function list() {
    const prefix = `${ports.applicationId}-${ports.guildId}-`;
    const found: string[] = [];
    for (const f of await readdir(ports.panelDirectory, { withFileTypes: true })) {
      if (!f.isFile() || !f.name.startsWith(prefix) || !f.name.endsWith(".panel")) continue;
      const channel = f.name.slice(prefix.length, -6);
      if (!isId(channel)) continue;
      try {
        if (await panels.read?.(channel)) found.push(channel);
      } catch {
        // 回执不明的绑定保留原占位以防重发，不影响列出其他面板。
      }
    }
    return found.sort();
  }
  return Object.assign(run, panels.read ? { binding: panels.read, list } : {});
}
export type TableControls = ReturnType<typeof tableControls>;

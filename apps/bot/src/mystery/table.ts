import { type AccessInput, accessArea, authorize } from "../access.js";
import { describeArea } from "../area-directory.js";
import type { areaStore } from "../area-store.js";
import { isId } from "../config.js";
import { record } from "../discord-rest.js";
import type { BotPorts, Message } from "../live-types.js";
import type { panelBinding } from "../panel-binding.js";
import type { recruitment } from "../recruitment.js";
import { type AccessArea, gameOpen, setGameOpen, type TableGame } from "./access.js";
import type { Store } from "./store.js";

// 保留既有区域表。管理员关闭时仅增加禁止项，解除禁止后原有授权和单款选择仍在。
export async function setTables(
  areas: ReturnType<typeof areaStore>,
  store: Pick<Store, "access" | "policy">,
  entry: AccessInput,
  rank: "manager" | "owner",
  area: AccessArea,
  enabled: boolean | null,
  target: unknown,
  parent: unknown,
  signal: AbortSignal,
): Promise<{ ok: boolean; text: string }> {
  const no = { ok: false, text: "无法更改桌游设置，请核对目标区域及管理权限。" };
  const guild = entry.guildId;
  const global = guild === area.channelId;
  if ((area.guildId && area.guildId !== guild) || area.excluded || signal.aborted) return no;
  // 大类与单款控制由命令宿主在本次修改结束后统一落盘。
  if (rank === "manager") {
    if (!authorize({ ...entry, op: "areas" })) return no;
    if (!global) {
      const dest = describeArea(guild, area.channelId, target, parent);
      if (dest.parentId !== area.parentId) return no;
      if (enabled === true && (!area.tableAllowed || dest.kind === "forum")) {
        const status = await areas.manage(
          { ...entry, op: "areas" },
          dest.kind === "forum" ? "forum" : "allow",
          dest.id,
          target,
          parent,
        );
        if (!status.allowed) return no;
      }
    }
    // 全服开启只撤回大类限制，绝不批量授权尚未开放的频道。
    if (!setGameOpen(store.access, area, rank, "table", enabled === false ? false : null))
      return no;
  } else {
    if (
      rank !== "owner" ||
      global ||
      entry.channelId !== area.channelId ||
      entry.parentId !== area.parentId ||
      !area.parentId
    )
      return no;
    if (enabled === true && !gameOpen(store.access, { ...area, tableAllowed: true }, "table"))
      return { ok: false, text: "管理组已禁止此处开放桌游。" };
    const result = await areas.post(
      entry,
      enabled === true ? "open" : "close",
      target,
      parent,
      signal,
    );
    if (result.allowed !== (enabled === true)) return no;
  }
  const actual = accessArea(await areas.read(), area.channelId, area.parentId);
  if (global)
    return {
      ok: true,
      text:
        enabled === false ? "已在全服禁止新开桌游。" : "已解除全服桌游限制，各区域仍按原授权开放。",
    };
  const on = gameOpen(store.access, actual, "table");
  return {
    ok: true,
    text: on
      ? "本区网页桌游已开启。"
      : enabled === true
        ? "授权已保存，上级限制仍生效。"
        : "本区网页桌游已关闭。",
  };
}

export function tableControls<Result>(
  ports: BotPorts<Result>,
  panels: Pick<ReturnType<typeof panelBinding>, "publish" | "remove"> &
    Partial<Pick<ReturnType<typeof panelBinding>, "read">>,
  offers: Pick<ReturnType<typeof recruitment>, "refreshArea">,
  payload: (message: Message, origin: string) => Message,
  stop: AbortSignal,
) {
  const run = async (
    actorId: string,
    interactionId: string,
    area: AccessArea,
    action: "发布面板" | "删除面板" | "解散招募" | "关闭",
    game?: TableGame,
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
    if (action === "关闭" || action === "解散招募") {
      const closed = action === "关闭";
      const selected = ports.enabledGames.find((g) => g === game);
      if (game && !selected) return "该桌游尚未接入。";
      const result = await ports.game.request(
        {
          ...entry,
          op: closed ? "releaseClosed" : "dismissRecruitment",
          ...(selected ? { game: selected } : {}),
        },
        signal,
      );
      if (!record(result) || result.status !== "ok" || typeof result.released !== "number")
        return "桌游招募清理暂未确认。";
      await offers.refreshArea(area, closed);
      return result.released
        ? `已解散 ${result.released} 个未开局的桌游招募。`
        : "没有待解散的桌游招募。";
    }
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
  return Object.assign(run, panels.read ? { binding: panels.read } : {});
}
export type TableControls = ReturnType<typeof tableControls>;

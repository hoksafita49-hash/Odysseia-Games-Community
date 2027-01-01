import { notice } from "./appearance.js";
import { type Area, describeArea } from "./area-directory.js";
import { areaFeedback, areaList, areaPage, areaPanel } from "./area-panel.js";
import type { areaStore } from "./area-store.js";
import { isId } from "./config.js";
import { record } from "./discord-rest.js";
import type { AreaQuery, BotPorts, GameRequest } from "./live-types.js";

const operations = [
  ["授权", "allow"],
  ["全论坛开启", "forum"],
  ["移除", "remove"],
  ["排除", "exclude"],
  ["查询", "read"],
] as const;

// 调用者已核实正式服、应用和本服指令 ID。只允许原生必填字符串，绝不转成 Number。
export function regionCommand(data: Record<string, unknown>): AreaQuery | undefined {
  if (
    data.name !== "游戏管理" ||
    data.type !== 1 ||
    !Array.isArray(data.options) ||
    data.options.length !== 1
  )
    return;
  const group: unknown = data.options[0];
  if (
    !record(group) ||
    group.name !== "区域" ||
    group.type !== 2 ||
    group.value !== undefined ||
    !Array.isArray(group.options) ||
    group.options.length !== 1
  )
    return;
  const sub: unknown = group.options[0];
  if (!record(sub) || sub.type !== 1 || sub.value !== undefined) return;
  if (
    sub.name === "列表" &&
    (sub.options === undefined || (Array.isArray(sub.options) && !sub.options.length))
  )
    return { view: "list", page: 0 };
  if (!Array.isArray(sub.options) || sub.options.length !== 1) return;
  const item: unknown = sub.options[0];
  const action = operations.find(([name]) => name === sub.name)?.[1];
  if (
    !action ||
    !record(item) ||
    item.type !== 3 ||
    item.name !== "id" ||
    item.options !== undefined ||
    !isId(item.value)
  )
    return;
  return { view: "target", action, id: item.value };
}

type Summary = { status: string; waiting: number; playing: number; siteClosed?: true };

// 仅收到已核准的管理交互时查 Discord。每次只解析当前页，帖子共用的父级只查一次。
export function areaInteractions(
  store: Pick<ReturnType<typeof areaStore>, "read" | "manage">,
  summary: (input: GameRequest, signal: AbortSignal) => Promise<Summary>,
): NonNullable<BotPorts<Summary>["manageArea"]> {
  return async (request, signal, rest) => {
    const { guildId, query, actorId, channelId, interactionId, parentId } = request;
    signal.throwIfAborted();
    const seen = new Map<string, Promise<unknown>>();
    function channel(id: string) {
      signal.throwIfAborted();
      const prior = seen.get(id);
      if (prior) return prior;
      const result = rest("GET", `/channels/${id}`);
      seen.set(id, result);
      return result;
    }
    async function locate(id: string) {
      if (!isId(id) || id === guildId) return;
      const target = await channel(id);
      if (!record(target) || target.guild_id !== guildId || target.id !== id) return;
      const thread = target.type === 11 || target.type === 12;
      const parent =
        thread && isId(target.parent_id) && target.parent_id !== id && target.parent_id !== guildId
          ? await channel(target.parent_id)
          : undefined;
      const area = describeArea(guildId, id, target, parent);
      return { target, parent, area };
    }
    if (query.view === "target") {
      const found = await locate(query.id).catch(() => undefined);
      signal.throwIfAborted();
      if (!found)
        return notice(
          "invalid",
          "请核对本服文字频道、论坛、子区或帖子的 ID，并确认机器人可查看该位置。",
        );
      const status = await store.manage(
        request,
        query.action,
        query.id,
        found.target,
        found.parent,
      );
      const result = areaFeedback(status);
      // 只有成功核实且写入的目标才可触发队列清理。回执额外字段不发送给 Discord。
      if (query.action === "exclude" || query.action === "remove")
        return { ...result, closedArea: found.area.id };
      return result;
    }
    const [rules, guild] = await Promise.all([
      store.read(),
      rest("GET", `/guilds/${guildId}`).catch(() => null),
    ]);
    signal.throwIfAborted();
    if (rules.guildId !== guildId) throw Error("无法核实本服配置。");
    const guildName =
      record(guild) && guild.id === guildId && typeof guild.name === "string"
        ? guild.name
        : "本服务器";
    if (query.view === "list") {
      const { page, ids } = areaPage(rules, query.page);
      const areas: Area[] = [];
      // 控制单次并发，已失效记录仍如实显示。
      for (let i = 0; i < ids.length; i += 2) {
        signal.throwIfAborted();
        const pair = await Promise.all(
          ids.slice(i, i + 2).map((id) => locate(id).catch(() => undefined)),
        );
        for (const area of pair) if (area) areas.push(area.area);
      }
      return areaList({ guildName, rules, areas, page });
    }
    const state = await summary(
      {
        op: "admin",
        guildId,
        actorId,
        channelId,
        interactionId,
        ...(parentId ? { parentId } : {}),
      },
      signal,
    ).catch(() => null);
    const values =
      state?.status === "ok" &&
      [state.waiting, state.playing].every((x) => Number.isSafeInteger(x) && x >= 0);
    return areaPanel({
      guildName,
      rules,
      running: values ? true : null,
      siteClosed: state?.siteClosed === true,
      roomCount: state && values ? state.waiting + state.playing : null,
    });
  };
}

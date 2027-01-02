import { type AccessInput, accessArea, postMember } from "../access.js";

import type { areaStore } from "../area-store.js";
import { isId } from "../config.js";
import { type Rest, record } from "../discord-rest.js";
import {
  banSource,
  type GameKey,
  gameOpen,
  mysteryGames,
  setBan,
  setCooldown,
  setGameOpen,
  tableGames,
} from "./access.js";
import { names } from "./commands.js";
import { validNick } from "./effects.js";
import { parseParameters, showParameters } from "./parameters.js";
import { emptyRecords } from "./records.js";
import { serverFacts } from "./records-cards.js";
import type { Store } from "./store.js";
import type { tableControls } from "./table.js";

export function byName(text?: string) {
  return (Object.keys(names) as (GameKey | "mystery")[]).find(
    (k) => names[k] === text && k !== "fh8",
  );
}
export type AreaStore = ReturnType<typeof areaStore>;
export type Table = ReturnType<typeof tableControls>;
export function settings(
  store: Store,
  areas: AreaStore,
  rest: Rest,
  stop: AbortSignal,
  table: Table,
  enabled: readonly string[],
) {
  const { state, access } = store;
  return async function configure(
    entry: AccessInput,
    id: string,
    admin: boolean,
    manager: boolean,
    developer: boolean,
    name: string,
    v: Record<string, string>,
  ) {
    const { actorId: user } = entry;
    const guild = state.guild;
    if (entry.guildId !== guild) return "仅可管理本服。";
    if ((name === "发布面板" || name === "删除面板") && (!admin || !manager))
      return "仅管理组及开发者可以管理常驻面板。";
    if (admin && !manager) return "仅管理组及开发者可以操作。";
    if (name === "参数") {
      if (!admin || !developer) return "仅开发者可查看或修改游戏参数。";
      if (v.项目 === undefined && v.数值 === undefined) return showParameters(state.parameters);
      if (!v.项目 || !v.数值) return "请同时选择项目并输入数值，或留空查看当前参数。";
      const updated = parseParameters(state.parameters, v.项目, Number(v.数值));
      if (!updated)
        return `未修改。请检查数值范围和加压轮盘的三档时限。\n${showParameters(state.parameters)}`;
      state.parameters = updated;
      state.audit.push([Date.now(), id, user, guild, name, v.项目, v.数值].join(" "));
      state.audit = state.audit.slice(-500);
      return `参数已保存。进行中的对局保持不变。\n${showParameters(updated)}`;
    }
    const channel = v.区域 === "全服" ? guild : (v.区域 ?? entry.channelId);
    if (!isId(channel) || (!admin && channel !== entry.channelId)) return "请核对目标区域。";
    const all = channel === guild;
    const current = all ? null : await rest("GET", `/channels/${channel}`);
    if (
      !all &&
      (!record(current) ||
        current.guild_id !== guild ||
        current.id !== channel ||
        ![0, 11, 12, 15].includes(Number(current.type)))
    )
      return "找不到本服的有效区域。";
    const isThread = record(current) && (current.type === 11 || current.type === 12);
    const parentId = isThread && isId(current.parent_id) ? current.parent_id : undefined;
    const parent = parentId ? await rest("GET", `/channels/${parentId}`) : undefined;
    if (
      isThread &&
      (!record(parent) ||
        parent.id !== parentId ||
        parent.guild_id !== guild ||
        (parent.type !== 0 && parent.type !== 15))
    )
      return "无法确认帖子的上级。";
    if (
      !admin &&
      name !== "开放状态" &&
      (!isThread || current.owner_id !== user || parentId !== entry.proof?.ancestorIds[0])
    )
      return "仅本帖或子区创建者可设置，管理组请使用 /游戏管理。";
    const rank = admin ? "manager" : "owner";
    const rules = await areas.read();
    const area = accessArea(rules, channel, parentId);
    const target = byName(v.游戏);
    function audit(result: string) {
      state.audit.push(
        [
          Date.now(),
          id,
          user,
          channel,
          name,
          v.游戏 ?? v.类别 ?? "",
          v.操作 ?? "",
          v.分钟 ?? "",
        ].join(" "),
      );
      state.audit = state.audit.slice(-500);
      return result;
    }
    if (name === "运行统计") {
      if (!admin) return "仅管理组可查看。";
      const page = serverFacts(state.book, "all");
      return `当前小游戏招募及对局 ${Object.keys(state.rooms).length} 场\n${page.description}\n${page.fields.map((f) => f.name + " · " + f.value).join("\n")}`;
    }
    if (name === "昵称库") {
      if (!admin) return "仅管理组可维护昵称库。";
      const page = Number(v.页码 ?? 1);
      if (v.操作 === "查看") {
        const pages = Math.max(1, Math.ceil(state.names.length / 20));
        if (page < 1 || page > pages) return `请填写 1 至 ${pages} 的页码。`;
        return `共 ${state.names.length} 个昵称　${page}/${pages}\n${state.names.slice((page - 1) * 20, page * 20).join("、") || "暂无昵称。"}`;
      }
      const raw = v.昵称 ?? "";
      const items = v.操作?.startsWith("批量")
        ? raw
            .split(/[,，\n]/)
            .map((s) => s.trim())
            .filter(Boolean)
        : [raw.trim()];
      if (!items.length || !items.every(validNick)) return "请填写 1 至 32 字的有效昵称。";
      const before = state.names.length;
      const added = ["添加", "批量添加"].includes(v.操作 ?? "");
      if (added) state.names = [...new Set([...state.names, ...items])];
      else if (["删除", "批量删除"].includes(v.操作 ?? ""))
        state.names = state.names.filter((n) => !items.includes(n));
      else return "请检查昵称库操作。";
      const count = Math.abs(state.names.length - before);
      return audit(
        `已${added ? "添加" : "删除"}${count} 个，跳过重复或不存在的 ${items.length - count} 个，现有 ${state.names.length} 个。`,
      );
    }
    if (name === "重置战绩") {
      if (!admin || !developer || v.确认 !== "确认重置全服战绩") return "仅开发者可确认重置。";
      state.book = emptyRecords();
      state.mutes = {};
      return audit("已重置三款多人战绩，既有惩罚照常到期。");
    }
    const draft = structuredClone(access);
    const mark = () => {
      const old = access.areas;
      access.areas = draft.areas;
      try {
        store.policy();
      } catch (e) {
        access.areas = old;
        throw e;
      }
    };
    if (name === "冷却设置") {
      if (v.分钟 !== undefined && (!/^\d+$/.test(v.分钟) || Number(v.分钟) > 1440))
        return "请输入 0～1440 间的整数分钟。";
      if (area.excluded || (!admin && target && banSource(access, area, target)))
        return "请先解除该游戏的禁止。";
      if (v.清除 === "全部" && target === "mystery" && !area.excluded) {
        for (const g of mysteryGames)
          if (admin || !banSource(access, area, g)) setCooldown(draft, area, rank, g, null);
      }
      const game = mysteryGames.find((k) => k === target);
      if (!game && target !== "mystery") return "请输入「全部小游戏」或一款小游戏名称。";
      if (
        !setCooldown(
          draft,
          area,
          rank,
          game ?? "mystery",
          v.分钟 === undefined ? null : Number(v.分钟),
        )
      )
        return "无法设置，请检查区域限制及分钟数。";
      mark();
      const time =
        v.分钟 === undefined
          ? "使用默认时间"
          : Number(v.分钟) === 0
            ? "不限制"
            : Number(v.分钟) + " 分钟";
      return audit(
        "✅ 已将" + (target === "mystery" ? "小游戏" : v.游戏) + "冷却调整为" + time + "。",
      );
    }
    if (name === "发布面板" || name === "删除面板") {
      if (all) return "请指定单个区域。";
      if (name === "发布面板" && !gameOpen(access, area, "table")) return "请先开启网页桌游。";
      return audit(await table(user, id, area, name, entry));
    }
    const tables = tableGames.filter((g) => g !== "fh8" && enabled.includes(g));
    const games: GameKey[] = [...tables, ...mysteryGames];
    const items = games.filter(
      (g) =>
        name !== "普通设置" ||
        v.类别 === "全部" ||
        (mysteryGames.some((k) => k === g) ? v.类别 === "小游戏" : v.类别 === "桌游"),
    );
    const selected = new Set(v.选中?.split(",").filter(Boolean));
    if (
      !items.length ||
      v.选中 === undefined ||
      [...selected].some((g) => !items.some((k) => k === g))
    )
      return "请重新选择游戏。";
    const label = (keys: GameKey[]) => keys.map((g) => names[g]).join("、");
    if (name === "禁止" || name === "解除禁止") {
      if (!admin || !manager || !selected.size) return "请选择要调整的游戏。";
      const legacy = rules.excludedIds.includes(channel);
      if (legacy) {
        setBan(draft, area, "table", true);
        setBan(draft, area, "mystery", true);
      }
      const keys = items.filter((k) => selected.has(k));
      for (const k of keys) if (!setBan(draft, area, k, name === "禁止")) return "请核对区域。";
      mark();
      if (legacy && name === "解除禁止")
        await areas.manage(entry, "remove", channel, current, parent);
      const where = all ? "全服" : isThread ? "本区域" : "本区及下属帖子和子区";
      return audit(
        name === "禁止"
          ? "🔒 已禁止" + where + "使用" + label(keys) + "。"
          : "✅ 已解除" + where + "对" + label(keys) + "的限制。",
      );
    }
    if (name !== "普通设置" || all || (admin && isThread) || (!admin && !isThread))
      return "请使用对应区域的设置指令。";
    // 仅修改该面板实际展示过的选项。期间解除的禁令不能导致隐藏的普通勾选丢失。
    const offered = new Set(v.可选?.split(",") ?? items);
    const editable = items.filter((k) => offered.has(k) && !banSource(access, area, k));
    if (!editable.length || [...selected].some((g) => !editable.some((k) => k === g)))
      return "🔒 管理组已禁止所选游戏，请重新选择。";
    for (const key of editable)
      if (!setGameOpen(draft, area, rank, key, selected.has(key))) return "无法修改本区域。";
    // 先写精确的游戏范围，再开放新区域。未完成区域授权时网页仍不放行。
    const opened = editable.filter((g) => selected.has(g));
    const web = opened.some((g) => tables.some((k) => k === g));
    if (web && !admin && !postMember(entry, true)) return "请先取得本服玩家资格，再自助开启桌游。";
    const before = access.areas;
    mark();
    if (web && !area.tableAllowed) {
      try {
        if (admin) await areas.manage(entry, "allow", channel, current, parent, true);
        else if (!(await areas.post(entry, "open", current, parent, stop)).allowed) throw Error();
      } catch {
        access.areas = before;
        store.policy();
        return "未能开启桌游，请核对区域和玩家资格。";
      }
    }
    const group = v.类别 === "全部" ? "游戏" : v.类别;
    return audit(
      opened.length
        ? "✅ 已开放" + label(opened) + "。"
        : "✅ 已关闭" + (isThread ? "本帖" : "本区域") + "全部" + group + "。",
    );
  };
}

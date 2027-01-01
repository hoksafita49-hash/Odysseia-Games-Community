import { type AccessInput, accessArea } from "../access.js";
import { directRule } from "../area-directory.js";
import type { areaStore } from "../area-store.js";
import { isId } from "../config.js";
import { type Rest, record } from "../discord-rest.js";
import {
  cooldownMinutes,
  type GameKey,
  gameOpen,
  mysteryGames,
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
import { setTables, type tableControls } from "./table.js";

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
  release: (channel: string) => Promise<void>,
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
    const { actorId: user, guildId: guild } = entry;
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
      const page = serverFacts(state.book, "all");
      return `当前小游戏招募及对局 ${Object.keys(state.rooms).length} 场\n${page.description}\n${page.fields.map((f) => f.name + " · " + f.value).join("\n")}`;
    }
    if (name === "开放状态")
      return [
        `本区小游戏大类${gameOpen(access, area, "mystery") ? "已开" : "已关"}`,
        ...mysteryGames.map(
          (g) =>
            `${names[g]}　${gameOpen(access, area, g) ? "开" : "关"}　冷却 ${cooldownMinutes(access, area, g)} 分钟`,
        ),
        `已开放桌游：${
          tableGames
            .filter((g) => g !== "fh8" && enabled.includes(g) && gameOpen(access, area, g))
            .map((g) => names[g])
            .join("、") || "无"
        }`,
      ].join("\n");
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
    if (name === "冷却设置") {
      if (v.清除 === "全部" && target === "mystery" && !area.excluded) {
        for (const g of mysteryGames) setCooldown(access, area, rank, g, null);
      }
      const game = mysteryGames.find((k) => k === target);
      if (!game && target !== "mystery") return "请输入「全部小游戏」或一款小游戏名称。";
      if (
        !setCooldown(
          access,
          area,
          rank,
          game ?? "mystery",
          v.分钟 === undefined ? null : Number(v.分钟),
        )
      )
        return "无法设置，请检查区域限制及分钟数。";
      store.policy();
      return audit("冷却已保存。已开始的冷却保持原到期时间。");
    }
    if (name === "发布面板" || name === "删除面板") {
      if (all) return "请指定单个区域。";
      if (name === "发布面板" && !gameOpen(access, area, "table")) return "请先开启网页桌游。";
      return audit(await table(user, id, area, name, undefined, entry));
    }
    let web = false,
      mini = false;
    const reply: string[] = [];
    let specific: GameKey | undefined;
    if (
      name === "区域规则" &&
      admin &&
      manager &&
      !all &&
      (v.操作 === "排除" || v.操作 === "移除")
    ) {
      await areas.manage(entry, v.操作 === "排除" ? "exclude" : "remove", channel, current, parent);
      web = mini = true;
      reply.push(
        v.操作 === "排除"
          ? "本区及下属区域已排除。"
          : "已移除本级区域授权或排除，按现有开关与上级限制生效。",
      );
    } else if (name === "区域设置" && admin && manager) {
      if (area.excluded) return "请先解除当前或上级的区域排除。";
      // 父频道没有帖主。复用只对本级生效的开关保存仅当前频道设置，子级只继承 manager。
      const here = !isThread && !all && v.范围 === "本级";
      access.areas[channel] ??= {};
      const local = access.areas[channel];
      for (const group of ["table", "mystery"] as const) {
        const change = v[group];
        if (!change || !["默认", "开放", "禁止"].includes(change)) continue;
        const flag = change === "默认" ? null : change === "开放";
        if (group === "table") {
          web = true;
          if (!all) {
            if (flag === true)
              await areas.manage(
                entry,
                !here && record(current) && current.type === 15 ? "forum" : "allow",
                channel,
                current,
                parent,
                here,
              );
            else if (flag === null && ["allow", "forum"].includes(directRule(rules, channel)))
              await areas.manage(entry, "remove", channel, current, parent);
            // 禁止只收窄权限，不删除帖子原有的自助设置。
            else if (
              flag === false &&
              here &&
              (rules.forumIds?.includes(channel) || rules.textIds?.includes(channel))
            )
              await areas.manage(entry, "remove", channel, current, parent);
          }
        } else mini = true;
        if (!isThread && local.owner) delete local.owner[group];
        setGameOpen(access, area, "manager", group, here ? null : flag);
        if (here && flag !== null) {
          local.owner ??= {};
          local.owner[group] = flag;
        }
      }
      reply.push("区域设置已保存。");
    } else if (name === "批量单款") {
      const group = v.类别 === "桌游" ? "table" : "mystery";
      const items =
        group === "table"
          ? tableGames.filter((g) => g !== "fh8" && enabled.includes(g))
          : mysteryGames;
      const chosen = v.选中?.split(",") ?? [];
      let count = 0;
      for (const g of items) {
        const next = v.操作 === "继承" ? null : chosen.includes(g);
        if (
          rank === "owner" &&
          next !== null &&
          ((!gameOpen(access, { ...area, tableAllowed: true }, group) &&
            [channel, parentId, guild].some(
              (k) => k && access.areas[k]?.manager?.[group] === false,
            )) ||
            [channel, parentId, guild].some((k) => k && access.areas[k]?.manager?.[g] === false))
        )
          continue;
        if (setGameOpen(access, area, rank, g, next)) count++;
      }
      web = group === "table";
      mini = !web;
      reply.push(`已保存 ${count} 款游戏设置，管理限制仍优先。`);
    } else if (name === "单款设置") {
      if (!target || target === "mystery" || !["开启", "关闭", "继承"].includes(v.操作 ?? ""))
        return "请填写完整游戏名和开启、关闭或继承。";
      specific = target;
      if (!setGameOpen(access, area, rank, target, v.操作 === "继承" ? null : v.操作 === "开启"))
        return "本区受管理设置限制，未更改。";
      web = tableGames.some((k) => k === target);
      mini = !web;
      reply.push(
        `${names[target]}已保存。实际状态：${gameOpen(access, area, target) ? "开启" : "关闭，请核对大类和区域设置。"}`,
      );
    } else {
      if (
        !["网页桌游", "神秘小游戏", "两类全部"].includes(v.类别 ?? "") ||
        !["开启", "关闭", "继承", "解散招募"].includes(name)
      )
        return "请选择网页桌游、神秘小游戏或两类全部。";
      web = v.类别 !== "神秘小游戏";
      mini = v.类别 !== "网页桌游";
      if (name !== "解散招募") {
        const flag = name === "继承" ? null : name === "开启";
        if (web)
          reply.push(
            (await setTables(areas, store, entry, rank, area, flag, current, parent, stop)).text,
          );
        if (mini)
          reply.push(
            setGameOpen(access, area, rank, "mystery", flag)
              ? "小游戏设置已保存。"
              : "小游戏受管理设置限制，未更改。",
          );
      } else if (all) return "解散招募请指定一个实际位置。";
    }
    if (name !== "解散招募") store.policy();
    if (mini) {
      let count = 0;
      for (const [cid, r] of Object.entries(state.rooms)) {
        if (
          r.match ||
          r.result ||
          (!all && cid !== channel && (name === "解散招募" || r.parentId !== channel))
        )
          continue;
        if (
          name === "解散招募" ||
          !gameOpen(access, accessArea(await areas.read(), cid, r.parentId), r.game)
        ) {
          await release(cid);
          count++;
        }
      }
      if (count || name === "解散招募") reply.push(`已解散 ${count} 场小游戏招募。`);
    }
    if (
      web &&
      (name === "解散招募" ||
        name === "批量单款" ||
        name === "区域设置" ||
        name === "区域规则" ||
        name === "关闭" ||
        name === "继承" ||
        v.操作 === "关闭" ||
        v.操作 === "继承")
    )
      reply.push(
        await table(
          user,
          id,
          area,
          name === "解散招募" ? "解散招募" : "关闭",
          tableGames.find((g) => g === specific),
        ),
      );
    return audit(reply.filter(Boolean).join("\n"));
  };
}

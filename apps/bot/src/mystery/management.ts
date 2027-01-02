import type { AccessInput } from "../access.js";
import { describeArea } from "../area-directory.js";
import { isId } from "../config.js";
import { type Rest, record } from "../discord-rest.js";
import { mysteryGames } from "./access.js";
import { names, parseMystery } from "./commands.js";
import { type Interaction, privateMenu, start } from "./controls.js";
import { type Location, renderDesk } from "./desk-view.js";
import type { AreaStore, settings, Table } from "./settings.js";
import type { Store } from "./store.js";

const pages = new Map([
  ["设置", "area"],
  ["关闭", "ban"],
  ["开启", "unban"],
  ["查看", "status"],
]);

export function management(
  store: Store,
  areas: AreaStore,
  rest: Rest,
  configure: ReturnType<typeof settings>,
  table: Table,
  enabled: readonly string[],
) {
  const sessions = privateMenu(store.state.app);
  const guild = store.state.guild;
  async function fetchArea(id: string, actor: string): Promise<Location> {
    const guildId = guild;
    if (id === guildId) return { id, guildId, name: "全服", kind: "guild", owner: false };
    if (!isId(id)) throw Error("区域无效");
    const channel = await rest("GET", `/channels/${id}`);
    if (!record(channel) || channel.guild_id !== guildId || channel.id !== id)
      throw Error("区域无效");
    const parent =
      (channel.type === 11 || channel.type === 12) && isId(channel.parent_id)
        ? await rest("GET", `/channels/${channel.parent_id}`)
        : undefined;
    const area = describeArea(guildId, id, channel, parent);
    return {
      ...area,
      owner: !!area.parentId && channel.owner_id === actor,
      ...(record(parent) && typeof parent.name === "string" ? { parentName: parent.name } : {}),
    };
  }
  async function respond(
    ctx: Interaction,
    entry: AccessInput,
    manager: boolean,
    developer: boolean,
  ) {
    const { channel, actor, data, id } = ctx;
    const action = sessions.take(ctx);
    if (ctx.event.type !== 2 && !action) return "请重新打开设置。";
    const s = action?.menu ?? start(actor, channel, data.name !== "游戏设置");
    if (s.admin && !manager) return "仅管理组及开发者可操作。";
    if (!action) {
      if (data.name === "游戏管理") {
        const cmd = parseMystery(data);
        const page = cmd && pages.get(cmd.name);
        const target = cmd?.values.区域id;
        if (!page || !isId(target) || target === guild) return "请填写有效的区域 ID。";
        s.page = page;
        s.target = target;
        s.direct = true;
      } else if (data.name === "全服游戏管理") s.target = guild;
      else if (data.name !== "游戏设置") return "请重新打开设置。";
    }
    if (!s.admin && s.target !== channel) return "仅可管理当前帖子或子区。";
    const { key = "", values = [], text = "" } = action ?? {};
    const value = values[0] ?? "";
    const go = (page: string, target = s.target) => {
      s.page = page;
      s.target = target;
      s.offset = 0;
      delete s.pending;
    };
    let note = "";
    if (key === "back") {
      if (s.page === "minutes") go("split");
      else if (s.page === "split") go(!s.admin ? "owner" : s.direct ? "area" : "cool");
      else if (s.page === "panel") go("panels", guild);
      else if (s.page === "confirm") go("ban");
      else if (s.page === "params") go("developer");
      else if (s.target === guild && (s.page === "ban" || s.page === "unban")) go("limits");
      else go("home", guild);
    } else if (
      ["limits", "cool", "panels", "nick", "stats", "developer", "params", "ban", "unban"].includes(
        key,
      )
    )
      go(key);
    else if (key === "locate" || key === "bound") {
      const id = key === "bound" ? value : text;
      if (!isId(id) || id === guild) note = "请填写有效的区域 ID。";
      else go("panel", id);
    } else if (key === "prev" || key === "next")
      s.offset = Math.max(0, s.offset + (key === "prev" ? -1 : 1));
    if (!s.admin && (s.target !== channel || !["owner", "split", "minutes"].includes(s.page)))
      return "仅可管理当前帖子或子区。";
    if ((s.page === "developer" || s.page === "params") && !developer) return "仅开发者可操作。";
    const target = await fetchArea(s.target, actor).catch(() => null);
    if (!target) return "找不到区域或无权访问，请核对区域 ID。";
    if (s.direct && target.kind === "guild") return "请指定频道、论坛、帖子或子区。";
    if (s.page === "area" && target.kind !== "text" && target.kind !== "forum")
      return "设置仅接受文字频道或论坛 ID。帖主请在本帖使用 /游戏设置。";
    if (!s.admin && !target.owner) s.page = "status";
    const run = (name: string, args: Record<string, string> = {}) =>
      configure(entry, id, s.admin, manager, developer, name, {
        ...args,
        区域: s.target === guild ? "全服" : s.target,
      });
    const offered = (k: string) => s.actions.get(k)?.values ?? [];
    if (s.page === "area" || s.page === "owner") {
      if (["table", "mini", "all", "none"].includes(key)) {
        const selected = key === "all" ? [...offered("table"), ...offered("mini")] : values;
        note = await run("普通设置", {
          类别: key === "table" ? "桌游" : key === "mini" ? "小游戏" : "全部",
          选中: selected.join(","),
          可选: (key === "table"
            ? offered("table")
            : key === "mini"
              ? offered("mini")
              : [...offered("table"), ...offered("mini")]
          ).join(","),
        });
      }
    }
    if (s.page === "ban" || s.page === "unban" || s.page === "confirm") {
      const ban = s.page !== "unban";
      const all = [...offered("lockTable"), ...offered("lockMini")];
      const chosen =
        key === "confirmBan"
          ? s.pending
          : key === "allTable"
            ? offered("lockTable")
            : key === "allMini"
              ? offered("lockMini")
              : key === "allGames"
                ? all
                : values;
      if (chosen?.length) {
        if (
          ban &&
          target.kind === "guild" &&
          key !== "confirmBan" &&
          (chosen.length > 1 || key.startsWith("all"))
        ) {
          go("confirm");
          s.pending = chosen;
        } else {
          note = await run(ban ? "禁止" : "解除禁止", { 选中: chosen.join(",") });
          if (s.page === "confirm") go("ban");
        }
      }
    }
    if (["owner", "area", "minutes", "split", "cool"].includes(s.page) && key === "minutes") {
      if (value === "split") go("split");
      else {
        const n = text || value;
        const which = s.page === "minutes" ? s.cool : "mystery";
        if (n !== "default" && (!/^\d+$/.test(n) || Number(n) > 1440))
          note = "请输入 0～1440 间的整数分钟。";
        else {
          note = await run("冷却设置", {
            游戏: names[which],
            ...(n === "default" ? {} : { 分钟: n }),
            ...(which === "mystery" ? { 清除: "全部" } : {}),
          });
          if (s.page === "minutes") go("split");
        }
      }
    } else if (key === "chooseCool") {
      const g = mysteryGames.find((k) => k === value);
      if (g) {
        s.cool = g;
        go("minutes");
      }
    } else if (key === "parameter") s.param = value;
    else if (key === "value" && developer)
      note = /^\d+$/.test(text) ? await run("参数", { 项目: s.param, 数值: text }) : "请填写整数。";
    else if (key === "reset" && developer) note = await run("重置战绩", { 确认: text });
    else if (key === "addNick" || key === "delNick")
      note = await run("昵称库", { 操作: key === "addNick" ? "批量添加" : "批量删除", 昵称: text });
    else if (key === "publish" || key === "update" || key === "delete") {
      if (!manager || !s.admin || s.page !== "panel") return "仅管理组及开发者可以操作。";
      note = await run(key === "delete" ? "删除面板" : "发布面板");
    }
    return async () => {
      const rules = await areas.read();
      if (!s.guildName) {
        const info = await rest("GET", `/guilds/${guild}`).catch(() => null);
        s.guildName =
          record(info) && info.id === guild && typeof info.name === "string" ? info.name : guild;
      }
      const panels = s.page === "panels" ? await table.list?.() : undefined;
      const binding = s.page === "panel" ? await table.binding?.(s.target) : undefined;
      s.actions.clear();
      const body = renderDesk(s, id, store, rules, target, enabled, developer, note, {
        guildName: s.guildName,
        panels,
        binding,
      });
      if (s.actions.size) sessions.save(id, s);
      return body;
    };
  }
  return { ...sessions, respond };
}

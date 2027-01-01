import type { AccessInput } from "../access.js";
import { describeArea } from "../area-directory.js";
import { isId } from "../config.js";
import { type Rest, record } from "../discord-rest.js";
import { mysteryGames } from "./access.js";
import { names } from "./commands.js";
import { type Interaction, type Menu, privateMenu, start } from "./controls.js";
import { type Location, regions, renderDesk } from "./desk-view.js";
import type { AreaStore, settings, Table } from "./settings.js";
import type { Store } from "./store.js";

function address(text: string, guild: string) {
  if (isId(text) && text !== guild) return text;
  const match =
    /^https:\/\/(?:(?:canary|ptb)\.)?discord\.com\/channels\/(\d+)\/(\d+)(?:\/\d+)?\/?(?:\?[^\s]*)?$/.exec(
      text,
    );
  if (match?.[1] === guild && isId(match[2]) && match[2] !== guild) return match[2];
  return undefined;
}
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
  const cached = new Map<string, { until: number; area: Location }>();
  async function fetchArea(id: string, actor: string): Promise<Location> {
    if (id === guild) return { id, guildId: guild, name: "全服", kind: "guild", owner: false };
    if (!isId(id)) throw Error("区域无效");
    const channel = await rest("GET", "/channels/" + id);
    if (!record(channel) || channel.guild_id !== guild || channel.id !== id)
      throw Error("区域无效");
    const parent =
      (channel.type === 11 || channel.type === 12) && isId(channel.parent_id)
        ? await rest("GET", "/channels/" + channel.parent_id)
        : undefined;
    const dest = describeArea(guild, id, channel, parent);
    return { ...dest, owner: !!dest.parentId && channel.owner_id === actor };
  }
  async function directory(ids: string[], refresh: boolean) {
    const entries: (Location | string)[] = [];
    for (const id of ids) {
      const item = cached.get(id);
      if (!refresh && item && item.until > Date.now()) {
        entries.push(item.area);
        continue;
      }
      const area = await fetchArea(id, "").catch(() => null);
      if (area) cached.set(id, { area, until: Date.now() + 120000 });
      else cached.delete(id);
      entries.push(area ?? id);
    }
    return entries;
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
    const s: Menu = action?.menu ?? start(actor, channel, data.name === "游戏管理");
    if (s.admin && !manager) return "仅管理组及开发者可操作。";
    const { key = "", values = [], text = "" } = action ?? {};
    const value = values[0] ?? "";
    let note = "";
    const go = (page: string, targets = s.targets) => {
      s.page = page;
      s.offset = 0;
      s.targets = targets;
      s.scope = "";
      s.draft = {};
    };
    const section = s.admin ? "area" : "owner";
    const current = s.targets[0] ?? channel;
    const run = (name: string, args: Record<string, string> = {}, target = current) =>
      configure(entry, id, s.admin, manager, developer, name, { ...args, 区域: target });
    if (key === "back") {
      switch (s.page) {
        case "minutes":
          go("cool");
          break;
        case "dismiss":
        case "panels":
        case "games":
        case "cool":
        case "advanced":
          go(section);
          break;
        case "params":
          go("more", [channel]);
          break;
        default:
          go("home", [channel]);
      }
    } else if (["nick", "stats", "more", "directory"].includes(key)) go(key, [channel]);
    else if (key === "current" || key === "guild" || key === "globalGames")
      go(key === "globalGames" ? "games" : "area", [key === "current" ? channel : guild]);
    else if (key === "locate") {
      const dest = address(text, guild);
      if (dest) go("area", [dest]);
      else note = "请粘贴本服频道或帖子链接，或输入区域 ID。";
    } else if (key === "channels" || key === "listed") {
      if (values.length && values.every((v) => isId(v) && v !== guild)) go("area", values);
      else note = "请选择实际区域。";
    } else if (key === "filter") {
      s.filter = value;
      s.offset = 0;
    } else if (key === "prev" || key === "next")
      s.offset = Math.max(0, s.offset + (key === "prev" ? -1 : 1));
    else if (key === "here" || key === "children") s.scope = key;
    else if (/^(table|mystery)[012]$/.test(key))
      s.draft[key.startsWith("table") ? "table" : "mystery"] =
        ["默认", "开放", "禁止"][Number(key.at(-1))] ?? "默认";
    else if (["games", "cool", "panels", "params", "advanced", "dismiss"].includes(key)) go(key);
    else if (key === "tabTable" || key === "tabMini")
      s.group = key === "tabTable" ? "table" : "mystery";
    else if (key === "uniform" || key === "chooseCool") {
      s.cool = mysteryGames.find((k) => k === value) ?? "mystery";
      go("minutes");
    } else if (key === "parameter") s.param = value;
    else if (key === "value" && developer)
      note = /^\d+$/.test(text) ? await run("参数", { 项目: s.param, 数值: text }) : "请填写整数。";
    else if (key === "reset" && developer) note = await run("重置战绩", { 确认: text });
    else if (key === "addNick" || key === "delNick")
      note = await run("昵称库", { 操作: key === "addNick" ? "批量添加" : "批量删除", 昵称: text });
    else if (key === "publish" || key === "update" || key === "delete") {
      if (!manager || !s.admin) return "仅管理组及开发者可以操作。";
      note = await run(key === "delete" ? "删除面板" : "发布面板");
    } else if (key === "exclude" || key === "remove")
      note = await run("区域规则", { 操作: key === "exclude" ? "排除" : "移除" });
    else if (["disWeb", "disMini", "disAll"].includes(key))
      note = await run("解散招募", {
        类别: key === "disWeb" ? "网页桌游" : key === "disMini" ? "神秘小游戏" : "两类全部",
      });
    else if (key === "save" && s.admin) {
      const results = [];
      for (const dest of s.targets) {
        const scope = s.scope === "here" ? "本级" : "下属";
        results.push(
          (s.targets.length > 1 ? "<#" + dest + "> " : "") +
            (await run("区域设置", { ...s.draft, 范围: scope }, dest).catch(
              () => "未能确认保存，请刷新核对。",
            )),
        );
      }
      note = results.join("\n");
      s.draft = {};
    } else if (key === "toggle_table" || key === "toggle_mystery") {
      const group = key === "toggle_table" ? "table" : "mystery";
      const mode = action?.menu.actions.get(key)?.values?.[0];
      if (mode) note = await run(mode, { 类别: group === "table" ? "网页桌游" : "神秘小游戏" });
    } else if (
      key === "picked" ||
      key === "all" ||
      key === "none" ||
      (key === "restore" && s.page === "games")
    ) {
      note = await run("批量单款", {
        类别: s.group === "table" ? "桌游" : "小游戏",
        操作: key === "restore" ? "继承" : "选择",
        选中: (key === "all" ? (s.actions.get("picked")?.values ?? []) : values).join(","),
      });
    } else if (
      key === "minutes" ||
      key === "custom" ||
      (key === "restore" && ["cool", "minutes"].includes(s.page))
    ) {
      const n = key === "custom" ? text : value;
      const which = s.page === "cool" ? "mystery" : s.cool;
      if (key !== "restore" && (!/^\d+$/.test(n) || Number(n) > 1440))
        note = "请输入 0～1440 间的整数分钟。";
      else {
        note = await run("冷却设置", {
          游戏: names[which],
          ...(key === "restore" ? {} : { 分钟: n }),
          ...(which === "mystery" ? { 清除: "全部" } : {}),
        });
        go("cool");
      }
    } else if (key === "restore" && !s.admin) {
      note = await run("继承", { 类别: "两类全部" });
    }
    if (
      !s.admin &&
      (s.targets.length !== 1 ||
        s.targets[0] !== channel ||
        !["owner", "games", "cool", "minutes", "dismiss"].includes(s.page))
    )
      return "无权管理其他区域。";
    // 读取频道名称和分页不占用对局写入队列。
    return async () => {
      const rules = await areas.read();
      const targets: Location[] = [];
      for (const dest of s.targets) {
        const a = await fetchArea(dest, actor).catch(() => null);
        if (!a) return "未能读取所选区域，请核对本服区域或访问权限后重新打开。";
        targets.push(a);
      }
      if (s.page === "area" && !s.scope) {
        const propagate = s.targets.some(
          (t) =>
            rules.textIds?.includes(t) ||
            rules.forumIds?.includes(t) ||
            Object.keys(store.access.areas[t]?.manager ?? {}).length,
        );
        s.scope = propagate ? "children" : "here";
      }
      const dir =
        s.page === "directory"
          ? await directory(regions(rules, store.access), key === "refresh")
          : s.page === "home"
            ? await directory(
                regions(rules, store.access).filter(
                  (id) => store.access.areas[id]?.owner?.mystery !== undefined,
                ),
                key === "refresh",
              )
            : [];
      const binding = s.page === "panels" && s.admin ? await table.binding?.(current) : undefined;
      s.actions.clear();
      const body = renderDesk(s, id, store, rules, targets, enabled, developer, note, dir, binding);
      sessions.save(id, s);
      return body;
    };
  }
  return { ...sessions, respond };
}

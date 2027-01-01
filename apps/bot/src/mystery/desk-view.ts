import { type AreaRules, accessArea, authorizedIds } from "../access.js";
import { type Area, directRule } from "../area-directory.js";
import {
  type AccessArea,
  cooldownMinutes,
  type GameAccess,
  type GameKey,
  gameOpen,
  type MysteryGame,
  mysteryGames,
  tableGames,
} from "./access.js";
import { names } from "./commands.js";
import { controls, type Group, type Menu } from "./controls.js";
import { parameterChoices, showParameters } from "./parameters.js";
import { serverFacts } from "./records-cards.js";
import type { Store } from "./store.js";
import { palette } from "./visual.js";
export type Location = Omit<Area, "kind"> & { kind: Area["kind"] | "guild"; owner: boolean };
export const groups = { table: "🎴 桌游", mystery: "🎲 神秘小游戏" };
const label = (s: string) =>
  Array.from(s.replace(/[\p{Cc}\p{Cf}<>@*_|~[\]:#\\`]/gu, " "))
    .slice(0, 45)
    .join("")
    .trim() || "未命名";
const link = (a: Location) =>
  a.kind === "guild"
    ? "🌐 全服默认"
    : `[# ${label(a.name)}](https://discord.com/channels/${a.guildId}/${a.id})`;
const mark = (on: boolean) => (on ? "🟢" : "⚪");
const time = (n: number) => (n ? n + " 分钟" : "无限制");
const kindNames = {
  text: "文字频道",
  forum: "论坛",
  post: "论坛帖子",
  thread: "普通子区",
  guild: "全服",
};
const modes = ["默认", "开放", "禁止"];
const keys = (group: Group) =>
  group === "table" ? tableGames.filter((k) => k !== "fh8") : mysteryGames;
export function regions(r: AreaRules, a: GameAccess) {
  return [
    ...new Set([
      ...authorizedIds(r),
      ...r.excludedIds,
      ...Object.keys(a.areas).filter(
        (id) =>
          id !== r.guildId && Object.values(a.areas[id] ?? {}).some((s) => Object.keys(s).length),
      ),
    ]),
  ];
}
function classify(r: AreaRules, access: GameAccess, id: string, location?: Location) {
  const local = access.areas[id],
    rule = directRule(r, id);
  const own = rule === "owner" || (!!location?.parentId && local?.owner?.mystery === true);
  const locked =
    rule === "exclude" ||
    Object.values(local?.manager ?? {}).includes(false) ||
    local?.owner?.table === false ||
    (!!location && !location.parentId && local?.owner?.mystery === false);
  const active =
    rule !== "exclude" &&
    ((rule !== "unset" && local?.manager?.table !== false) ||
      local?.manager?.mystery === true ||
      (local?.owner?.mystery === true && local.manager?.mystery !== false));
  return { own, locked, active };
}
function policy(a: Location, r: AreaRules, access: GameAccess) {
  const local = access.areas[a.id],
    parent = a.parentId ? access.areas[a.parentId]?.manager : undefined,
    global = access.areas[r.guildId]?.manager;
  const area = accessArea(r, a.id, a.parentId);
  const base = directRule(r, a.id);
  const parentChannel = a.kind === "forum" || a.kind === "text";
  const current = (g: Group) => {
    const explicit = local?.manager?.[g] ?? (parentChannel ? local?.owner?.[g] : undefined);
    if (explicit !== undefined) return explicit ? "开放" : "禁止";
    return g === "table" && (base === "allow" || base === "forum") ? "开放" : "默认";
  };
  const control = (g: Group, k: GameKey | Group = g) => {
    const ids = k === "fh5" ? (["fh5", "fh8"] as const) : [k];
    const ban = (s: typeof parent) => s?.[g] === false || ids.some((x) => s?.[x] === false);
    const inherited =
      (a.parentId && r.excludedIds.includes(a.parentId)) ||
      ban(parent) ||
      (a.id !== r.guildId && ban(global));
    const locked =
      area.excluded || inherited || ban(local?.manager) || (parentChannel && ban(local?.owner));
    const fixed =
      locked ||
      ids.some((x) => local?.manager?.[x] !== undefined) ||
      (k === "table" &&
        (base === "allow" ||
          (!!a.parentId && (r.forumIds?.includes(a.parentId) || r.textIds?.includes(a.parentId)))));
    const open = gameOpen(access, area, k);
    const checked = ids.every(
      (x) => local?.manager?.[x] ?? local?.owner?.[x] ?? parent?.[x] ?? global?.[x] ?? true,
    );
    const source = inherited
      ? "上级区域限制"
      : area.excluded
        ? "管理组排除"
        : locked
          ? "管理组禁止"
          : local?.manager?.[k] !== undefined
            ? "管理组直接设置"
            : local?.owner?.[k] !== undefined
              ? parentChannel
                ? "管理组仅本级"
                : "帖主设置"
              : k === "table" && base === "owner"
                ? "帖主自行开启"
                : k === "table" && base !== "unset"
                  ? "管理组直接开放"
                  : parent?.[k] !== undefined || (k === "table" && a.parentId && area.tableAllowed)
                    ? "继承父级"
                    : "服务器默认";
    return { locked, fixed, open, checked, source };
  };
  const summary = (g: Group, enabled: readonly string[]) => {
    const list = keys(g);
    const count = list.filter(
      (k) => (g !== "table" || enabled.includes(k)) && control(g, k).open,
    ).length;
    const { locked, open, source } = control(g);
    return `${locked ? "🔒" : mark(open)} ${open ? "已开启" : "已关闭"}　**${count}/${list.length}** 款\n${source}`;
  };
  return { area, current, control, summary };
}
function cooling(access: GameAccess, area: AccessArea, k?: MysteryGame) {
  for (const [id, source] of [
    [area.channelId, "本级自定义"],
    [area.parentId, "继承父级"],
    [area.guildId, "服务器默认"],
  ] as const) {
    if (!id) continue;
    const m = access.areas[id]?.minutes;
    const n = (k ? m?.[k] : undefined) ?? m?.mystery;
    if (n !== undefined) return time(k ? cooldownMinutes(access, area, k) : n) + " · " + source;
  }
  return "15 分钟 · 服务器默认";
}
export function renderDesk(
  s: Menu,
  id: string,
  store: Store,
  r: AreaRules,
  targets: Location[],
  enabled: readonly string[],
  developer: boolean,
  note: string,
  dir: (Location | string)[] = [],
  binding?: string,
) {
  const { state, access } = store;
  const { row, button: b, select, channels, rows } = controls(s, id);
  const fields: { name: string; value: string; inline: boolean }[] = [];
  const field = (name: string, value: string, inline = false) =>
    fields.push({ name, value, inline });
  let title = "",
    description = "",
    color: number = palette.info;
  const back = b("back", "↩ 返回");
  const a = targets[0];
  if (!a) throw Error("区域不可用");
  const { control, area, current, summary } = policy(a, r, access);
  const edit = s.admin || a.owner;
  const more = targets.length > 1;
  const where = targets.map(link).join(" · ");
  const group = s.group;
  const page = s.page;
  const games = b("games", "🎮 单款管理");
  const cool = b("cool", "⏳ 冷却设置");
  const region = b("current", "📍 当前区域");
  const restore = b("restore", "↻ 恢复默认");
  const commands = b("panels", "📋 面板管理");
  const jump = (pages: number) =>
    row(
      b("prev", "◀ 上一页", 2, s.offset === 0),
      b("next", "下一页 ▶", 2, s.offset + 1 >= pages),
      back,
    );

  const rooms = Object.values(state.rooms).filter((x) => !x.result && !x.match?.done);
  const playing = rooms.filter((x) => x.match).length;
  const status = `招募 **${rooms.length - playing}** 场　进行中 **${playing}** 场　参与 **${new Set(rooms.flatMap((x) => x.players)).size}** 人`;
  if (page === "home") {
    title = "🛠️ Odysseia Games 管理中心";
    color = palette.invite;
    const defaults = access.areas[r.guildId]?.manager;
    const indexed = new Map(
      dir.filter((t): t is Location => typeof t !== "string").map((t) => [t.id, t]),
    );
    const count = regions(r, access).map((x) => classify(r, access, x, indexed.get(x)));
    field(
      "🌐 服务器默认设置",
      `🎴 桌游　${defaults?.table === false ? "全服禁止" : "按区域授权，默认关闭"}\n🎲 神秘小游戏　${defaults?.mystery === true ? "开放" : defaults?.mystery === false ? "禁止" : "默认关闭"}\n👤 帖主自助　未禁止的范围内可开启\n⏳ 默认冷却　${time(access.areas[r.guildId]?.minutes?.mystery ?? 15)}`,
    );
    field(
      "🗂️ 区域配置 · 按本级记录",
      `🟢 开放 ${count.filter((x) => x.active).length}　🔒 有限制 ${count.filter((x) => x.locked).length}　👤 自助 ${count.filter((x) => x.own).length}`,
    );
    field("📊 小游戏实时概况", status);
    row(b("guild", "🌐 全服设置"), region);
    row(b("directory", "🗂️ 区域管理", 1), b("globalGames", "🎮 游戏管理"));
    row(b("nick", "📝 昵称库"), b("stats", "📊 运行统计"));
    row(b("more", "⚙️ 更多管理"), b("refresh", "↻ 刷新"));
  } else if (page === "owner" || page === "area") {
    const owner = page === "owner";
    title = owner ? "⚙️ 游戏设置" : "📍 区域设置";
    description = where;
    if (more) description += "\n只批量保存你点选的项目。";
    if (a.kind === "guild") description += "\n桌游仍须区域授权，全服开放只解除大类限制。";
    for (const dest of targets) {
      const p = policy(dest, r, access);
      for (const g of ["table", "mystery"] as const)
        field((more ? label(dest.name) + " · " : "") + groups[g], p.summary(g, enabled), true);
    }
    if (owner) {
      field(
        "⏳ 小游戏冷却",
        cooling(access, area) +
          (mysteryGames.some((k) => access.areas[a.id]?.minutes?.[k] !== undefined)
            ? " · 含单款设置"
            : ""),
      );
      if (!edit) description += "\n仅查看 • 由本帖或子区创建者设置。";
      if (edit) {
        const toggle = (g: Group) => {
          const x = control(g);
          const item = b(
            "toggle_" + g,
            (x.fixed ? "🔒 " : x.open ? "关闭" : "开启") + (g === "table" ? "桌游" : "小游戏"),
            x.open ? 2 : 3,
            !!x.fixed,
          );
          const act = s.actions.get("toggle_" + g);
          if (act) act.values = [x.open ? "关闭" : "开启"];
          return item;
        };
        row(toggle("table"), toggle("mystery"));
      }
      row(games, cool);
      if (edit && !area.excluded) row(restore, b("dismiss", "解散招募"));
    } else {
      for (const g of ["table", "mystery"] as const) {
        const choice = s.draft[g] ?? (more ? "" : current(g));
        row(
          ...modes.map((m, i) =>
            b(g + i, (g === "table" ? "🎴" : "🎲") + m, m === choice ? [1, 3, 4][i] : 2),
          ),
        );
      }
      if (targets.some((t) => ["forum", "text"].includes(t.kind)))
        row(
          b("here", "仅当前区域", s.scope === "here" ? 1 : 2),
          b("children", "包含下属帖子", s.scope === "children" ? 1 : 2),
        );
      if (!more) row(games, cool, a.kind !== "guild" && commands);
      row(
        b("save", "💾 保存设置", 3, !Object.keys(s.draft).length),
        !more && a.kind !== "guild" && b("advanced", "区域操作"),
        back,
      );
      description += "\n🎴 桌游　🎲 小游戏　·　下方高亮为待保存选择，上方为实际状态。";
    }
  } else if (page === "games") {
    title = "🎮 单款游戏管理";
    const cat = control(group);
    description =
      where +
      "\n" +
      groups[group] +
      "　" +
      summary(group, enabled) +
      (cat.open ? "" : "\n大类关闭期间保留单款选择。");
    const options = [];
    for (const k of keys(group)) {
      const x = control(group, k);
      const unavailable = group === "table" && !enabled.includes(k);
      const locked = unavailable || (!s.admin && x.fixed);
      const text = unavailable
        ? "未接入"
        : x.locked
          ? "🔒 " + x.source
          : !cat.open
            ? "大类已关 · " + (x.checked ? "已选" : "未选")
            : x.source;
      description +=
        "\n" + (x.locked ? "🔒" : mark(x.open && !unavailable)) + "　" + names[k] + "　·　" + text;
      if (!locked) options.push({ label: names[k], value: k, default: x.checked });
    }
    row(
      b("tabTable", groups.table, group === "table" ? 1 : 2),
      b("tabMini", groups.mystery, group === "mystery" ? 1 : 2),
    );
    if (edit && !area.excluded) {
      select("picked", "选择开放的游戏，可多选", options, true);
      row(
        b("all", "全部开启", 3, !options.length),
        b("none", "全部关闭", 2, !options.length),
        restore,
      );
    }
    row(back);
  } else if (page === "cool" || page === "minutes") {
    title = "⏳ 小游戏冷却设置";
    description = where + "\n统一冷却　" + cooling(access, area);
    for (const k of mysteryGames)
      description += "\n" + names[k] + "　**" + cooling(access, area, k) + "**";
    field("发起冷却", "仅限发起人，同款全服共享。已生效的冷却保持原到期时间。");
    if (edit && !area.excluded) {
      select(
        "chooseCool",
        "单独修改",
        mysteryGames.map((value) => ({ value, label: names[value] })),
      );
      if (page === "minutes") {
        select(
          "minutes",
          "修改 " + names[s.cool],
          [0, 5, 10, 15, 30, 60].map((n) => ({ label: time(n), value: String(n) })),
        );
        row(
          b("custom", "自定义分钟", 1, false, {
            title: "修改" + names[s.cool],
            label: "0～1440 分钟，0 表示无限制",
            max: 4,
          }),
          restore,
        );
      } else row(b("uniform", "统一修改", 1), restore);
    }
    row(back);
  } else if (page === "panels") {
    title = "📋 桌游常驻面板";
    description =
      where +
      "\n" +
      (binding
        ? `[查看已绑定面板](https://discord.com/channels/${r.guildId}/${a.id}/${binding})`
        : "当前没有绑定面板。");
    row(
      b("publish", "发布面板", 3, !!binding || !control("table").open || a.kind === "forum"),
      b("update", "刷新面板", 1, !binding || !control("table").open),
      b("delete", "删除面板", 4, !binding),
      back,
    );
  } else if (page === "advanced") {
    title = "🧭 区域操作";
    description =
      where +
      "\n排除同时限制两类游戏及下属帖子。移除会撤销本级区域授权或排除，保留单款设置。\n解散只影响未开始的招募。";
    row(b("exclude", "排除本区", 4), b("remove", "移除区域规则"));
    row(b("dismiss", "解散招募"), back);
  } else if (page === "dismiss") {
    title = "📣 解散尚未开局的招募";
    description = where + "\n进行中对局不受影响。";
    row(b("disWeb", "桌游"), b("disMini", "小游戏"), b("disAll", "两类全部"), back);
  } else if (page === "directory") {
    title = "🗂️ 区域管理";
    const filters = [
      "全部",
      "已开放",
      "有限制",
      "帖主自助",
      "文字频道",
      "论坛",
      "论坛帖子",
      "普通子区",
      "无法访问",
    ];
    const shown = dir.filter((t) => {
      if (s.filter === "全部") return true;
      if (typeof t === "string") return s.filter === "无法访问";
      const c = classify(r, access, t.id, t);
      return (
        s.filter === kindNames[t.kind] ||
        s.filter === (c.active ? "已开放" : "") ||
        s.filter === (c.locked ? "有限制" : "") ||
        s.filter === (c.own ? "帖主自助" : "")
      );
    });
    const pages = Math.max(1, Math.ceil(shown.length / 6));
    s.offset = Math.min(pages - 1, s.offset);
    const window = shown.slice(s.offset * 6, s.offset * 6 + 6);
    description = `${s.filter}　·　${shown.length} 处　·　${s.offset + 1} / ${pages}\n`;
    const options = [];
    for (const t of window) {
      if (typeof t === "string") {
        description += "\n⚠️ 无法访问 · 尾号 " + t.slice(-5);
        continue;
      }
      const p = policy(t, r, access);
      const flags = (["table", "mystery"] as const)
        .map(
          (g) => groups[g].split(" ")[0] + (p.control(g).locked ? "🔒" : mark(p.control(g).open)),
        )
        .join(" ");
      description +=
        "\n" +
        flags +
        "　" +
        link(t) +
        " · " +
        kindNames[t.kind] +
        (classify(r, access, t.id, t).own ? " · 👤 自助" : "");
      options.push({ label: label(t.name) + " · " + kindNames[t.kind], value: t.id });
    }
    if (!window.length) description += "\n没有符合条件的区域。";
    channels();
    select("listed", "管理本页区域，可多选", options, true);
    select(
      "filter",
      "按状态或类型筛选",
      filters.map((value) => ({ label: value, value, default: s.filter === value })),
    );
    row(
      region,
      b("locate", "链接或 ID", 1, false, {
        title: "管理指定区域",
        label: "本服帖子链接或区域 ID",
        max: 200,
      }),
      b("refresh", "↻ 刷新"),
    );
    jump(pages);
  } else if (page === "nick") {
    title = "📝 随机昵称库";
    const pages = Math.max(1, Math.ceil(state.names.length / 15));
    s.offset = Math.min(s.offset, pages - 1);
    description =
      `共 **${state.names.length}** 个昵称　·　${s.offset + 1} / ${pages}\n\n` +
      (state.names
        .slice(s.offset * 15, s.offset * 15 + 15)
        .map((labelSafe) => label(labelSafe))
        .join("　·　") || "暂无昵称。");
    row(
      ...["添加", "删除"].map((action, i) =>
        b(i ? "delNick" : "addNick", action + "昵称", i ? 4 : 3, false, {
          title: action + "昵称",
          label: "支持批量操作，用逗号或换行分隔",
          max: 1500,
          multi: true,
        }),
      ),
    );
    jump(pages);
  } else if (page === "more") {
    title = "⚙️ 更多管理";
    description = "选择目标区域管理招募、常驻面板或排除规则。";
    row(region, b("directory", "🗂️ 区域管理"), commands);
    if (developer)
      row(
        b("params", "调整参数"),
        b("reset", "重置战绩", 4, false, {
          title: "重置多人战绩及称号",
          label: "此操作不可撤销。输入 确认重置全服战绩",
          max: 20,
        }),
      );
    row(back);
  } else if (page === "params") {
    title = "🧰 开发者设置";
    description = showParameters(state.parameters);
    select(
      "parameter",
      "选择要修改的参数",
      parameterChoices.map((p) => ({
        value: p.value,
        label: p.name,
        default: p.value === s.param,
      })),
    );
    if (s.param)
      row(
        b("value", "修改数值", 1, false, {
          title: "修改参数",
          label: parameterChoices.find((p) => p.value === s.param)?.name ?? "请输入整数",
          max: 4,
        }),
      );
    row(back);
  } else {
    title = "📊 小游戏运行统计";
    const stats = serverFacts(state.book, "all");
    field("全服历史", stats.description);
    for (const row of stats.fields) field(row.name, row.value);
    description =
      status +
      "\n待恢复昵称 **" +
      Object.keys(state.locks).length +
      "** 人　·　有战绩 **" +
      Object.keys(state.book.players).length +
      "** 人\n游戏明细见 /神秘小游戏 统计。";
    row(
      b("refresh", "刷新"),
      { type: 2, style: 2, label: "桌游运行概况", custom_id: "og:area:2:overview" },
      back,
    );
  }
  // 只接受本页实际呈现的组件。
  const allowed = new Set(
    rows.flatMap((r) => r.components.map((c) => (c as { custom_id: string }).custom_id)),
  );
  for (const key of s.actions.keys())
    if (!allowed.has("ma:" + id + ":" + key)) s.actions.delete(key);
  return {
    content: "",
    embeds: [
      {
        title,
        color,
        description: description || undefined,
        fields,
        ...(note ? { footer: { text: note.slice(0, 500) } } : {}),
      },
    ],
    components: rows,
  };
}

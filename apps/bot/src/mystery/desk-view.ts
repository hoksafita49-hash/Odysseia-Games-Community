import { type AreaRules, accessArea } from "../access.js";
import type { Area } from "../area-directory.js";
import {
  banSource,
  cooldownMinutes,
  type GameKey,
  gameOpen,
  localBan,
  mysteryGames,
  tableGames,
} from "./access.js";
import { names } from "./commands.js";
import { controls, type Menu } from "./controls.js";
import { parameterChoices, showParameters } from "./parameters.js";
import { serverFacts } from "./records-cards.js";
import type { Store } from "./store.js";
import { palette } from "./visual.js";

export type Location = Omit<Area, "kind"> & {
  kind: Area["kind"] | "guild";
  owner: boolean;
  parentName?: string;
};
const label = (s: string) =>
  Array.from(s.replace(/[\p{Cc}\p{Cf}<>@*_|~[\]:#\\`]/gu, " "))
    .slice(0, 45)
    .join("")
    .trim() || "未命名";
const time = (n: number) => (n ? `${n} 分钟` : "不限制");
const kindNames = { text: "频道", forum: "论坛", thread: "子区", post: "帖子", guild: "全服" };
const options = (list: readonly GameKey[]) => list.map((value) => ({ label: names[value], value }));
const labels = (list: readonly GameKey[]) => list.map((g) => names[g]).join("、");

export function renderDesk(
  s: Menu,
  id: string,
  store: Store,
  r: AreaRules,
  a: Location,
  enabled: readonly string[],
  developer: boolean,
  note: string,
  info: { guildName?: string; panels?: string[] | undefined; binding?: string | undefined } = {},
) {
  const { state, access } = store;
  const { row, button: b, select, rows } = controls(s, id);
  const fields: { name: string; value: string }[] = [];
  const field = (name: string, value: string) => fields.push({ name, value });
  const page = s.page;
  const guild = a.kind === "guild";
  const scope = kindNames[a.kind];
  const area = accessArea(r, a.id, a.parentId);
  const tables = tableGames.filter((g) => g !== "fh8" && enabled.includes(g));
  const all: GameKey[] = [...tables, ...mysteryGames];
  const source = (g: GameKey) => banSource(access, area, g);
  const blocked = (g: GameKey) => r.excludedIds.includes(a.id) || localBan(access, a.id, g);
  const open = (g: GameKey) => gameOpen(access, area, g);
  const unified =
    access.areas[a.id]?.minutes?.mystery ?? access.areas[r.guildId]?.minutes?.mystery ?? 15;
  const cooling = (g: (typeof mysteryGames)[number]) => cooldownMinutes(access, area, g);
  const split = mysteryGames.filter((g) => cooling(g) !== unified);
  const coolText = time(unified) + (split.length ? " · 含单款设置" : "");
  let title = "",
    color: number = palette.info;
  let description =
    "🏠 " +
    label(info.guildName ?? r.guildId) +
    (guild ? "" : ` · ${a.kind === "text" ? "#" : ""}${label(a.name)} (${scope})`);
  const back = () => b("back", "↩ 返回");
  const jump = (pages: number) =>
    row(
      pages > 1 && b("prev", "◀ 上一页", 2, !s.offset),
      pages > 1 && b("next", "下一页 ▶", 2, s.offset + 1 >= pages),
      back(),
    );
  function minutes(single = false) {
    const n = single && s.cool !== "mystery" ? cooling(s.cool) : unified;
    const presets = [0, 5, 10, 15, 30, 60].map((m) => ({ label: time(m), value: String(m) }));
    presets.push({ label: "自定义时间", value: "custom" });
    if (single) presets.push({ label: "使用统一时间", value: "default" });
    else presets.push({ label: "分游戏设置", value: "split" });
    select("minutes", `⏳ ${single ? names[s.cool] : "小游戏冷却"} · ${time(n)}`, presets, false, {
      title: `设置${single ? names[s.cool] : "小游戏"}冷却`,
      label: "0～1440 整数分钟，0 表示不限制",
      max: 4,
    });
  }
  function explain() {
    const sources = new Set(all.map(source));
    for (const location of sources) {
      if (!location) continue;
      const reason =
        location === r.guildId
          ? "全服"
          : location === a.parentId
            ? a.parentName
              ? label(a.parentName)
              : a.kind === "post"
                ? "所属论坛"
                : "所属频道"
            : "管理组";
      const list = all.filter((g) => source(g) === location);
      const what =
        list.length === all.length
          ? "全部游戏"
          : list.length === tables.length && tables.every((g) => list.includes(g))
            ? "全部桌游"
            : list.length === mysteryGames.length && mysteryGames.every((g) => list.includes(g))
              ? "全部神秘小游戏"
              : labels(list);
      description += `\n🔒 ${reason}已禁止使用${what}。`;
    }
  }
  if (page === "home") {
    title = "👑 全服游戏管理";
    color = palette.gold;
    description += `\n已禁止 ${all.filter(blocked).length} 款游戏　·　默认冷却 ${coolText}`;
    row(b("limits", "🚫 全服游戏限制"), b("cool", "⏳ 默认冷却"));
    row(b("panels", "📋 常驻面板"), b("nick", "📝 昵称管理"));
    row(b("stats", "📊 运行统计"), developer && b("developer", "⚙️ 开发者设置"));
  } else if (page === "limits") {
    title = "🚫 全服游戏限制";
    description += `\n当前禁止　${labels(all.filter(blocked)) || "无"}`;
    row(
      b("ban", "禁止游玩", 4, all.every(blocked)),
      b("unban", "解除禁止", 3, !all.some(blocked)),
      back(),
    );
  } else if (page === "confirm") {
    title = "🔴 确认全服禁止";
    color = palette.hit;
    description += `\n本服所有区域将禁止使用${labels(all.filter((g) => s.pending?.includes(g)))}。`;
    row(b("confirmBan", "确认禁止", 4), back());
  } else if (page === "ban" || page === "unban") {
    const ban = page === "ban";
    const verb = ban ? "禁止" : "解除禁止";
    title = ban ? "🔴 禁止游玩" : "🟢 解除禁止";
    color = ban ? palette.hit : palette.success;
    const available = (g: GameKey) => blocked(g) !== ban;
    const web = tables.filter(available),
      mini = mysteryGames.filter(available);
    if (!web.length && !mini.length)
      description += `\n${ban ? "已禁止全部游戏。" : guild ? "全服暂无游戏限制" : "该区域暂无游戏限制"}`;
    else {
      if (ban)
        description +=
          "\n" +
          (guild
            ? "适用于本服所有区域。"
            : a.parentId
              ? `仅限制当前${scope}。`
              : `同时限制本${scope}及下属帖子和子区。`);
      else description += "\n解除后按各区域原有设置开放。";
      select("lockTable", `🎴 选择${verb}的桌游`, options(web), true);
      select("lockMini", `🎲 选择${verb}的小游戏`, options(mini), true);
      if (ban)
        row(
          !!web.length && b("allTable", "禁止全部桌游", 4),
          !!mini.length && b("allMini", "禁止全部小游戏", 4),
        );
      row(b("allGames", ban ? "禁止全部游戏" : "解除全部限制", ban ? 4 : 3));
    }
    if (guild) row(back());
  } else if (page === "status") {
    title = "📋 游戏开放情况";
    if (!s.admin) description += "　·　仅查看";
    if (!all.some(open) && !all.some(source)) description += "\n本区域尚未开放任何游戏。";
    explain();
    for (const [heading, list] of [
      ["🎴 多人桌游", tables],
      ["🎲 神秘小游戏", mysteryGames],
    ] as const) {
      const count = list.filter(open).length;
      field(
        `${heading}　${count}/${list.length}`,
        !count && !list.some(source)
          ? "暂未开放"
          : list.map((g) => `${source(g) ? "🔒" : open(g) ? "🟢" : "⚪"} ${names[g]}`).join("\n"),
      );
    }
    field(
      "⏳ 小游戏冷却",
      [`默认 ${time(unified)}`, ...split.map((k) => `${names[k]} ${time(cooling(k))}`)].join("\n"),
    );
  } else if (page === "area" || page === "owner") {
    title =
      page === "area" ? "⚙️ 游戏管理" : a.kind === "post" ? "🎮 本帖游戏设置" : "🎮 本子区游戏设置";
    if (all.every(source)) description += "\n🔒 管理组已禁止本区域使用游戏功能。";
    else {
      const choice = (key: string, heading: string, list: readonly GameKey[]) => {
        const chosen = list.filter(open);
        description +=
          "\n\n**" +
          heading +
          "　" +
          chosen.length +
          "/" +
          list.length +
          "**\n" +
          (labels(chosen) || "暂未开放");
        select(
          key,
          `选择开放的${key === "table" ? "桌游" : "小游戏"}`,
          options(list.filter((g) => !source(g))).map((o) => ({ ...o, default: open(o.value) })),
          true,
        );
      };
      choice("table", "🎴 多人桌游", tables);
      choice("mini", "🎲 神秘小游戏", mysteryGames);
      if (mysteryGames.some((g) => !source(g))) {
        description += `\n\n⏳ 小游戏冷却　${coolText}`;
        minutes();
      }
      row(b("all", "全部开启", 3), b("none", "全部关闭"));
      explain();
      if (!note) note = `选择后自动保存，仅影响当前${scope}。`;
    }
  } else if (page === "cool" || page === "minutes" || page === "split") {
    title = page === "cool" ? "⏳ 默认冷却" : "⏳ 分游戏设置";
    description += `\n统一冷却　${time(unified)}\n`;
    const games = mysteryGames.filter((g) => guild || !source(g));
    for (const g of games) description += `\n${names[g]}　**${time(cooling(g))}**`;
    if (page === "split") select("chooseCool", "选择小游戏", options(games));
    else if (page !== "minutes" || games.some((g) => g === s.cool)) minutes(page === "minutes");
    row(back());
    if (!note) note = "仅限制发起人。已有冷却继续按原时间执行。";
  } else if (page === "panels") {
    title = "📋 桌游常驻面板";
    const list = info.panels ?? [];
    const pages = Math.max(1, Math.ceil(list.length / 8));
    s.offset = Math.min(s.offset, pages - 1);
    description += `\n已绑定 ${list.length} 处　·　${s.offset + 1} / ${pages}`;
    const shown = list.slice(8 * s.offset, 8 * s.offset + 8);
    for (const [i, key] of shown.entries()) description += `\n${i + 1}　<#${key}>`;
    select(
      "bound",
      "查看、刷新或删除原面板",
      shown.map((value, i) => ({ label: `${i + 1} · 区域 ${value}`, value })),
    );
    row(
      b("locate", "指定区域发布", 1, false, {
        title: "桌游常驻面板",
        label: "本服频道、帖子或子区 ID",
        max: 20,
      }),
    );
    jump(pages);
  } else if (page === "panel") {
    title = "📋 桌游常驻面板";
    description += info.binding
      ? "\n[查看原面板](https://discord.com/channels/" +
        r.guildId +
        "/" +
        a.id +
        "/" +
        info.binding +
        ")"
      : "\n尚未发布面板。";
    const allowed = tables.some(open) && a.kind !== "forum";
    if (!allowed) description += "\n请在已开放桌游的频道、帖子或子区发布。";
    row(
      info.binding ? b("update", "刷新面板", 1, !allowed) : b("publish", "发布面板", 3, !allowed),
      !!info.binding && b("delete", "删除面板", 4),
      back(),
    );
  } else if (page === "nick") {
    title = "📝 随机昵称库";
    const pages = Math.max(1, Math.ceil(state.names.length / 15));
    s.offset = Math.min(s.offset, pages - 1);
    description +=
      "\n共 " +
      state.names.length +
      " 个昵称　·　" +
      (s.offset + 1) +
      " / " +
      pages +
      "\n\n" +
      (state.names
        .slice(s.offset * 15, s.offset * 15 + 15)
        .map(label)
        .join("　·　") || "暂无昵称。");
    row(
      ...["添加", "删除"].map((act, i) =>
        b(i ? "delNick" : "addNick", `${act}昵称`, i ? 4 : 3, false, {
          title: `${act}昵称`,
          label: "支持批量操作，用逗号或换行分隔",
          max: 1500,
          multi: true,
        }),
      ),
    );
    jump(pages);
  } else if (page === "developer") {
    title = "⚙️ 开发者设置";
    row(
      b("params", "游戏参数"),
      b("reset", "重置战绩", 4, false, {
        title: "重置多人战绩及称号",
        label: "此操作不可撤销。输入 确认重置全服战绩",
        max: 20,
      }),
    );
    row(back());
  } else if (page === "params") {
    title = "🧰 游戏参数";
    description += `\n${showParameters(state.parameters)}`;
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
    row(back());
  } else {
    title = "📊 小游戏运行统计";
    const rooms = Object.values(state.rooms).filter((x) => !x.result && !x.match?.done);
    const playing = rooms.filter((x) => x.match).length;
    const stats = serverFacts(state.book, "all");
    description +=
      "\n招募 " +
      (rooms.length - playing) +
      " 场　进行中 " +
      playing +
      " 场　参与 " +
      new Set(rooms.flatMap((x) => x.players)).size +
      " 人" +
      "\n待恢复昵称 " +
      Object.keys(state.locks).length +
      " 人　有战绩 " +
      Object.keys(state.book.players).length +
      " 人";
    field("全服历史", stats.description);
    for (const f of stats.fields) field(f.name, f.value);
    row(
      b("refresh", "刷新"),
      { type: 2, style: 2, label: "桌游运行概况", custom_id: "og:area:2:overview" },
      back(),
    );
  }
  return {
    content: "",
    embeds: [
      {
        title,
        color,
        description,
        fields,
        ...(note ? { footer: { text: note.slice(0, 500) } } : {}),
      },
    ],
    components: rows,
  };
}

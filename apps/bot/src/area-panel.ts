import { type AreaRules, authorizedIds } from "./access.js";
import { palette } from "./appearance.js";
import { type Area, type AreaStatus, areaStatus } from "./area-directory.js";
import type { ComponentData, Message } from "./live-types.js";

type Summary = { guildName: string; rules: AreaRules };
type Navigation = { view: "overview" } | { view: "list"; page: number };
const kinds = { text: "文字频道", forum: "论坛频道", thread: "子区", post: "论坛帖子" };
const policy = "默认不开放游戏。文字子区继承授权。论坛帖子由帖主自助开启或管理组授权，排除优先。";
const pageSize = 6;

// 名称来自外部元数据，不允许它构造原生提及、链接或伪造换行。ID 另取自已核准的记录。
function label(value: string, limit = 64) {
  const clean = value
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>@\x60\\*_|~[\]:#]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  const chars = Array.from(clean || "未命名");
  return chars.length > limit ? `${chars.slice(0, limit - 1).join("")}…` : chars.join("");
}

function counts(rules: AreaRules) {
  return `已授权 **${authorizedIds(rules).length}**   ·   已排除 **${rules.excludedIds.length}**`;
}

function button(label: string, page?: number, disabled = false) {
  return {
    type: 2,
    style: 2,
    label,
    emoji: {
      name: label === "上一页" ? "◀️" : label === "下一页" ? "▶️" : label === "区域列表" ? "🗂️" : "↩️",
    },
    disabled,
    custom_id: page === undefined ? "og:area:2:overview" : `og:area:2:list:${page}`,
  };
}

// 按钮只导航。写入动作必须由本次已授权的指令提供明确区域 ID。
export function areaAction(data: ComponentData): Navigation | undefined {
  if (data.component_type !== 2 || data.values !== undefined) return;
  if (data.custom_id === "og:area:2:overview") return { view: "overview" };
  const match = /^og:area:2:list:(0|[1-9]\d{0,8})$/.exec(data.custom_id);
  return match ? { view: "list", page: Number(match[1]) } : undefined;
}

// 三种回复均交给交互层的本人私密回执。不把管理消息作为公开常驻面板发布。
export function areaPanel(
  input: Summary & { running: boolean | null; roomCount: number | null; siteClosed?: boolean },
): Message {
  const { guildName, rules, running, roomCount } = input;
  const status =
    running === true
      ? input.siteClosed
        ? "维护中 · 暂停新组局"
        : "运行正常"
      : running === false
        ? "暂不可用"
        : "暂未取得";
  return {
    embeds: [
      {
        color: running === true ? palette.jade : palette.amber,
        author: { name: `✧  ${label(guildName)}` },
        title: "🛠️  游戏管理  ·  本服总览",
        fields: [
          {
            name: "运行状态",
            value: (running === true ? "🟢 " : running === false ? "🟠 " : "⚪ ") + status,
            inline: true,
          },
          {
            name: "🪑  当前房间",
            value:
              roomCount !== null && Number.isSafeInteger(roomCount) && roomCount >= 0
                ? `**${roomCount}** 间`
                : "暂未取得",
            inline: true,
          },
          { name: "🗺️  区域概况", value: counts(rules) },
          {
            name: "🧭  管理区域",
            value:
              "使用 `/游戏管理 区域`，选择 **授权、排除、移除、查询或全论坛开启**，再填目标 ID。\n在目标帖子使用 `/游戏管理 发布面板`，可发布或刷新原面板。",
          },
        ],
        footer: { text: "仅你可见  ·  默认关闭，排除优先" },
      },
    ],
    components: [{ type: 1, components: [button("区域列表", 0)] }],
  };
}

export function areaFeedback(status: AreaStatus): Message {
  const { area, action, allowed, rule, source, changed } = status;
  const title = {
    allow: "区域已授权",
    forum: "已强制开放全论坛",
    exclude: "区域已排除",
    remove: "已移除本级记录",
    read: "区域查询",
  };
  const local = {
    forum: "全论坛开启",
    owner: "帖主自助开启",
    allow: "已授权",
    exclude: "已排除",
    unset: "未设置",
  };
  const origin =
    source === "parent"
      ? `继承上级 <#${area.parentId}> 的${allowed ? "授权" : "排除"}`
      : source === "self"
        ? `${local[rule]} · 本级直接设置`
        : "未命中授权，按默认策略关闭";
  const hint =
    action === "remove" && allowed
      ? "移除后仍继承上级授权。如需关闭此处，请单独排除该区域。"
      : (rule === "allow" || rule === "owner") && !allowed
        ? "上级已排除。本级授权保留，但不会开放游戏。"
        : action !== "read" && !changed
          ? "记录无变化，未重复写入。"
          : policy;
  return {
    embeds: [
      {
        color: allowed ? palette.jade : palette.amber,
        title:
          (allowed ? "✅  " : "🔒  ") +
          (action !== "read" && !changed ? "区域记录无变化" : title[action]),
        description: `<#${area.id}>  ·  ${label(area.name, 100)}\n${kinds[area.kind]}  ·  ID \`${area.id}\`${area.parentId ? `\n↳ 上级  <#${area.parentId}>` : ""}`,
        fields: [
          { name: "本级记录", value: local[rule], inline: true },
          {
            name: "实际状态",
            value: !allowed
              ? "禁止游戏及发布面板"
              : area.kind === "forum"
                ? rule === "forum"
                  ? "下属帖子继承授权，可在未排除的帖子中游戏、发布面板"
                  : "普通论坛授权不开放下属帖子。需要全开时使用「全论坛开启」。"
                : "允许游戏及发布面板",
            inline: true,
          },
          { name: "🧭  生效依据", value: origin },
        ],
        footer: { text: hint },
      },
    ],
    components: [{ type: 1, components: [button("区域列表", 0), button("返回总览")] }],
  };
}

// 只取当页 ID，列表和元数据查询使用同一份本服规则快照。
export function areaPage(rules: AreaRules, page: number) {
  if (!Number.isSafeInteger(page) || page < 0) throw Error("区域页码无效。");
  const entries = [...authorizedIds(rules), ...rules.excludedIds];
  const pages = Math.max(1, Math.ceil(entries.length / pageSize));
  const current = Math.min(page, pages - 1);
  const ids = entries.slice(current * pageSize, (current + 1) * pageSize);
  return { page: current, pages, ids };
}

export function areaList(input: Summary & { areas: readonly Area[]; page: number }): Message {
  const { guildName, rules, areas } = input;
  const { page, pages, ids } = areaPage(rules, input.page);
  const byId = new Map<string, Area>();
  for (const area of areas) {
    if (area.guildId !== rules.guildId || byId.has(area.id)) throw Error("本服区域资料不一致。");
    byId.set(area.id, area);
  }
  const sections = {
    文字频道: [] as string[],
    论坛频道: [] as string[],
    子区和帖子: [] as string[],
    排除区域: [] as string[],
    待核实: [] as string[],
  };
  for (const id of ids) {
    const area = byId.get(id);
    const excluded = rules.excludedIds.includes(id);
    const labelSource = rules.ownerIds?.includes(id)
      ? " · 帖主自助开启"
      : rules.forumIds?.includes(id)
        ? " · 全论坛开启"
        : excluded
          ? ""
          : " · 管理组授权";
    if (!area) {
      sections[excluded ? "排除区域" : "待核实"].push(`ID \`${id}\`${labelSource} · 资料暂不可用`);
      continue;
    }
    const group = excluded
      ? "排除区域"
      : area.kind === "text"
        ? "文字频道"
        : area.kind === "forum"
          ? "论坛频道"
          : "子区和帖子";
    const blocked = !excluded && !areaStatus(rules, area, "read", false).allowed;
    sections[group].push(
      `<#${id}>${excluded || area.parentId ? ` · ${kinds[area.kind]}` : ""}  \`${id}\`${labelSource}${blocked ? " · 上级排除" : ""}`,
    );
  }
  const fields = Object.entries(sections)
    .filter(([, lines]) => lines.length)
    .map(([name, lines]) => ({
      name:
        (
          {
            文字频道: "💬",
            论坛频道: "🗂️",
            子区和帖子: "🧵",
            排除区域: "🚫",
            待核实: "⏳",
          } as Record<string, string>
        )[name] +
        "  " +
        name,
      value: lines.join("\n"),
    }));
  fields.push({ name: "🛡️  默认策略", value: policy });
  return {
    embeds: [
      {
        color: palette.iris,
        author: { name: `✧  ${label(guildName)}` },
        title: "🗂️  本服区域列表",
        description: counts(rules) + (ids.length ? "" : "\n尚未设置任何区域。"),
        fields,
        footer: { text: `第 ${page + 1} / ${pages} 页  ·  仅你可见  ·  统计按直接记录计算` },
      },
    ],
    components: [
      {
        type: 1,
        components:
          pages === 1
            ? [button("返回总览")]
            : [
                button("上一页", Math.max(0, page - 1), page === 0),
                button("返回总览"),
                button("下一页", Math.min(pages - 1, page + 1), page === pages - 1),
              ],
      },
    ],
  };
}

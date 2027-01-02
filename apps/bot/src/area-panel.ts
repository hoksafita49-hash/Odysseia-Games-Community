import { type AreaRules, authorizedIds } from "./access.js";
import { palette } from "./appearance.js";
import type { ComponentData, Message } from "./live-types.js";

type Summary = { guildName: string; rules: AreaRules };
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

export function areaAction(data: ComponentData): { view: "overview" } | undefined {
  if (data.component_type !== 2 || data.values !== undefined) return;
  if (data.custom_id === "og:area:2:overview") return { view: "overview" };
  return undefined;
}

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
          { name: "🗺️  区域授权记录", value: counts(rules) },
          {
            name: "🧭  管理区域",
            value: "使用 `/游戏管理 查看` 查询指定区域。\n使用 `/全服游戏管理` 管理常驻面板。",
          },
        ],
        footer: { text: "仅你可见  ·  默认关闭，排除优先" },
      },
    ],
    components: [],
  };
}

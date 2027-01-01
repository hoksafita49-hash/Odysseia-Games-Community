import type { Match } from "./match-state.js";

// 一份参数表同时用于选项、输入校验和旧存档默认值。单人游戏沿用独立范围。
const definitions = {
  duelTurn: ["死斗出拳", 30, "秒"],
  duelMute: ["死斗禁言", 3, "分钟"],
  duelNick: ["死斗改名", 5, "分钟"],
  devilTurn: ["恶魔轮盘行动", 60, "秒"],
  devilMute: ["恶魔轮盘禁言", 5, "分钟"],
  devilNick: ["恶魔轮盘改名", 10, "分钟"],
  surrenderMute: ["恶魔轮盘认输禁言", 3, "分钟"],
  surrenderNick: ["恶魔轮盘认输改名", 7, "分钟"],
  pressureTurn: ["加压轮盘初始行动", 45, "秒"],
  pressureShort: ["加压轮盘首次超时后", 25, "秒"],
  pressureFast: ["加压轮盘再次超时后", 10, "秒"],
  pressureVote: ["加压轮盘和局投票", 35, "秒"],
  pressureMute: ["加压轮盘基础禁言", 3, "分钟"],
  pressureStep: ["加压轮盘每发追加禁言", 30, "秒"],
  pressureClown: ["加压轮盘退出后最低改名", 5, "分钟"],
} as const;

type Key = keyof typeof definitions;
export type Parameters = Readonly<Record<Key, number>>;
const keys = Object.keys(definitions) as Key[];
export const defaultParameters: Parameters = Object.freeze(
  Object.fromEntries(keys.map((k) => [k, definitions[k][1]])) as Parameters,
);
export const parameterChoices = keys.map((value) => ({
  name: `${definitions[value][0]}（${definitions[value][2]}）`,
  value,
}));

export function isParameters(v: unknown): v is Parameters {
  if (!v || typeof v !== "object" || Array.isArray(v) || Object.keys(v).length !== keys.length)
    return false;
  const data = v as Record<string, unknown>;
  for (const k of keys) {
    const n = data[k];
    if (
      !Object.hasOwn(data, k) ||
      typeof n !== "number" ||
      !Number.isSafeInteger(n) ||
      n < 1 ||
      n > (definitions[k][2] === "秒" ? 3600 : 60)
    )
      return false;
  }
  const { pressureTurn, pressureShort, pressureFast } = v as Parameters;
  return pressureTurn > pressureShort && pressureShort > pressureFast;
}
export function parseParameters(
  current: Parameters | undefined,
  key: string,
  value: number,
): Parameters | null {
  const target = parameterChoices.find(
    (c) => key === c.value || key === c.name || key === definitions[c.value][0],
  );
  if (!target) return null;
  const result = { ...(current ?? defaultParameters), [target.value]: value };
  return isParameters(result) ? result : null;
}
export function showParameters(current: Parameters = defaultParameters): string {
  return [
    "多人小游戏参数 · 修改仅影响新开局",
    ...keys.map((k) => `${definitions[k][0]}　${current[k]} ${definitions[k][2]}`),
    "限 1～3600 秒或 1～60 分钟的整数。加压轮盘三档行动时间须依次缩短。",
  ].join("\n");
}
export function punishmentSeconds(
  match: Pick<Match, "parameters" | "game" | "surrendered">,
  nick: boolean,
  auto = false,
): number {
  const p = match.parameters ?? defaultParameters;
  if (match.game === "pressure") throw new Error("加压轮盘由出局和退出事件计算惩罚");
  if (match.game === "duel") return 60 * (nick && !auto ? p.duelNick : p.duelMute);
  if (auto) return 60 * p.devilMute;
  if (match.surrendered) return 60 * (nick ? p.surrenderNick : p.surrenderMute);
  return 60 * (nick ? p.devilNick : p.devilMute);
}

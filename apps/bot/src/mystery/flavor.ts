import { randomInt } from "node:crypto";
import { devilLines } from "./lines/devil.js";
import { duelLines } from "./lines/duel.js";
import { extraLines } from "./lines/extra.js";
import { muteLines } from "./lines/mute.js";
import { nameLines } from "./lines/name.js";
import { pressureLines } from "./lines/pressure.js";
import { defaultParameters, type Parameters as GameParameters } from "./parameters.js";
import type { Room } from "./store.js";

export type FlavorEvent =
  | "invite"
  | "accepted"
  | "cancel"
  | "decline"
  | "expired"
  | "turn"
  | "end"
  | "nickname"
  | "blocked";
export const linePools = {
  mute: muteLines,
  name: nameLines,
  duel: duelLines,
  devil: devilLines,
  pressure: pressureLines,
  extra: extraLines,
};
export type LineGame = keyof typeof linePools;
type Choice = { text: string; egg: boolean };
export type LineMemory = {
  last?: { id: string; choice: Choice };
  used?: string[];
};

const special = new Set([
  "mute.max",
  "mute.special",
  "name.special",
  "name.repeat",
  "duel.draw3",
  "duel.draw5",
  "duel.cancelled",
  "duel.mono",
  "duel.comeback",
  "duel.seventh",
  "devil.perfect",
  "devil.comeback",
  "devil.stealWin",
  "devil.pillDeath",
  "devil.blanks",
  "devil.selfSafe",
  "devil.invertWin",
  "pressure.firstHit",
  "pressure.fullDud",
  "pressure.counterWin",
  "pressure.charge",
  "pressure.ejectHit",
  "pressure.redeemed",
  "pressure.converted",
  "pressure.oppose",
  "pressure.champion",
]);

// 短期缓存只保留文案模板和事件编号。当前对局的上次选择另随原有房间快照保存。
const retries = new Map<string, Choice>();
const recent = new Map<string, { at: number; used: string[] }>();
function remember<T>(map: Map<string, T>, key: string, value: T) {
  map.delete(key);
  map.set(key, value);
  if (map.size > 2048) {
    const first = map.keys().next().value;
    if (first !== undefined) map.delete(first);
  }
}
function touch(history: string[], text: string, limit: number) {
  const index = history.indexOf(text);
  if (index >= 0) history.splice(index, 1);
  history.push(text);
  if (history.length > limit) history.shift();
}

function minutesEvent(value: number) {
  if (value === 60) return "max";
  if (value === 5) return "short";
  if (value % 11 === 0) return "special";
  if (value <= 15) return "medium";
  if (value <= 30) return "long";
  return "longer";
}
const notices = ["notice", "ticket", "jury", "bulletin"] as const;
function choose(
  game: LineGame,
  event: string,
  key: string,
  scope: string,
  value: number,
  saved: LineMemory,
  privateOnly = false,
): Choice {
  // 本人可见的复盘走独立缓存，既不影响公屏抽签，也不写回公屏快照。
  const id = JSON.stringify([privateOnly, game, scope, key]);
  if (saved.last?.id === id) return saved.last.choice;
  const prior = retries.get(id);
  if (prior) {
    saved.last = { id, choice: prior };
    return prior;
  }
  const now = Date.now();
  const bucket = JSON.stringify([privateOnly, scope]);
  const previous = recent.get(bucket);
  const used = previous && now - previous.at < 15 * 60_000 ? previous.used : [];
  saved.used ??= [];
  const history = saved.used;
  function draw(options: readonly string[]) {
    // 先取本局未用且近期未出现的句子。短池耗尽时让最久未出现的句子先回池。
    const old = new Set([...history, ...used]);
    const free = options.filter((line) => !old.has(line));
    let result = free[randomInt(free.length || 1)];
    if (!result) {
      const ordered = [...history.filter((x) => !used.includes(x)), ...used];
      result = ordered.find((x) => options.includes(x)) ?? options[0] ?? "";
    }
    touch(used, result, 24);
    touch(history, result, 64);
    return result;
  }
  const pools: Record<string, readonly string[]> = linePools[game];
  const fallback = {
    mute: "failed",
    name: "draw",
    duel: "turn",
    devil: "turn",
    pressure: "turn",
    extra: "notice",
  }[game];
  const options =
    (Object.hasOwn(pools, event) && (privateOnly || event !== "intelMistake")
      ? pools[event]
      : undefined) ??
    pools[fallback] ??
    [];
  let text = draw(options).replaceAll("{m}", String(value));
  let egg = game === "extra" || special.has(`${game}.${event}`);
  // 极端运气的加句只看已公开的结果，不从道具情报、弹仓或后续顺序推断。
  const luck =
    game === "pressure" && event === "fullDud"
      ? "lucky"
      : game === "pressure" && (event === "firstHit" || event === "ejectHit")
        ? "unlucky"
        : null;
  if (luck && randomInt(5) === 0) {
    text += ` · ${draw(extraLines[luck])}`;
  } else if (
    !egg &&
    !privateOnly &&
    !["blocked", "failed", "empty", "expired", "cancel", "decline", "default"].includes(event) &&
    randomInt(100) === 0
  ) {
    const notice = notices[randomInt(notices.length)] ?? "notice";
    text += ` · 🎭 剧场彩蛋「${draw(extraLines[notice])}」`;
    egg = true;
  }
  const choice = { text, egg };
  saved.last = { id, choice };
  remember(recent, bucket, { at: now, used });
  remember(retries, id, choice);
  return choice;
}

export function pickLine(
  game: LineGame,
  event: string,
  key: string,
  scope: string,
  value = 5,
  saved: LineMemory = {},
): Choice {
  if (game === "mute" && event === "success") event = minutesEvent(value);
  return choose(game, event, key, scope, value, saved);
}

export function line(...args: Parameters<typeof pickLine>): string {
  return pickLine(...args).text;
}

export function privateLine(key: string, scope: string): string {
  return choose("devil", "intelMistake", key, scope, 0, {}, true).text;
}

export function flavor(room: Room, event: FlavorEvent, streak = 0): string {
  const serial = `${room.id}:${room.revision}:${event}`;
  if (event === "end" && streak >= 2) return line("extra", "streak", serial, room.id);
  return line(room.game, event, serial, room.id);
}

export function gameRules(room: Room, current: GameParameters = defaultParameters): string {
  const p = room.match ? (room.match.parameters ?? defaultParameters) : current;
  const rules: Record<Room["game"], string> = {
    duel: [
      "🥊 死斗 · 双人，招募 60 秒",
      `每轮 ${p.duelTurn} 秒，各自秘密出拳，提交后不可更改。石头胜剪刀，剪刀胜布，布胜石头。双方出拳后同时揭晓，平拳只算轮数。`,
      "先得 2 分获胜。单方超时对手得 1 分。双方都超时或打满 7 轮仍无人获胜，整局取消，不计战绩，不执行惩罚。",
      `胜者有 30 秒选择禁言败者 ${p.duelMute} 分钟或改名 ${p.duelNick} 分钟，未选默认禁言。选择改名后有 60 秒输入昵称。`,
    ].join("\n"),
    devil: [
      "🎲 恶魔轮盘 · 双人，招募 120 秒",
      `各 4 点生命，每回合 ${p.devilTurn} 秒，超时自动向对方开火。每次装入 5～8 发。实弹扣 1 点，空弹打自己可继续行动。打空后换弹，轮换先手。`,
      "开局和换弹各补 2～3 件道具，每人最多持有 4 件。用「道具说明」查看九种效果，探查结果仅自己能从「我的情报」查看。",
      `生命归零判负。至少 3 点生命时可主动认输。胜者有 60 秒选择禁言或改名，正常失败为 ${p.devilMute} 或 ${p.devilNick} 分钟，主动认输为 ${p.surrenderMute} 或 ${p.surrenderNick} 分钟。未选默认禁言 ${p.devilMute} 分钟。`,
    ].join("\n"),
    pressure: [
      "🎡 加压轮盘 · 3～6 人，招募 3 分钟",
      `顺序随机，六格弹巢。每批 9 发含 1～3 发哑弹，开局装 1 发。打空自动补 1 发，不加压力。最后一名存活者获胜。弹药用尽投票 ${p.pressureVote} 秒，超时同意和局，任一存活者反对就续局。`,
      "空枪或哑弹可传枪、再开蓄力、加压或在有资格时反击加压者。加压装入 1 + 蓄力层数，受空位和库存限制，蓄力至少 2 层可要求下家连开两枪。",
      "每人可退弹一次，少一发后重转并开枪，再自动传枪。强制连开只剩最后一枪时退弹可跳过这枪。被反击时不得退弹或退出。",
      `初始限时 ${p.pressureTurn} 秒，个人累计超时后降至 ${p.pressureShort}、${p.pressureFast} 秒。超时自动开火或传枪。中弹禁言 ${p.pressureMute} 分钟，每手动加压一发加 ${p.pressureStep} 秒，退弹不减。`,
      `主动退出锁定 🤡 昵称，结算后按退出时压力向上取整，至少 ${p.pressureClown} 分钟，总计最多 1 小时。带标记参赛不能再退出，完成对局可摘除。中弹会将剩余时长向上取整到分钟并加入禁言。`,
    ].join("\n"),
  };
  return rules[room.game];
}

import { line } from "./flavor.js";
import { member, palette, stamp } from "./visual.js";

export const soloTutorial =
  "昵称已更换，可自行修改，不会自动恢复。\n💻 电脑端右键本服自己的头像，选择「编辑服务器个人资料」。\n📱 手机端轻点本服自己的头像，在服务器个人资料里修改昵称。";

export function soloFailure(
  game: "mute" | "name",
  id: string,
  user: string,
  message: string,
  empty = false,
) {
  return `${message}\n> ${line(game, empty ? "empty" : "failed", id, user)}`;
}

// 仅缓存近期抽签次数的依据，既不存昵称，也不用于冷却或资格判断。
const lastDraw = new Map<string, { id: string; at: number; event: string }>();
function nameEvent(user: string, id: string, nick: string, now: number) {
  const last = lastDraw.get(user);
  if (last?.id === id) return last.event;
  const size = [...nick].length;
  const event =
    last && now - last.at < 30 * 60000
      ? "repeat"
      : /\p{Extended_Pictographic}/u.test(nick)
        ? "special"
        : size <= 2
          ? "short"
          : size >= 10
            ? "long"
            : "draw";
  lastDraw.delete(user);
  lastDraw.set(user, { id, at: now, event });
  if (lastDraw.size > 512) lastDraw.delete(lastDraw.keys().next().value ?? "");
  return event;
}

export function soloResult(
  user: string,
  minutes: number,
  expires: number,
  nick?: string,
  id = `${user}-${expires}`,
) {
  const clean = nick?.replace(/([*_~|\\`[\]()])/gu, "\\$1");
  const event = nick ? nameEvent(user, id, nick, expires - minutes * 60000) : "success";
  const quote = nick ? line("name", event, id, user) : line("mute", "success", id, user, minutes);
  const allowed_mentions = { parse: [] };
  if (nick && (event === "special" || event === "long")) {
    return {
      content: `🎭 ${member(user)} 抽到了特别签。`,
      allowed_mentions,
      embeds: [
        {
          color: palette.rose,
          author: { name: "取名字好麻烦　·　今日签面" },
          title: event === "long" ? "📜 一行装不下的排面" : "✨ 自带特效的名字",
          description: `**「${clean}」**\n> ${quote}`,
          footer: { text: "已换上本服昵称 · 可随时自行修改" },
        },
      ],
    };
  }
  if (!nick && minutes === 60) {
    return {
      content: `🕰️ ${member(user)} 自愿禁言 **${minutes} 分钟**，${stamp(expires)} 自动解除。`,
      allowed_mentions,
      embeds: [
        {
          color: palette.mute,
          author: { name: "自刎归天　·　整点特签" },
          title: "🌙 一小时无声独角戏",
          description: `> ${quote}`,
          footer: { text: "沉默体验已生效 · 到时自动恢复发言" },
        },
      ],
    };
  }
  const content = nick
    ? [
        "🎭 **取名字好麻烦**　·　昵称抽签",
        `✨ **「${clean}」**`,
        `> ${quote}`,
        `👤 ${member(user)} 已换上新昵称，可自行修改。`,
      ]
    : [
        `⚰️ **自刎归天**　·　🪦 ${member(user)} 暂时离开人间`,
        `> ${quote}`,
        `🔇 自愿禁言 **${minutes} 分钟**　⏳ ${stamp(expires)} 自动解除`,
      ];
  return { content: content.join("\n"), allowed_mentions };
}

import type { DevilItem } from "./records.js";
import type { Room } from "./store.js";
import { gestures, tools } from "./turn-display.js";

type Button = { id: string; label: string };
const icons: Record<string, string> = {
  join: "🤝",
  leave: "🚪",
  decline: "👋",
  cancel: "✖️",
  gameinfo: "📖",
  silence: "🔇",
  rename: "✍️",
  self: "💀",
  opponent: "🎯",
  intel: "📜",
  itemguide: "🧰",
  surrender: "🏳️",
  fire: "🔫",
  unload: "🔧",
  quit: "🤡",
  pass: "🔫",
  again: "🔁",
  load: "💥",
  riposte: "↩️",
  agree: "🕊️",
  object: "🔥",
  ...tools,
};
const labels: Record<string, string> = {
  opponent: "打对手",
  self: "打自己",
  surrender: "认输 · 至少 3 血",
  fire: "开枪",
  pass: "传枪",
  again: "再开一枪",
  quit: "主动退出",
  riposte: "反手还击",
};
function style(id: string) {
  if (["join", "agree", "cigarette", "medicine", "unload"].includes(id)) return 3;
  if (
    [
      "cancel",
      "decline",
      "leave",
      "gameinfo",
      "intel",
      "itemguide",
      "beer",
      "inverter",
      "adrenaline",
    ].includes(id)
  )
    return 2;
  if (
    [
      "self",
      "surrender",
      "silence",
      "quit",
      "fire",
      "load",
      "riposte",
      "object",
      "handcuffs",
      "saw",
    ].includes(id)
  )
    return 4;
  return 1;
}
function details(b: Button) {
  if (Object.hasOwn(gestures, b.id))
    return {
      label: gestures[b.id as keyof typeof gestures].split(" ")[1],
      emoji: gestures[b.id as keyof typeof gestures].split(" ")[0],
      style: 1,
    };
  const borrow = b.id.startsWith("take");
  const item = borrow ? b.id.slice(4) : b.id;
  return {
    label: borrow
      ? `借${tools[item as DevilItem]}${b.label.split("借").at(-1)}`
      : (labels[item] ?? b.label),
    emoji: borrow ? "💉" : icons[item],
    style: style(item),
  };
}

export function controls(r: Room) {
  const m = r.match;
  const rows: { type: number; components: ReturnType<typeof control>[] }[] = [];
  function control(b: Button) {
    const { emoji, label, style } = details(b);
    return {
      type: 2,
      style,
      custom_id: ["ms", r.id, r.revision, b.id].join(":"),
      label,
      ...(emoji ? { emoji: { name: emoji } } : {}),
    };
  }
  function row(...buttons: Button[]) {
    for (let n = 0; n < buttons.length; n += 4)
      rows.push({ type: 1, components: buttons.slice(n, n + 4).map(control) });
  }
  if (r.result) return rows;
  if (m?.done) {
    if (!m.loser || !m.winner) return rows;
    if (r.renaming) row({ id: "rename", label: "重新输入昵称" });
    else row({ id: "silence", label: "选择禁言" }, { id: "rename", label: "指定昵称" });
    return rows;
  }
  const rules = { id: "gameinfo", label: "游戏规则" };
  if (!m) {
    row(
      { id: "join", label: r.target ? "接受邀请" : "参加" },
      ...(r.target ? [{ id: "decline", label: "拒绝" }] : []),
      ...(r.game === "pressure" ? [{ id: "leave", label: "退出招募" }] : []),
    );
    row({ id: "cancel", label: "发起人取消招募" }, rules);
    return rows;
  }
  const has = (keys: string[]) => m.buttons.filter((b) => keys.includes(b.id));
  if (m.devil) {
    row(...has(["opponent", "self"]).reverse());
    // 本人最多四件道具，借取占用肾上腺素，所以独立分组后总行数不超过五行。
    row(...m.buttons.filter((b) => Object.hasOwn(tools, b.id)));
    row(...m.buttons.filter((b) => b.id.startsWith("take")));
    row(...has(["intel", "itemguide"]), rules);
    row(...has(["surrender"]));
  } else {
    if (m.pressure?.phase === "choice") {
      row(...has(["pass", "again"]));
      row(...has(["load", "riposte"]));
    } else row(...m.buttons);
    row(rules);
  }
  return rows;
}

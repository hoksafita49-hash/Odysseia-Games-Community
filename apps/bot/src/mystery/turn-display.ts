import type { Match } from "./match-state.js";
import type { DevilItem } from "./records.js";
import { member, type palette } from "./visual.js";

export type TurnDisplay = {
  event: string;
  color: keyof typeof palette;
  report: string;
  rematch?: boolean;
  fired?: string[];
  blanks?: number;
  safe?: number;
  group?: "tools" | "blank";
  replace?: boolean;
  automatic?: boolean;
  redeemed?: string[];
};
export const tools = {
  handcuffs: "🔗",
  adrenaline: "💉",
  saw: "🪚",
  magnifier: "🔍",
  inverter: "🔄",
  phone: "📱",
  beer: "🍺",
  cigarette: "🚬",
  medicine: "💊",
} satisfies Record<DevilItem, string>;
export const gestures = { rock: "✊ 石头", scissors: "✌️ 剪刀", paper: "✋ 布" };
const signs = Object.keys(gestures) as (keyof typeof gestures)[];

function duel(before: Match, m: Match): TurnDisplay {
  const prev = before.stats;
  const stats = m.stats;
  const [a = "", b = ""] = m.players;
  const rounds = stats[a]?.rounds ?? 0;
  if (prev[a]?.rounds === stats[a]?.rounds)
    return { event: "bothTimeout", color: "cancel", report: "⌛ 双方均未出拳，本局取消。" };
  // 仅依据已经结算的计数判断手势。不读取 picks，单方超时不展示另一人的手势。
  const timeout = m.players.find((id) => (stats[id]?.timeouts ?? 0) > (prev[id]?.timeouts ?? 0));
  const winner = m.players.find((id) => (stats[id]?.points ?? 0) > (prev[id]?.points ?? 0));
  const hand = (id: string) => signs.find((g) => (stats[id]?.[g] ?? 0) > (prev[id]?.[g] ?? 0));
  const left = hand(a),
    right = hand(b);
  const result = timeout
    ? `⌛ ${member(timeout)} 超时`
    : left && right
      ? `${gestures[left]}　VS　${gestures[right]}`
      : "本轮已揭晓";
  const report = `第 ${rounds} 轮　${result}${winner ? `　${member(winner)} +1` : "　平拳"}`;
  const ties = m.duel?.ties ?? 0;
  const sign = winner ? hand(winner) : undefined;
  let event = timeout
    ? "timeout"
    : ties === 5
      ? "draw5"
      : ties === 3
        ? "draw3"
        : ties
          ? "draw"
          : sign === "rock"
            ? "stone"
            : (sign ?? "turn");
  if (m.cancelled) event = "cancelled";
  else if (!timeout && !m.done && winner && m.players.every((id) => stats[id]?.points === 1))
    event = "point";
  else if (m.winner && !timeout && !m.players.some((id) => stats[id]?.timeouts)) {
    const w = stats[m.winner];
    event =
      rounds === 7
        ? "seventh"
        : w?.comeback
          ? "comeback"
          : signs.some((g) => w?.[g] === rounds)
            ? "mono"
            : m.loser && !stats[m.loser]?.points
              ? "sweep"
              : "end";
  }
  return {
    event,
    report,
    color: m.cancelled ? "cancel" : timeout ? "action" : winner ? "success" : "draw",
  };
}

const actionEvents = {
  magnifier: "lens",
  phone: "phone",
  handcuffs: "cuffs",
  saw: "saw",
  beer: "beer",
  inverter: "invert",
  cigarette: "smoke",
  medicine: "heal",
  adrenaline: "steal",
};
function devil(before: Match, m: Match, action: string): TurnDisplay {
  const d = m.devil,
    old = before.devil;
  if (!d || !old) throw Error("未找到轮盘状态");
  const actor = old.turn;
  const report = m.text.split("\n")[0] ?? "";
  if (m.surrendered) return { event: "surrender", report: `🏳️ ${report}`, color: "flee" };
  const shot = action === "self" || action === "opponent" || action === "timeout";
  const borrowed = action.startsWith("take");
  const item = (borrowed ? action.slice(4) : action) as DevilItem;
  const reload = d.shells.length > old.shells.length;
  const damaged = m.players.find((id) => (old.seats[id]?.hp ?? 0) > (d.seats[id]?.hp ?? 0));
  const blanks = shot
    ? damaged
      ? 0
      : (before.display?.blanks ?? 0) + 1
    : (before.display?.blanks ?? 0);
  const safe = shot
    ? action === "self" && !damaged
      ? (before.display?.safe ?? 0) + 1
      : 0
    : (before.display?.safe ?? 0);
  const win = m.winner ? m.stats[m.winner] : undefined;
  let event: string;
  let color: keyof typeof palette;
  let icon: string;
  if (shot) {
    icon = damaged ? "💥" : "💨";
    color = damaged ? "hit" : "blank";
    event =
      action === "timeout"
        ? "timeout"
        : damaged
          ? damaged === actor
            ? "selfHit"
            : old.saw && (old.seats[damaged]?.hp ?? 0) >= 2
              ? "double"
              : "hit"
          : safe >= 2
            ? "selfSafe"
            : blanks >= 2
              ? "blanks"
              : "blank";
    if (damaged && d.seats[damaged]?.hp === 1 && !old.saw && action !== "timeout") event = "one";
  } else {
    icon = borrowed ? `💉 ${tools[item]}` : tools[item];
    color = damaged ? "hit" : item === "medicine" || item === "cigarette" ? "success" : "info";
    event = damaged ? (m.done ? "pillDeath" : "harm") : borrowed ? "steal" : actionEvents[item];
  }
  if (
    !damaged &&
    (item === "medicine" || item === "cigarette") &&
    d.seats[actor]?.hp === old.seats[actor]?.hp
  )
    event = "capped";
  if (reload) {
    event = "reload";
    color = "info";
  }
  if (win && event !== "pillDeath" && action !== "timeout")
    event = win.stolenSaw
      ? "stealWin"
      : win.reversed
        ? "invertWin"
        : win.critical && win.health === 1
          ? "comeback"
          : !win.damageTaken
            ? "perfect"
            : event;
  const group = shot ? (!damaged ? "blank" : null) : "tools";
  const replace = !!group && group === before.display?.group;
  const effect = reload
    ? "　🔄 重新装填，先手轮换"
    : old.cuffed && !d.cuffed && shot && !m.done
      ? "　🔗 已跳过被铐一方"
      : item === "saw"
        ? "　下一枪伤害提高至 2"
        : item === "handcuffs"
          ? "　跳过对方下次行动"
          : shot && !m.done && d.turn === actor
            ? "　保留行动权"
            : "";
  const history = replace ? (before.display?.report.split("\n").slice(-2) ?? []) : [];
  return {
    event,
    color,
    blanks,
    safe: reload ? 0 : safe,
    report: [...history, `${icon} ${report}${effect}`].join("\n"),
    ...(group ? { group, replace } : {}),
  };
}

export function shots(m: Match) {
  return m.players.reduce((n, id) => n + (m.stats[id]?.shots ?? 0), 0);
}
function pressure(before: Match, m: Match, action: string): TurnDisplay {
  const p = m.pressure,
    old = before.pressure;
  if (!p || !old) throw Error("未找到加压状态");
  const id = old.turn;
  const report = m.text.split("\n")[0] ?? "";
  if (old.phase === "vote")
    return {
      event: m.done ? "draw" : "oppose",
      color: m.done ? "draw" : "info",
      report: `🗳️ ${report}`,
      fired: [],
      blanks: before.display?.blanks ?? 0,
    };
  const s = m.stats[id],
    was = before.stats[id];
  const firedShot = (s?.shots ?? 0) > (was?.shots ?? 0);
  const hit = firedShot && !!s?.hits;
  const dud = firedShot && (s?.duds ?? 0) > (was?.duds ?? 0);
  const blanks = !firedShot
    ? (before.display?.blanks ?? 0)
    : hit || dud
      ? 0
      : (before.display?.blanks ?? 0) + 1;
  const refill = p.pool.length < old.pool.length && action !== "load";
  // 只保留当前弹巢中已公开的历史。旋转或更换弹巢后作废，旧存档缺失历史时不猜测。
  let fired = action === "load" || action === "unload" ? [] : [...(before.display?.fired ?? [])];
  if (firedShot) fired.push(hit ? "中" : dud ? "哑" : "空");
  if (p.gun.length === 6) fired = [];
  let event: string;
  let icon: string;
  let color: keyof typeof palette;
  if (action === "quit") {
    event = "flee";
    icon = "🤡";
    color = "flee";
  } else if (action === "riposte") {
    event = "counter";
    icon = "↩️";
    color = "counter";
  } else if (action === "again") {
    event = p.charge >= 2 ? "charge" : "again";
    icon = "🔁";
    color = "charge";
  } else if (action === "load") {
    event = p.gun.every((x) => x !== "blank") ? "full" : p.debt ? "forced" : "add";
    icon = "💥";
    color = "pressure";
  } else if (!firedShot && action !== "unload") {
    event = "pass";
    icon = "🤝";
    color = "info";
  } else if (hit) {
    event =
      (m.effects?.find((e) => e.kind === "mute")?.seconds ?? 0) > p.stake
        ? "converted"
        : action === "unload"
          ? "ejectHit"
          : old.retaliator
            ? "counterWin"
            : shots(m) === 1
              ? "firstHit"
              : p.stake >= 600
                ? "high"
                : "hit";
    icon = "💥";
    color = "hit";
  } else if (action === "unload") {
    event = "eject";
    icon = "🔧";
    color = "eject";
  } else if (dud) {
    event = old.gun.length === 6 && old.gun.every((x) => x !== "blank") ? "fullDud" : "dud";
    icon = "💢";
    color = "dud";
  } else {
    event = blanks >= 2 ? "blanks" : "blank";
    icon = "💨";
    color = "blank";
  }
  if (action === "timeout") event = "timeout";
  else if (p.phase === "vote" && !m.done) event = "vote";
  else if (refill && ["blank", "dud", "hit"].includes(event)) event = "refill";
  if (m.winner && ["hit", "flee"].includes(event))
    event = m.players.length === 6 ? "champion" : "survivor";
  return { event, color, report: `${icon} ${report}`, blanks, fired };
}

// 仅在操作已经公开、状态已结算后生成反馈。文案挑选、历史回放均不使用玩法随机源。
export function turnDisplay(before: Match, m: Match, action: string): TurnDisplay {
  return m.duel
    ? duel(before, m)
    : m.devil
      ? devil(before, m, action)
      : pressure(before, m, action);
}

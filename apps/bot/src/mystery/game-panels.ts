import { names } from "./commands.js";
import { pickLine } from "./flavor.js";
import type { Match } from "./match-state.js";
import { defaultParameters, punishmentSeconds } from "./parameters.js";
import { type DevilItem, items } from "./records.js";
import type { Room } from "./store.js";
import { shots, tools } from "./turn-display.js";
import { bar, member, palette, stamp } from "./visual.js";

const icon = { duel: "⚔️", devil: "🎲", pressure: "🔫" };
type Field = { name: string; value: string; inline?: boolean };
type Body = { title: string; description: string; color: number; fields: Field[]; hint: string };
function duration(seconds: number) {
  const min = Math.floor(seconds / 60);
  return (
    [min ? `${min} 分钟` : "", seconds % 60 ? `${seconds % 60} 秒` : ""]
      .filter(Boolean)
      .join(" ") || "0 秒"
  );
}
function recruit(r: Room): Body {
  const pressure = r.game === "pressure";
  const title = pressure ? "加压轮盘 · 招募中" : r.target ? "指定挑战" : "公开摆擂";
  const description = pressure
    ? "3 人成局，6 人即刻开场。到时未满 3 人自动取消。"
    : `${member(r.players[0] ?? "")}　⚡　${r.target ? member(r.target) : "**等待挑战者**"}`;
  const fields: Field[] = pressure
    ? [
        {
          name: `🎟️ 已就位　${r.players.length} / 6`,
          value: `${bar(r.players.length, 6, 6)}\n${r.players.map(member).join("　")}`,
        },
      ]
    : [];
  fields.push({
    name: pressure ? "🎯 风险提示" : r.game === "duel" ? "✊ 先得两分" : "🧰 双方各 4 点生命",
    value: pressure
      ? "中弹禁言，主动退出会锁定 🤡 昵称。"
      : (r.game === "duel" ? "秘密出拳，最多 7 轮。" : "使用道具，自己遇到空弹可继续行动。") +
        "败者将由赢家决定禁言或临时改名。",
  });
  fields.push({ name: `⏳ ${r.target ? "接受邀请" : "招募"}截止`, value: stamp(r.until) });
  return {
    color: palette.invite,
    title,
    description,
    fields,
    hint: r.target ? "仅指定对手可以接受" : "正式开局才计算发起人冷却",
  };
}

function duel(m: Match): Body {
  const [a = "", b = ""] = m.players;
  const ra = m.stats[a],
    rb = m.stats[b];
  const round = (ra?.rounds ?? 0) + 1;
  const x = ra?.points ?? 0,
    y = rb?.points ?? 0;
  const point = x === 1 || y === 1;
  const fields: Field[] = [];
  fields.push({
    name: "🥊 双方比分",
    value: `${member(a)}　**${x} : ${y}**　${member(b)}`,
  });
  fields.push({ name: "⏳ 秘密出拳", value: `${stamp(m.deadline)} 截止 · 提交后不可修改` });
  return {
    color: point ? palette.action : palette.info,
    title: `死斗 · 第 ${round} 轮`,
    description: point
      ? x === y
        ? "🔥 **双方赛点**　下一分决定胜负"
        : `🔥 **赛点**　${member(x === 1 ? a : b)} 再得一分即胜`
      : round === 7
        ? "🥁 **最后一轮**　无人达到两分则取消"
        : "先得两分获胜，平拳计轮不加分。",
    fields,
    hint: "双方出拳后揭晓 · 最多 7 轮",
  };
}
function hearts(hp: number) {
  return `${"❤️".repeat(hp) + "🖤".repeat(4 - hp)}　${hp}/4`;
}
function inventory(bag: DevilItem[]) {
  return (
    [...new Set(bag)]
      .map((i) => {
        const n = bag.filter((v) => v === i).length;
        return `${tools[i]} ${items[i]}${n > 1 ? ` ×${n}` : ""}`;
      })
      .join("　") || "暂无道具"
  );
}
function devil(m: Match, d: NonNullable<Match["devil"]>): Body {
  const fields: Field[] = [];
  const total = d.shells.length;
  if (d.obscured) fields.push({ name: "🔄 弹巢已翻转", value: "弹量、构成和概率暂时隐藏。" });
  else {
    const live = d.shells.filter(Boolean).length;
    fields.push({
      name: `🔫 剩余 ${total} 发　·　实弹 ${live}　空弹 ${total - live}`,
      value:
        "🎯 实弹概率 **" +
        Number(((live * 100) / total).toFixed(1)) +
        "%**" +
        (d.saw ? "　🪚 下一枪伤害 2" : ""),
    });
  }
  for (const id of [d.turn, ...m.players.filter((p) => p !== d.turn)]) {
    const seat = d.seats[id];
    if (!seat) continue;
    fields.push({
      name: (id === d.turn ? "🔥 行动中" : "💤 等待中") + (d.cuffed === id ? "　🔗 已被铐" : ""),
      value: `${member(id)}　${hearts(seat.hp)}\n${inventory(seat.inventory)}`,
    });
  }
  return {
    title: "恶魔轮盘",
    description:
      "⏳ " +
      stamp(m.deadline) +
      " 截止，超时自动打对手。" +
      (d.obscured && d.saw ? "\n🪚 下一枪伤害 2" : ""),
    fields,
    color: palette[m.display?.color ?? "action"],
    hint: "我的情报仅本人可见 · 换弹后轮换先手",
  };
}

function pressure(m: Match, p: NonNullable<Match["pressure"]>): Body {
  const fields: Field[] = [];
  const vote = p.phase === "vote",
    choosing = p.phase === "choice";
  const lines: string[] = [];
  if (!vote) {
    const loaded = p.gun.filter((x) => x !== "blank").length;
    const past = m.display?.fired ?? [];
    const slots = [
      ...Array.from({ length: 6 - p.gun.length - past.length }, () => "·"),
      ...past,
      "[?]",
      ...Array.from({ length: p.gun.length - 1 }, () => "?"),
    ];
    fields.push({
      name: `🔫 弹巢　${slots.join("　")}`,
      value:
        "含弹 **" +
        loaded +
        " 发**　库存 **" +
        p.pool.length +
        " 发**　整批哑弹 " +
        p.initialDuds +
        " 发\n🔇 中弹基础与加压合计 **" +
        duration(p.stake) +
        "**",
    });
    if (choosing) {
      const count = Math.min(1 + p.charge, p.pool.length, 6 - loaded);
      const step = (m.parameters ?? defaultParameters).pressureStep;
      lines.push("🔫 传给下家　·　🔁 再开一枪，蓄力 +1");
      if (m.buttons.some((b) => b.id === "load"))
        lines.push(
          "💥 加压 " +
            count +
            " 发，禁言 +" +
            duration(count * step) +
            (p.charge >= 2 ? "，下家连开两枪" : ""),
        );
      if (p.target && m.buttons.some((b) => b.id === "riposte"))
        lines.push(`↩️ 反手还击，让 ${member(p.target)} 开枪`);
    } else {
      if (p.retaliator) lines.push(`↩️ 遭 ${member(p.retaliator)} 反击，本枪不能退弹或退出。`);
      if (p.debt) lines.push(`⚠️ 强制连开，剩 ${p.debt} 枪。`);
      if (p.redeemers[p.turn]) lines.push("🤡 正在赎罪，不可主动退出。");
      if (m.buttons.some((b) => b.id === "unload"))
        lines.push(p.debt === 1 ? "🔧 退弹可免除最后一枪。" : "🔧 退弹会重新转动弹巢，再开一枪。");
    }
    if (lines.length || p.charge)
      fields.push({
        name: `⚡ 蓄力 ${p.charge} 层`,
        value: lines.join("\n") || "本枪结束后结算蓄力。",
      });
  }
  fields.push({ name: "👥 存活顺序", value: p.alive.map(member).join(" → ") });
  const out = m.players.filter((id) => !p.alive.includes(id));
  if (out.length)
    fields.push({
      name: "已出局",
      value: out
        .map((id) => member(id) + (m.stats[id]?.quits ? "　🤡 主动退出" : "　💥 中弹"))
        .join("\n"),
    });
  const title = vote
    ? "🗳️ 弹药耗尽，是否和局？"
    : choosing
      ? "🎯 活下来了，接下来呢？"
      : `加压轮盘 · 第 ${shots(m) + 1} 枪`;
  const description =
    (vote
      ? "仅存活成员投票。一人反对就继续，超时视为同意。"
      : `🔥 ${member(p.turn)}${choosing ? " 选择下一步" : " 开枪"}`) +
    "　⏳ " +
    stamp(m.deadline) +
    " 截止";
  return {
    title,
    description,
    fields,
    color: vote ? palette.draw : palette[m.display?.color ?? "action"],
    hint:
      "第 " +
      p.wave +
      " 批 · " +
      (vote ? "和局不产生冠军" : choosing ? "超时自动传枪" : "超时自动开枪"),
  };
}

function settle(r: Room, m: Match): Body {
  const fields: Field[] = [];
  const pending = !!m.winner && !!m.loser && !r.result;
  const report = m.display?.report ?? m.text.split("\n")[0];
  const description = m.cancelled
    ? "本局取消，不计战绩，不执行惩罚。"
    : m.winner
      ? "🏆 **" +
        (m.pressure ? "冠军" : "胜者") +
        "**　" +
        member(m.winner) +
        (m.loser ? `　·　败者　${member(m.loser)}` : "")
      : "🤝 存活玩家达成和局。";
  let title =
    names[r.game] +
    " · " +
    (m.cancelled ? "取消" : pending ? "赢家裁决" : !m.winner ? "和局" : "结算");
  if (m.duel) {
    const [a = "", b = ""] = m.players;
    const x = m.stats[a],
      y = m.stats[b];
    const rounds = x?.rounds ?? 0;
    const sweep = !m.cancelled && !x?.timeouts && !y?.timeouts && (!x?.points || !y?.points);
    const comeback = m.winner && !x?.timeouts && !y?.timeouts && m.stats[m.winner]?.comeback;
    fields.push({
      name:
        "🥊 " +
        rounds +
        " 轮" +
        (comeback ? "　逆转获胜" : sweep ? "　零封对手" : "") +
        (rounds === 7 && !m.cancelled ? "　·　第七轮决胜" : ""),
      value: `${member(a)}　**${x?.points ?? 0} : ${y?.points ?? 0}**　${member(b)}`,
    });
  }
  if (m.devil) {
    if (m.surrendered) title += " · 认输";
    const d = m.devil;
    fields.push({
      name: "💗 剩余生命",
      value: m.players.map((id) => `${member(id)}　${hearts(d.seats[id]?.hp ?? 0)}`).join("\n"),
    });
  }
  if (m.pressure) {
    fields.push({
      name: `第 ${m.pressure.wave} 批　·　共 ${shots(m)} 枪`,
      value: m.players
        .map((id) => {
          const s = m.stats[id];
          return (
            member(id) +
            "　" +
            (s?.hits ? "💥 中弹" : s?.quits ? "🤡 退出" : "🛡️ 幸存") +
            "　" +
            (s?.shots ?? 0) +
            " 枪 · 加压 " +
            (s?.bullets ?? 0) +
            " 发"
          );
        })
        .join("\n"),
    });
    if (m.display?.redeemed?.length)
      fields.push({ name: "🎭 赎罪完成", value: m.display.redeemed.map(member).join("　") });
  }
  if (report) fields.push({ name: "📜 最后一幕", value: report });
  if (pending) {
    const options =
      "禁言 **" +
      duration(punishmentSeconds(m, false)) +
      "** 或改名 **" +
      duration(punishmentSeconds(m, true)) +
      "**。超时默认禁言 " +
      duration(punishmentSeconds(m, false, true)) +
      "。";
    fields.push({
      name: `⚖️ 等待胜者${r.renaming ? "输入昵称" : "选择"}`,
      value: `${r.renaming ? "逾期不再执行惩罚。" : options}\n⏳ ${stamp(r.until)} 截止`,
    });
  }
  const receipt = [r.info, r.result === "本局结束。" ? "" : r.result].filter(Boolean).join("\n");
  if (receipt)
    fields.push({ name: m.display?.automatic ? "⚖️ 超时自动裁决" : "⚖️ 执行结果", value: receipt });
  return {
    title,
    description,
    fields,
    color: m.cancelled
      ? palette.cancel
      : pending
        ? palette.verdict
        : m.winner
          ? palette.gold
          : palette.draw,
    hint: pending ? "仅本局胜者可操作" : "本局已结束",
  };
}
function panel(r: Room) {
  const m = r.match;
  if (!m) return recruit(r);
  if (m.done || r.result) return settle(r, m);
  if (m.devil) return devil(m, m.devil);
  if (m.pressure) return pressure(m, m.pressure);
  return duel(m);
}

function eventName(r: Room) {
  const m = r.match;
  if (!m && r.info) return r.info.includes("退出") ? "decline" : "accepted";
  if (!m) return r.target || r.game === "pressure" ? "invite" : "open";
  if (r.result?.includes("🛡️") || r.info.includes("🛡️")) return "blocked";
  if (m.display?.automatic) return "default";
  if (m.loser && r.result) {
    if (r.result.includes("临时改名")) return "nickname";
    if (r.result.includes("禁言") && !r.result.includes("超时")) return "mute";
    return "end";
  }
  if (m.display?.redeemed?.length) return "redeemed";
  if (!m.done && m.effects?.some((e) => e.kind === "clown") && r.info.includes("昵称锁定"))
    return "clown";
  if (m.display) return m.display.event;
  if (r.opening && m.pressure)
    return Object.keys(m.pressure.redeemers).length ? "redemption" : "first";
  return m.done ? "end" : r.opening ? "accepted" : "turn";
}

export function gamePanel(r: Room, streak: number, losing: number, channel: string) {
  const body = panel(r);
  const m = r.match;
  const key = `${r.id}-${r.revision}`;
  const event = eventName(r);
  r.lineMemory ??= {};
  const memory = r.lineMemory;
  const extra = m?.display?.rematch
    ? "rematch"
    : m?.done &&
        !r.result &&
        m.winner &&
        !m.surrendered &&
        ["hit", "end", "one", "timeout"].includes(event)
      ? streak >= 3
        ? "streak"
        : losing >= 3
          ? "losses"
          : undefined
      : undefined;
  const line = pickLine(extra ? "extra" : r.game, extra ?? event, key, channel, undefined, memory);
  const quote = `> ${line.egg ? "🎟️ " : ""}${line.text}`;
  const first = r.opening && !r.announced;
  const content = [
    first ? `🔔 正式开局　${r.players.map(member).join(" ")}` : "",
    !m ? r.info : m.done ? "" : (m.display?.report ?? (first ? "" : m.text.split("\n")[0])),
    !m?.done && m ? r.info : "",
    m?.done ? "" : quote,
  ]
    .filter(Boolean)
    .join("\n");
  return {
    content,
    embeds: [
      {
        author: { name: `${icon[r.game]} ${names[r.game]}　·　Odysseia Games` },
        title: body.title,
        color: body.color,
        fields: body.fields,
        description: body.description + (m?.done ? `\n${quote}` : ""),
        footer: { text: body.hint },
      },
    ],
  };
}

import { isId } from "../config.js";
import { record } from "../discord-rest.js";
import {
  type DevilItem,
  items,
  type PlayerRecord,
  type RecordGame,
  type RecordScope,
  type Records,
} from "./records.js";
import { bar, palette } from "./visual.js";

export type RecordIdentity = { name: string; icon_url?: string };
export type Field = { name: string; value: string };
export const games = ["duel", "devil", "pressure"] as const;
export const categories = {
  all: "综合",
  duel: "⚔️ 死斗",
  devil: "🎲 恶魔轮盘",
  pressure: "🔫 加压轮盘",
};
export const colors = {
  all: palette.gold,
  duel: palette.action,
  devil: palette.purple,
  pressure: palette.hit,
};

// 翻页时从本次私密回复取回被查询成员的署名，不写入战绩、不重新请求 Discord。
export function recordIdentity(
  viewer: string,
  subject: string,
  member: Record<string, unknown>,
  data: Record<string, unknown>,
  message: unknown,
  guild?: string,
): RecordIdentity {
  const resolved = record(data.resolved) ? data.resolved : {};
  const selected = record(resolved.members) ? resolved.members[subject] : null;
  const target = subject === viewer ? member : record(selected) ? selected : {};
  const selectedUser = record(resolved.users) ? resolved.users[subject] : null;
  const account = subject === viewer ? member.user : selectedUser;
  const user = record(account) && account.id === subject ? account : {};
  const embed = record(message) && Array.isArray(message.embeds) ? message.embeds[0] : null;
  const prior = record(embed) && record(embed.author) ? embed.author : {};
  const name =
    [target.nick, user.global_name, user.username, prior.name]
      .find((n): n is string => typeof n === "string" && n.trim().length > 0)
      ?.slice(0, 64) ?? "成员档案";
  const guildBase = isId(guild)
    ? `https://cdn.discordapp.com/guilds/${guild}/users/${subject}/avatars/`
    : null;
  const userBase = `https://cdn.discordapp.com/avatars/${subject}/`;
  for (const [base, hash] of [
    [guildBase, target.avatar],
    [userBase, user.avatar],
  ] as const) {
    if (base && typeof hash === "string" && /^(a_)?[a-f0-9]{32}$/.test(hash))
      return { name, icon_url: base + hash + (hash.startsWith("a_") ? ".gif" : ".png") };
  }
  if (
    typeof prior.icon_url === "string" &&
    [guildBase, userBase, "https://cdn.discordapp.com/embed/avatars/"].some(
      (base) =>
        base &&
        typeof prior.icon_url === "string" &&
        prior.icon_url.startsWith(base) &&
        /^(?:[0-5]|(?:a_)?[a-f0-9]{32})\.(?:png|gif)$/.test(prior.icon_url.slice(base.length)),
    )
  )
    return { name, icon_url: prior.icon_url };
  if (!isId(subject)) return { name };
  const legacy =
    typeof user.discriminator === "string" &&
    /^\d{4}$/.test(user.discriminator) &&
    Number(user.discriminator) > 0;
  const avatar = legacy ? Number(user.discriminator) % 5 : Number((BigInt(subject) >> 22n) % 6n);
  return { name, icon_url: `https://cdn.discordapp.com/embed/avatars/${avatar}.png` };
}
export function ratio(value: number, max: number) {
  return max ? `${((100 * value) / max).toFixed(1)}%` : "—";
}
export function duration(seconds: number) {
  const t = Math.floor(seconds);
  const h = Math.floor(t / 3600),
    m = Math.floor(t / 60) % 60,
    s = t % 60;
  return (
    [h ? `${h} 小时` : "", m ? `${m} 分钟` : "", s ? `${s} 秒` : ""].filter(Boolean).join(" ") ||
    (seconds > 0 ? "不足 1 秒" : "0 秒")
  );
}
export const field = (name: string, ...lines: string[]) => ({ name, value: lines.join("\n") });
function top(values: [string, number][]) {
  const peak = Math.max(...values.map(([, n]) => n));
  return peak > 0
    ? values
        .filter(([, n]) => n === peak)
        .map(([name]) => name)
        .join("、")
    : "";
}
function hands(d: PlayerRecord["duel"]): [string, number][] {
  return [
    ["石头", d.rock],
    ["剪刀", d.scissors],
    ["布", d.paper],
  ];
}
function itemUsage(v: PlayerRecord["devil"]): [string, number][] {
  return (Object.keys(items) as DevilItem[]).map((k) => [items[k], v.items[k] ?? 0]);
}

export function profileCards(p: PlayerRecord, scope: RecordScope, detail: boolean) {
  const { duel: d, devil: v, pressure: t } = p;
  if (scope === "all") {
    if (!detail)
      return games.map((g) => {
        const s = p[g];
        return field(
          categories[g],
          `${s.games} 场　·　${s.wins} ${g === "pressure" ? "冠" : "胜"}　·　${g === "pressure" ? "夺冠率" : "胜率"} **${ratio(s.wins, s.games)}**`,
        );
      });
    return [
      field(
        "🌏 全能成绩",
        `三款最低胜场 **${Math.min(d.wins, v.wins, t.wins)}**　·　单日三胜 **${p.tripleDays}** 天`,
        `交手过 ${p.met} 名不同成员`,
      ),
      field(
        "📝 赐名记录",
        `为别人改名 ${d.renames + v.renames} 次，涉及 ${p.targets} 人`,
        `被改名 ${d.renamed + v.renamed} 次`,
      ),
      field("🔇 实际禁言", duration(d.muted + v.muted + t.muted)),
    ];
  }
  const s = p[scope];
  const history = field(
    "🎟️ 参与记录",
    `主动发起 ${s.started}　·　${scope === "pressure" ? "报名加入" : "接受挑战"} ${s.games - s.started}　·　对手 ${s.rivals} 人`,
  );
  const penalties = field(
    "⚖️ 赛后裁决",
    `主动选择禁言 ${s.selected}　·　自动裁决 ${s.automatic}`,
    `实际禁言 ${s.muteCount} 次　·　${duration(s.muted)}`,
    `成功赐名 ${s.renames}　·　被改名 ${s.renamed}`,
  );
  const streak = field(
    "🔥 连胜记录",
    `当前连胜 **${s.streak}**　·　历史最长 **${s.longest}**`,
    `当前连败 ${s.losing}　·　历史最长 ${s.worst}`,
  );
  if (scope === "duel") {
    const total = d.rock + d.scissors + d.paper;
    return detail
      ? [
          history,
          field(
            "🥊 出拳与得分",
            `石头 ${d.rock} 次 ${d.rockPoints} 分　·　剪刀 ${d.scissors} 次 ${d.scissorsPoints} 分　·　布 ${d.paper} 次 ${d.paperPoints} 分`,
            `${d.rounds} 轮　·　平拳 ${d.ties}　·　超时 ${d.timeouts}`,
            `一招制胜 ${d.single}　·　第七轮决胜 ${d.seventh}`,
          ),
          penalties,
        ]
      : [
          streak,
          field(
            "🎯 对局亮点",
            `零封 ${d.sweeps}　·　被零封 ${d.swept}　·　连平纪录 ${d.maxTies} 轮`,
            `翻盘 ${d.comebacks}　·　被翻盘 ${d.overtaken}`,
          ),
          field(
            `✊ 出拳偏好　·　${top(hands(d)) || "暂无出拳"}`,
            ...hands(d).map(([name, n]) => `${name}　${bar(n, total, 8)}　${ratio(n, total)}`),
          ),
          field("📝 昵称", `成功赐名 ${d.renames}　·　被改名 ${d.renamed}`),
        ];
  }
  if (scope === "devil") {
    return detail
      ? [
          history,
          field(
            "🎲 攻防记录",
            `手动行动 ${v.manual}　·　自动 ${v.auto}　·　最低生命 ${v.games ? v.minHealth : "—"}`,
            `命中对手 ${v.hitOpponent}　·　落空 ${v.missOpponent}　·　对手认输 ${v.surrenderedTo}`,
          ),
          field(
            "🧰 九种道具　·　使用 / 生效",
            ...(Object.keys(items) as DevilItem[]).map(
              (k) => `${items[k]} ${v.items[k] ?? 0}/${v.effects[k] ?? 0}`,
            ),
          ),
          penalties,
        ]
      : [
          streak,
          field(
            "💥 决胜时刻",
            `无伤胜场 ${v.perfect}　·　绝境翻盘 ${v.critical}　·　认输 ${v.quits}`,
            `逆转制胜 ${v.reversed}　·　借物制胜 ${v.stolen}`,
          ),
          field(
            "❤️ 伤害与恢复",
            `造成 ${v.damageDealt}　·　承受 ${v.damageTaken}　·　有效治疗 ${v.healed}`,
          ),
          field(
            "🧰 道具偏好",
            `最常用　**${top(itemUsage(v)) || "暂无使用记录"}**`,
            `偷取 ${v.steals}　·　被偷 ${v.stolenFrom}　·　使用 ${v.tools} 件`,
          ),
        ];
  }
  const delta = t.expectedHits - t.hits;
  return detail
    ? [
        history,
        field(
          "💨 行动记录",
          `存活 ${t.survived} 局　·　无加压 ${t.peaceful} 局　·　传递 ${t.passes} 次`,
          `累计连开 ${t.again}　·　塞入 ${t.bullets} 发　·　空弹 ${t.blanks} 发`,
          `反手 ${t.ripostes}　·　被反手 ${t.riposted}`,
        ),
        field(
          "🤡 退场记录",
          `退出后累计锁名 ${duration(t.clown)}`,
          `累计中弹禁言 ${t.muteCount} 次　·　${duration(t.muted)}`,
        ),
      ]
    : [
        field(
          "🍀 运气值",
          t.shots < 10
            ? `还需 ${10 - t.shots} 枪才能上榜`
            : `**${delta <= -0.005 ? "" : "+"}${(Math.abs(delta) < 0.005 ? 0 : delta).toFixed(2)}**　·　期望中弹 ${t.expectedHits.toFixed(2)} 次`,
          `开枪 ${t.shots}　·　中弹 ${t.hits}（${ratio(t.hits, t.shots)}）　·　哑弹 ${t.duds}`,
        ),
        field(
          "💣 弹巢纪录",
          `最多直面 ${t.faced} 发　·　最多连开 ${t.maxCharge} 次`,
          `加压 ${t.loads}　·　退弹 ${t.unloads}　·　反手淘汰 ${t.riposteKills}`,
        ),
        field("🚪 退场方式", `主动逃跑 ${t.quits} 次　·　实际禁言 ${duration(t.muted)}`),
      ];
}

export function funFacts(p: PlayerRecord) {
  const { duel: d, devil: v, pressure: t } = p;
  const facts: Field[] = [];
  const hand = top(hands(d));
  if (hand)
    facts.push(
      field(
        "✊ 肌肉记忆",
        `最信任的手势是 **${hand}**，${hand.includes("、") ? "各" : "共"}占 ${ratio(Math.max(d.rock, d.scissors, d.paper), d.rock + d.scissors + d.paper)}。`,
      ),
    );
  if (p.targets)
    facts.push(field("📝 本服户籍处", `已经给 **${p.targets}** 名不同成员重新办过户口。`));
  if (v.steals)
    facts.push(field("🧰 注意财物", `偷用了 **${v.steals}** 件道具。建议对手把背包拉链拉好。`));
  if (t.quits)
    facts.push(
      field("🏃 逃生演习", `主动逃跑了 **${t.quits}** 次，大家仍愿意给第 ${t.quits + 1} 次机会。`),
    );
  const time = d.muted + v.muted + t.muted;
  if (time) facts.push(field("🎧 沉浸式收听", `累计获得 **${duration(time)}** 的强制安静时间。`));
  if (p.earned.又是你啊)
    facts.push(field("👋 好巧", "三款游戏里都遇到过同一个对手。下次换个座位试试？"));
  return facts;
}

export function serverFacts(book: Records, scope: RecordScope) {
  const players = Object.values(book.players);
  const sum = (get: (row: PlayerRecord) => number) => players.reduce((n, row) => n + get(row), 0);
  // 每局仅一位发起人。加压局无冠军即为和局，不能按参赛人次求和。
  const counts = games.map((game): [RecordGame, number] => [game, sum((row) => row[game].started)]);
  const total = counts.reduce((n, [, count]) => n + count, 0);
  const people = players.filter((row) => games.some((game) => row[game].games)).length;
  const fields: Field[] = [];
  for (const [game, count] of counts) {
    if (scope !== "all" && scope !== game) continue;
    const users = players.filter((p) => p[game].games).length;
    fields.push(
      field(
        categories[game],
        `有效 ${count} 局　·　${users} 位成员`,
        `${bar(count, total)}　${ratio(count, total)}`,
      ),
    );
    if (scope === "all") continue;
    if (game === "duel")
      fields.push(
        field(
          "✊ 出拳记录",
          `平拳 ${sum((p) => p.duel.ties) / 2} 轮　·　超时 ${sum((p) => p.duel.timeouts)} 轮`,
          `零封 ${sum((p) => p.duel.sweeps)}　·　翻盘 ${sum((p) => p.duel.comebacks)}`,
        ),
      );
    if (game === "devil")
      fields.push(
        field(
          "🩹 救场记录",
          `认输 ${sum((p) => p.devil.quits)}　·　有效治疗 ${sum((p) => p.devil.healed)}　·　无伤胜场 ${sum((p) => p.devil.perfect)}`,
        ),
      );
    if (game === "pressure")
      fields.push(
        field(
          "🤡 退场记录",
          `平局 ${count - sum((p) => p.pressure.wins)} · 主动退出 ${sum((p) => p.pressure.quits)}`,
          `中弹 ${sum((p) => p.pressure.hits)}　·　哑弹 ${sum((p) => p.pressure.duds)}`,
          `退出后锁名累计 ${duration(sum((p) => p.pressure.clown))}`,
        ),
      );
    else
      fields.push(
        field(
          "⚖️ 胜者裁决",
          `主动选择禁言 ${sum((p) => p[game].selected)}　·　系统默认 ${sum((p) => p[game].automatic)}`,
          `成功赐名 ${sum((p) => p[game].renames)} 次`,
        ),
      );
    fields.push(
      field(
        "🔇 实际禁言",
        `${sum((p) => p[game].muteCount)} 次　·　${duration(sum((p) => p[game].muted))}`,
      ),
    );
  }
  if (scope === "all")
    fields.push(
      field(
        "📊 全服趣闻",
        `主动认输 ${sum((p) => p.devil.quits)} 次　·　主动逃跑 ${sum((p) => p.pressure.quits)} 次`,
        `成功改名 ${sum((p) => p.duel.renames + p.devil.renames)} 次`,
        `累计有效禁言 ${duration(sum((p) => p.duel.muted + p.devil.muted + p.pressure.muted))}`,
      ),
    );
  return {
    description: `有效游戏 **${total} 局**　·　不同参与人数 ${people}\n🔥 最受欢迎　**${top(counts.map(([g, n]) => [categories[g], n])) || "等待首局"}**`,
    fields,
  };
}

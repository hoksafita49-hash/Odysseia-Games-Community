import {
  categories,
  colors,
  duration,
  type Field,
  field,
  funFacts,
  profileCards,
  type RecordIdentity,
  ratio,
  serverFacts,
} from "./records-cards.js";
import { bar, member, palette } from "./visual.js";

export { recordIdentity } from "./records-cards.js";

import type { PlayerRecord, RecordScope, Records } from "./records.js";
import { type DevilItem, fresh, items } from "./records.js";
import { guide } from "./records-guide.js";

const labels = { duel: "死斗", devil: "恶魔轮盘", pressure: "加压轮盘", all: "跨游戏综合" };
const scopes = ["duel", "devil", "pressure", "all"] as const;
type Metric = {
  name: string;
  title: string;
  value: (p: PlayerRecord) => number | null;
  format?: (v: number) => string;
  last?: string;
  threshold?: { get: (p: PlayerRecord) => number; min: number };
};
function metric(name: string, title: string, get: (p: PlayerRecord) => number, min = 1): Metric {
  return {
    name,
    title,
    threshold: { get, min },
    value: (p) => {
      const value = get(p);
      return value >= min ? value : null;
    },
  };
}
function percent(v: number) {
  return `${(v * 100).toFixed(1)}%`;
}
function rate(game: "duel" | "devil", title: string): Metric {
  return {
    name: "胜率",
    title,
    format: percent,
    value: (p) => {
      const t = p[game];
      return t.games >= 20 && t.rivals >= 5 ? t.wins / t.games : null;
    },
  };
}
function luck(n: number) {
  return (n >= 0 ? "+" : "") + n.toFixed(2);
}
function minutes(seconds: number) {
  return `${Number((seconds / 60).toFixed(2))} 分钟`;
}
function strongest(p: PlayerRecord) {
  return Math.min(p.duel.wins, p.devil.wins, p.pressure.wins);
}
function played(p: PlayerRecord) {
  return p.duel.games + p.devil.games + p.pressure.games;
}
function muted(p: PlayerRecord) {
  return p.duel.muted + p.devil.muted + p.pressure.muted;
}

const boards: Record<RecordScope, Metric[]> = {
  duel: [
    metric("胜场", "猜拳之王", (p) => p.duel.wins),
    rate("duel", "读心术士"),
    metric("最长连胜", "谁来管管", (p) => p.duel.longest, 3),
    metric("零封", "不给面子", (p) => p.duel.sweeps),
    metric("翻盘", "让你一把", (p) => p.duel.comebacks),
    metric("一招制胜", "懒得换手", (p) => p.duel.single),
    metric("第七轮决胜", "加班冠军", (p) => p.duel.seventh),
    metric("连平", "脑电波同步", (p) => p.duel.maxTies, 2),
  ],
  devil: [
    metric("胜场", "轮盘之主", (p) => p.devil.wins),
    rate("devil", "算无遗策"),
    metric("最长连胜", "下一个", (p) => p.devil.longest, 3),
    metric("无伤胜场", "原装出厂", (p) => p.devil.perfect),
    metric("绝境翻盘", "命硬", (p) => p.devil.critical),
    metric("逆转制胜", "临时改判", (p) => p.devil.reversed),
    metric("借物制胜", "借花献佛", (p) => p.devil.stolen),
    metric("有效治疗", "妙手回春", (p) => p.devil.healed),
  ],
  pressure: [
    metric("冠军次数", "枪王", (p) => p.pressure.wins),
    {
      name: "运气值",
      title: "欧皇",
      last: "非酋",
      format: luck,
      value: ({ pressure: t }) => {
        const v = t.expectedHits - t.hits;
        return t.shots < 10 ? null : Math.abs(v) < 0.005 ? 0 : v;
      },
    },
    metric("参与场次", "", (p) => p.pressure.games),
    metric("开枪次数", "", (p) => p.pressure.shots),
    metric("加压塞入子弹数", "压力大师", (p) => p.pressure.bullets),
    metric("单局最多连开", "连开狂魔", (p) => p.pressure.maxCharge, 2),
    metric("累计连开次数", "", (p) => p.pressure.again),
    metric("最高直面子弹数", "不怕死之人", (p) => p.pressure.faced, 2),
    metric("中弹次数", "铁头娃", (p) => p.pressure.hits),
    metric("哑弹次数", "哑弹之神", (p) => p.pressure.duds),
    metric("逃跑次数", "逃跑艺术家", (p) => p.pressure.quits),
    { ...metric("累计禁言时长", "牢底坐穿", (p) => p.pressure.muted, 60), format: minutes },
    metric("存活场次", "", (p) => p.pressure.survived),
  ],
  all: [
    metric("全能", "三界扛把子", strongest),
    metric("单日三胜", "三桌通吃", (p) => p.tripleDays),
    metric(
      "同桌人数",
      "全服老熟人",
      (p) => (p.duel.games && p.devil.games && p.pressure.games ? p.met : 0),
      5,
    ),
    metric("赐名", "户籍管理员", (p) => p.targets, 3),
    { ...metric("禁言时长", "金牌听众", muted, 300), format: minutes },
  ],
};

// 只使用单调计数、历史峰值和已锁定事件，后续失利不会撤回个人成就。
function achievements(p: PlayerRecord, scope: RecordScope, includeLocked = false) {
  const { duel: d, devil: v, pressure: t, earned: e } = p;
  const list: Record<RecordScope, Record<string, unknown>> = {
    duel: {
      初来乍打: d.wins,
      石头到底: e.石头到底,
      剪刀手: e.剪刀手,
      包治百病: e.包治百病,
      全都要: e.全都要,
      复制粘贴: d.maxTies >= 3,
      半场开香槟: d.comebacks,
      下班前一分钟: e.下班前一分钟,
      今天轮到我: e.今天轮到我,
      一只手数不过来: d.longest >= 6,
    },
    devil: {
      第一张收据: v.wins,
      毫发无伤: v.perfect,
      就剩一格: e.就剩一格,
      先别发战报: v.critical,
      借来不还: e.借来不还,
      改写结局: v.reversed,
      过期也管用: e.过期也管用,
      退货成功: e.退货成功,
      工具箱: e.工具箱,
      省着下局用: e.省着下局用,
    },
    pressure: {
      初次上膛: t.games,
      常客: t.games >= 10,
      百枪老兵: t.shots >= 100,
      和平主义者: t.peaceful >= 5,
      六发全满: t.faced >= 6,
      三冠王: t.wins >= 3,
      老兵不死: t.survived >= 5,
      向死而生: t.hits >= 10,
      五连开: t.maxCharge >= 5,
      赌徒: t.loads >= 25,
      一小时监禁: t.muted >= 3600,
      次品鉴定师: t.duds >= 10,
      拆弹专家: t.unloads >= 10,
      玉石俱焚: t.riposteKills >= 5,
    },
    all: {
      挨桌坐坐: Math.min(d.games, v.games, t.games) >= 1,
      一个都没落下: strongest(p) >= 1,
      没有短板: strongest(p) >= 10,
      赶场王: p.tripleDays,
      又是你啊: e.又是你啊,
      礼尚往来: e.礼尚往来,
      三种输法: d.swept && v.beaten && t.hits,
      本服常住人口: played(p) >= 100 && Math.min(d.games, v.games, t.games) >= 20,
    },
  };
  return Object.keys(list[scope]).filter((k) => includeLocked || list[scope][k]);
}

type Rank = { id: string; value: number; games: number };
function entry(m: Metric, scope: RecordScope, id: string, row: PlayerRecord): Rank | null {
  const value = m.value(row);
  if (value === null) return null;
  return { id, value, games: scope === "all" ? played(row) : row[scope].games };
}
function compare(a: Rank, b: Rank, lowest = false) {
  return (
    (lowest ? a.value - b.value : b.value - a.value) ||
    b.games - a.games ||
    a.id.localeCompare(b.id)
  );
}

// 独占称号随最新榜首转移。只考察查询对象有资格竞争的项目，不创建全服称号墙。
function titles(book: Records, scope: RecordScope, user: string, p: PlayerRecord) {
  const held: string[] = [];
  for (const m of boards[scope]) {
    if (!m.title) continue;
    const mine = entry(m, scope, user, p);
    if (!mine || (m.last && mine.value === 0)) continue;
    const lowest = !!m.last && mine.value < 0;
    const title = lowest ? m.last : m.title;
    if (!title) continue;
    let first = true;
    for (const [id, row] of Object.entries(book.players)) {
      if (id === user) continue;
      const other = entry(m, scope, id, row);
      if (other && compare(other, mine, lowest) < 0) {
        first = false;
        break;
      }
    }
    if (first) held.push(title);
  }
  return held;
}

export function boardNames(scope: RecordScope): string[] {
  return boards[scope].map((m) => m.name);
}

/** 仅供私密交互回复。榜号和页码均从 1 开始。 */
function rankings(book: Records, scope: RecordScope, m: Metric) {
  const rows: Rank[] = [];
  for (const [id, row] of Object.entries(book.players)) {
    const item = entry(m, scope, id, row);
    if (item) rows.push(item);
  }
  return rows.sort((a, b) => compare(a, b));
}
export function recordBoard(
  book: Records,
  scope: RecordScope,
  index = 1,
  page = 1,
  viewer?: string,
  ranked?: Rank[],
): string {
  const menu = boardNames(scope)
    .map((name, i) => `${String(i + 1)} ${name}`)
    .join(" · ");
  const m = boards[scope][index - 1];
  if (!m || !Number.isInteger(index)) return `请选择榜号\n${menu}`;
  const rows = ranked ?? rankings(book, scope, m);
  const pages = Math.max(1, Math.ceil(rows.length / 10));
  if (!Number.isInteger(page) || page < 1 || page > pages) return `请填写 1 至 ${pages} 的页码。`;
  const start = (page - 1) * 10;
  const lines = [`**${labels[scope]} · ${m.name}历史榜**　${page}/${pages}`];
  if (m.name === "胜率") lines.push("至少完成 20 局并与 5 位不同对手交手。");
  if (m.last) lines.push("至少开枪 10 次，按期望中弹数减实际中弹数排名。");
  if (scope === "all" && index === 1) lines.push("取三款游戏中最低的胜场数。");
  if (rows.length === 0) lines.push("暂无符合条件的记录。");
  rows.slice(start, start + 10).forEach(({ id, value }, i) => {
    lines.push(`${String(start + i + 1)}. <@${id}>　${m.format?.(value) ?? value}`);
  });
  if (viewer) {
    const own = rows.findIndex((r) => r.id === viewer);
    lines.push(own === -1 ? "你尚未上榜。" : `你的排名　${own + 1} / ${rows.length}`);
    return lines.join("\n");
  }
  return `${lines.join("\n")}\n\n${menu}`;
}

function overview(p: PlayerRecord, scope: RecordScope): string {
  if (scope === "all")
    return [
      `完成 ${played(p)} 局 · 全能成绩 ${strongest(p)} · 同日三胜 ${p.tripleDays} 天`,
      ...(["duel", "devil", "pressure"] as const).map(
        (g) =>
          `${labels[g]}　${p[g].wins}${g === "pressure" ? " 冠 · 夺冠率" : " 胜 · 胜率"} ${p[g].games ? percent(p[g].wins / p[g].games) : "—"}`,
      ),
      `赐名 ${p.duel.renames + p.devil.renames} 次 · 被改名 ${p.duel.renamed + p.devil.renamed} 次`,
      `不同对手 ${p.met} 人 · 改名对象 ${p.targets} 人 · 累计禁言 ${minutes(muted(p))}`,
    ].join("\n");
  const s = p[scope];
  const lines = [
    `参与 ${s.games} · 有效 ${s.games} · 胜 ${s.wins} · 负 ${s.losses} · 不同对手 ${s.rivals}`,
  ];
  if (scope === "duel") {
    const d = p.duel;
    lines.push(
      `零封 ${d.sweeps} · 翻盘 ${d.comebacks} · 单一手势胜 ${d.single} · 第七轮胜 ${d.seventh} · 连平纪录 ${d.maxTies}`,
      `石头 ${d.rock} 次 ${d.rockPoints} 分 · 剪刀 ${d.scissors} 次 ${d.scissorsPoints} 分 · 布 ${d.paper} 次 ${d.paperPoints} 分`,
      `共 ${d.rounds} 轮 · 平拳 ${d.ties} · 超时 ${d.timeouts} · 被零封 ${d.swept} · 被翻盘 ${d.overtaken}`,
      `主动发起 ${d.started} · 接受挑战 ${d.games - d.started}`,
    );
  } else if (scope === "devil") {
    const v = p.devil;
    lines.push(
      `无伤胜 ${v.perfect} · 绝境翻盘 ${v.critical} · 逆转制胜 ${v.reversed} · 借用取胜 ${v.stolen}`,
      `主动认输 ${v.quits} · 对手认输 ${v.surrenderedTo} · 手动行动 ${v.manual} · 自动行动 ${v.auto}`,
      `命中对手 ${v.hitOpponent} · 落空 ${v.missOpponent} · 造成伤害 ${v.damageDealt} · 承受伤害 ${v.damageTaken}`,
      `历史最低生命 ${v.games ? v.minHealth : "—"} · 有效治疗 ${v.healed} · 偷取 ${v.steals} · 被偷 ${v.stolenFrom}`,
      `道具（使用/生效）　${(Object.keys(items) as DevilItem[]).map((i) => `${items[i]} ${v.items[i] ?? 0}/${v.effects[i] ?? 0}`).join(" · ")}`,
    );
  } else {
    const t = p.pressure;
    const delta = t.expectedHits - t.hits;
    const lucky =
      t.shots < 10
        ? `还需 ${10 - t.shots} 枪`
        : `${luck(Math.abs(delta) < 0.005 ? 0 : delta)}（预计中弹 ${t.expectedHits.toFixed(2)} 枪）`;
    lines.push(
      `存活 ${t.survived} · 开枪 ${t.shots} · 中弹 ${t.hits}（${t.shots ? percent(t.hits / t.shots) : "—"}）· 空弹 ${t.blanks} · 哑弹 ${t.duds}`,
      `加压 ${t.loads} · 塞入 ${t.bullets} · 无加压 ${t.peaceful} 场 · 传递 ${t.passes} · 逃跑 ${t.quits}`,
      `直面最多 ${t.faced} 发 · 连开 ${t.again} · 最多连开 ${t.maxCharge} · 运气值 ${lucky}`,
      `退弹 ${t.unloads} · 反手 ${t.ripostes} · 反手击杀 ${t.riposteKills} · 被反手 ${t.riposted}`,
      `夺冠率 ${s.games ? percent(s.wins / s.games) : "—"} · 退出后锁名累计 ${minutes(t.clown)}`,
    );
  }
  if (scope !== "pressure")
    lines.push(
      `胜率 ${s.games ? percent(s.wins / s.games) : "—"} · 连胜 ${s.streak} · 最长连胜 ${s.longest} · 连败 ${s.losing} · 最长连败 ${s.worst}`,
    );
  if (scope !== "pressure") lines.push(`主动选择禁言 ${s.selected} · 自动裁决 ${s.automatic}`);
  lines.push(`实际禁言 ${minutes(s.muted)} · 被改名 ${s.renamed} 次 · 为他人改名 ${s.renames} 次`);
  return lines.join("\n");
}
export function recordProfile(book: Records, user: string, scope: RecordScope = "all"): string {
  const p = book.players[user];
  if (!p || !Object.hasOwn(book.players, user)) return "该成员暂无战绩。";
  const sections = [`<@${user}> 的历史战绩`];
  for (const current of scope === "all" ? scopes : [scope]) {
    const held = titles(book, current, user, p);
    const earned = achievements(p, current);
    sections.push(
      [
        `**${labels[current]}**`,
        overview(p, current),
        `独占称号　${held.join("、") || "暂无"}`,
        `成就称号　${earned.join("、") || "暂无"}`,
      ].join("\n"),
    );
  }
  return sections.join("\n\n");
}

const kinds = ["profile", "board", "statistics", "exclusive", "achievements", "fun"] as const;
export type RecordKind = (typeof kinds)[number];
export function isRecordKind(kind: unknown): kind is RecordKind {
  return kinds.some((k) => k === kind);
}

const units: Record<string, string> = {
  胜场: "胜",
  最长连胜: "连胜",
  连平: "轮",
  无伤胜场: "胜",
  有效治疗: "点",
  冠军次数: "冠",
  参与场次: "场",
  开枪次数: "枪",
  加压塞入子弹数: "发",
  最高直面子弹数: "发",
  存活场次: "场",
  全能: "胜",
  单日三胜: "天",
  同桌人数: "人",
  赐名: "人",
};
function score(m: Metric, value: number) {
  if (m.format === minutes) return duration(value);
  if (m.last) return `${luck(value)} 点`;
  return m.format?.(value) ?? `${value} ${units[m.name] ?? "次"}`;
}
function progress(m: Metric, p: PlayerRecord, scope: RecordScope) {
  if (m.last) return `开枪 ${p.pressure.shots} / 10 次，按期望中弹数减实际中弹数排名`;
  if (m.name === "胜率" && (scope === "duel" || scope === "devil")) {
    const t = p[scope];
    return `有效对局 ${t.games} / 20 场　·　不同对手 ${t.rivals} / 5 人`;
  }
  if (m.name === "同桌人数")
    return `对手 ${p.met} / 5 人　·　参与 ${scopes.filter((s) => s !== "all" && p[s].games).length} / 3 款`;
  if (m.name === "全能")
    return `各需 1 胜　·　死斗 ${p.duel.wins}　恶魔 ${p.devil.wins}　加压 ${p.pressure.wins}`;
  const { get, min } = m.threshold ?? { get: () => 0, min: 1 };
  return `${m.name} ${score(m, get(p))}　·　至少 ${score(m, min)}`;
}

function achievementProgress(title: string, p: PlayerRecord) {
  const { duel: d, devil: v, pressure: t } = p;
  const thresholds: Record<string, [number, number]> = {
    初来乍打: [d.wins, 1],
    一只手数不过来: [d.longest, 6],
    第一张收据: [v.wins, 1],
    初次上膛: [t.games, 1],
    常客: [t.games, 10],
    百枪老兵: [t.shots, 100],
    和平主义者: [t.peaceful, 5],
    三冠王: [t.wins, 3],
    老兵不死: [t.survived, 5],
    向死而生: [t.hits, 10],
    赌徒: [t.loads, 25],
    次品鉴定师: [t.duds, 10],
    拆弹专家: [t.unloads, 10],
    玉石俱焚: [t.riposteKills, 5],
    三种输法: [[d.swept, v.beaten, t.hits].filter(Boolean).length, 3],
  };
  const n = thresholds[title];
  if (n) return `${bar(n[0], n[1], 6)}　${n[0]} / ${n[1]}`;
  if (title === "一小时监禁") return `${bar(t.muted, 3600, 6)}　${duration(t.muted)} / 1 小时`;
  if (title === "一个都没落下" || title === "没有短板")
    return `⚔️ ${d.wins} 胜　🎲 ${v.wins} 胜　🔫 ${t.wins} 冠`;
  if (title === "挨桌坐坐" || title === "本服常住人口")
    return `${played(p)} 局　·　⚔️ ${d.games}　🎲 ${v.games}　🔫 ${t.games}`;
  return "";
}

type Button = { type: 2; style: 1 | 2; custom_id: string; label: string; disabled: boolean };
type Selector = {
  type: 3;
  custom_id: string;
  placeholder: string;
  options: { label: string; value: string; default: boolean }[];
};
type Row = { type: 1; components: (Button | Selector)[] };
type Embed = {
  author: RecordIdentity;
  title: string;
  color: number;
  description: string;
  fields: Field[];
  footer: { text: string };
};

// 仅供查询者私密回复。沿用旧榜号，末两位是榜号或筛选号，高位是从零起的页码。
export function recordPage(
  book: Records,
  viewer: string,
  subject: string,
  scope: RecordScope,
  kind: RecordKind,
  index: number,
  identity: RecordIdentity = { name: "成员档案" },
) {
  const personal = kind !== "statistics" && kind !== "board";
  const components: Row[] = [];
  const embed: Embed = {
    author: identity,
    title: "",
    color: colors[scope],
    description: "",
    fields: [],
    footer: { text: "全服历史累计 · 仅你可见" },
  };
  const result = {
    content: personal ? `-# ${member(subject)} · 仅你可见` : "-# 全服历史数据 · 仅你可见",
    embeds: [embed],
    components,
  };
  const make = (g: RecordScope, k: RecordKind, n: number) =>
    `mr:${viewer}:${subject}:${g}:${k}:${n}`;
  const button = (
    label: string,
    k: RecordKind,
    n = 1,
    g: RecordScope = scope,
    active = false,
  ): Button => ({
    type: 2,
    label,
    custom_id: make(g, k, n),
    style: active ? 1 : 2,
    disabled: active,
  });
  const row = (...buttons: Button[]) => components.push({ type: 1, components: buttons });
  const key = index > 0 ? index % 100 : 1;
  const offset = Math.max(0, Math.floor(index / 100));
  const album = kind === "exclusive" || kind === "achievements";
  const filter = album && key >= 1 && key <= 3 ? key : 1;
  const paginate = (page: number, pages: number, id: number) => {
    if (pages <= 1) return;
    row(
      ...(page > 0 ? [button("◀ 上一页", kind, (page - 1) * 100 + id)] : []),
      ...(page + 1 < pages ? [button("下一页 ▶", kind, (page + 1) * 100 + id)] : []),
    );
  };
  if (kind !== "fun")
    row(
      ...(["all", "duel", "devil", "pressure"] as const).map((g) =>
        // 已选控件也要有独立编号，避免与返回首页或筛选键重名。
        button(categories[g], kind, g === scope ? 99 : filter, g, g === scope),
      ),
    );
  const home = button("🏠 个人战绩", "profile");
  const stats = button("📈 本服统计", "statistics");
  const rank = button("🏆 排行榜", "board");
  const collection = button("🎖️ 称号册", "achievements");
  if (kind === "statistics") {
    embed.title = `📊 本服统计 · ${categories[scope]}`;
    Object.assign(embed, serverFacts(book, scope));
    embed.footer.text = "进度条为该游戏占全服总局数的比例";
    row(home, rank);
    return result;
  }
  if (kind === "board") {
    const m = boards[scope][key - 1];
    if (!m || !Number.isSafeInteger(index)) {
      embed.title = "请选择有效的榜单。";
      row(home, rank);
      return result;
    }
    const rows = rankings(book, scope, m);
    const pages = Math.max(1, Math.ceil(rows.length / 10));
    const page = Math.min(pages - 1, offset);
    const start = page * 10;
    const own = rows.findIndex((r) => r.id === viewer);
    const mine = rows[own];
    const medals = ["🥇", "🥈", "🥉"];
    const lines = rows.slice(start, start + 10).map(({ id, value }, i) => {
      const pos = start + i;
      const line = `${medals[pos] ?? `#${pos + 1}`} ${member(id)}　·　${score(m, value)}`;
      return pos === 0 ? `**${line}**` : line;
    });
    embed.color = palette.gold;
    embed.title = `🏆 ${categories[scope]} · 历史${m.name}榜`;
    embed.description = lines.join("\n") || "榜首的椅子还没坐热。来拿下第一笔纪录？";
    embed.fields.push(
      mine
        ? field(
            `📍 你的排名　#${own + 1} / ${rows.length}`,
            `当前成绩　**${score(m, mine.value)}**`,
          )
        : field("📍 你还未上榜 · 门槛与进度", progress(m, book.players[viewer] ?? fresh(), scope)),
    );
    embed.footer.text = `第 ${page + 1} / ${pages} 页　·　${m.name === "全能" ? "取三款最低胜场" : m.last ? "运气值为期望中弹数减实际中弹数" : "每页 10 人"}`;
    const options = boardNames(scope).map((name, i) => ({
      label: `${name}榜`,
      value: String(i + 1),
      default: key === i + 1,
    }));
    components.push({
      type: 1,
      components: [
        { type: 3, custom_id: make(scope, kind, 0), placeholder: "切换排行榜", options },
      ],
    });
    paginate(page, pages, key);
    row(home, stats);
    return result;
  }
  const p = book.players[subject] ?? fresh();
  if (kind === "fun") {
    embed.title = "📊 趣味统计";
    embed.color = palette.purple;
    embed.fields = funFacts(p);
    embed.description = embed.fields.length
      ? "从真实战绩里，捞出几条有意思的记录。"
      : "还没攒够这类趣闻，等下一局再来看看。";
    row(home, rank, collection);
    return result;
  }
  const showTotals = scope === "all" || album;
  const held = showTotals ? scopes.flatMap((g) => titles(book, g, subject, p)) : [];
  const earned = showTotals ? scopes.flatMap((g) => achievements(p, g)) : [];
  const total = `👑 当前独占 **${held.length} / 31**　·　🎖️ 已获成就 **${earned.length} / 42**\n${bar(earned.length, 42)}　${ratio(earned.length, 42)}`;
  if (album) {
    const unique = kind === "exclusive";
    const owned = unique ? held : earned;
    const names = unique
      ? boards[scope].flatMap((m) => (m.last ? [m.title, m.last] : m.title ? [m.title] : []))
      : achievements(p, scope, true);
    const matches = names.filter((name) => filter === 1 || owned.includes(name) === (filter === 2));
    const pages = Math.max(1, Math.ceil(matches.length / 4));
    const page = Math.min(offset, pages - 1);
    embed.title = `${unique ? "👑 独占称号" : "🎖️ 成就称号"} · ${categories[scope]}收藏册`;
    embed.description = total;
    embed.color = unique ? palette.gold : palette.purple;
    for (const title of matches.slice(page * 4, page * 4 + 4)) {
      const entry = guide[title];
      if (!entry) continue;
      const [icon, intro, condition] = entry;
      const m = unique
        ? boards[scope].find((item) => item.title === title || item.last === title)
        : undefined;
      const value = m?.value(p);
      const info = m
        ? value === null || value === undefined
          ? progress(m, p, scope)
          : `当前成绩　${score(m, value)}`
        : achievementProgress(title, p);
      const state = owned.includes(title) ? (unique ? "👑 当前独占" : "✅ 已获得") : "🔒 未获得";
      embed.fields.push(
        field(
          `${icon} ${title}　·　${state}`,
          `> ${intro}`,
          `获取条件　${condition}`,
          ...(info ? [info] : []),
        ),
      );
    }
    if (!matches.length) embed.description += "\n\n当前筛选下还没有称号。试试切换分类。";
    const tip =
      scope === "duel"
        ? "技巧纪录要求每轮双方均出拳"
        : scope === "devil"
          ? "特殊胜利须双方手动行动、赢家无自动行动且对手未认输"
          : unique
            ? "随当前排名更新"
            : "达成后永久保留";
    embed.footer.text = `第 ${page + 1} / ${pages} 页 · ${tip}`;
    const alternate = unique ? "achievements" : "exclusive";
    row(button(unique ? "🎖️ 成就称号" : "👑 独占称号", alternate, filter), home);
    row(
      ...["全部", "已获得", "未获得"].map((s, i) =>
        button(s, kind, filter === i + 1 ? 98 : i + 1, scope, filter === i + 1),
      ),
    );
    paginate(page, pages, filter);
    return result;
  }
  const detail = index === 2;
  embed.title = scope === "all" ? "🏆 小游戏档案" : `${categories[scope]} · 个人战绩`;
  if (scope === "all") {
    embed.description = `🎮 累计参与 **${played(p)} 局**　·　🏅 胜场及冠军 **${p.duel.wins + p.devil.wins + p.pressure.wins} 次**\n${total}`;
  } else {
    const s = p[scope];
    embed.description = `🎮 **${s.games} 场**　·　${s.wins} ${scope === "pressure" ? "冠" : `胜　·　${s.losses} 负`}　·　${scope === "pressure" ? "夺冠率" : "胜率"} **${ratio(s.wins, s.games)}**`;
  }
  embed.fields = profileCards(p, scope, detail);
  if (!detail && scope === "all")
    embed.fields.push(field("👑 当前独占", held.join("　·　") || "暂无独占称号"));
  embed.footer.text = detail ? "详细数据 · 2 / 2" : "战绩概览 · 1 / 2";
  row(
    button(detail ? "◀ 概览" : "详细数据 ▶", "profile", detail ? 1 : 2),
    rank,
    collection,
    button("📊 趣味统计", "fun"),
  );
  return result;
}

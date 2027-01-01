import type { PlayerRecord, RecordScope, Records } from "./records.js";
import { type DevilItem, fresh, items, type RecordGame } from "./records.js";
import { titleGuide } from "./records-guide.js";

const labels = { duel: "死斗", devil: "恶魔轮盘", pressure: "加压轮盘", all: "跨游戏综合" };
const scopes = ["duel", "devil", "pressure", "all"] as const;
type Metric = {
  name: string;
  title: string;
  value: (p: PlayerRecord) => number | null;
  format?: (v: number) => string;
  last?: string;
};
function metric(name: string, title: string, get: (p: PlayerRecord) => number, min = 1): Metric {
  return {
    name,
    title,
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
export type RecordKind = "profile" | "board" | "statistics";
const menus: Record<RecordKind, string> = {
  profile: "成员战绩",
  board: "历史排行榜",
  statistics: "全服统计",
};
function statistics(book: Records, scope: RecordScope) {
  const players = Object.values(book.players);
  const lines = ["**本服历史统计**"];
  if (scope === "all") lines.push(`不同参与人数 ${players.filter((p) => played(p) > 0).length}`);
  for (const game of ["duel", "devil", "pressure"] as RecordGame[]) {
    if (scope !== "all" && scope !== game) continue;
    const sum = (get: (p: PlayerRecord) => number) => players.reduce((n, p) => n + get(p), 0);
    // 每局只有一名发起人，平局也照计。不同席位数的房间不可用参赛人次直接求和。
    const count = sum((p) => p[game].started);
    const users = players.filter((p) => p[game].games).length;
    lines.push(`**${labels[game]}**　有效 ${count} 局 · ${users} 位成员`);
    if (game === "duel")
      lines.push(
        `平拳 ${sum((p) => p.duel.ties) / 2} 轮 · 超时 ${sum((p) => p.duel.timeouts)} 轮 · 零封 ${sum((p) => p.duel.sweeps)} · 翻盘 ${sum((p) => p.duel.comebacks)}`,
      );
    if (game === "devil")
      lines.push(
        `认输 ${sum((p) => p.devil.quits)} · 有效治疗 ${sum((p) => p.devil.healed)} · 无伤胜场 ${sum((p) => p.devil.perfect)}`,
      );
    if (game === "pressure")
      lines.push(
        `平局 ${count - sum((p) => p.pressure.wins)} · 主动退出 ${sum((p) => p.pressure.quits)} · 中弹 ${sum((p) => p.pressure.hits)} · 哑弹 ${sum((p) => p.pressure.duds)} · 退出后锁名累计 ${minutes(sum((p) => p.pressure.clown))}`,
      );
    else
      lines.push(
        `主动选择禁言 ${sum((p) => p[game].selected)} · 系统默认裁决 ${sum((p) => p[game].automatic)} · 成功赐名 ${sum((p) => p[game].renames)}`,
      );
    lines.push(
      `实际禁言 ${sum((p) => p[game].muteCount)} 次 · 累计 ${minutes(sum((p) => p[game].muted))}`,
    );
  }
  return lines.join("\n");
}

function profilePage(book: Records, subject: string, scope: RecordScope) {
  const p = book.players[subject] ?? fresh();
  const held = titles(book, scope, subject, p);
  const earned = achievements(p, scope);
  const exclusive = boards[scope].flatMap((m) =>
    m.last ? [m.title, m.last] : m.title ? [m.title] : [],
  );
  return [
    `**${labels[scope]} · <@${subject}> 的历史战绩**`,
    overview(p, scope),
    "✅ 已获得　🔒 未获得",
    titleGuide(scope, exclusive, achievements(p, scope, true), [...held, ...earned]),
  ].join("\n");
}

type Button = { type: 2; style: 2; custom_id: string; label: string };
type Selector = {
  type: 3;
  custom_id: string;
  placeholder: string;
  options: { label: string; value: string; default: boolean }[];
};
type Row = { type: 1; components: (Button | Selector)[] };
/** 仅供原查询者的私密交互。榜号占末两位，前部为从零起算的分页偏移。 */
export function recordPage(
  book: Records,
  viewer: string,
  subject: string,
  scope: RecordScope,
  kind: RecordKind,
  index: number,
) {
  const make = (game: RecordScope, mode: RecordKind, n: number) =>
    `mr:${viewer}:${subject}:${game}:${mode}:${n}`;
  const button = (label: string, custom_id: string): Button => ({
    type: 2,
    style: 2,
    label,
    custom_id,
  });
  const components: Row[] = [
    {
      type: 1,
      components: scopes.filter((g) => g !== scope).map((g) => button(labels[g], make(g, kind, 1))),
    },
    {
      type: 1,
      components: (Object.keys(menus) as RecordKind[])
        .filter((k) => k !== kind)
        .map((k) => button(menus[k], make(scope, k, 1))),
    },
  ];
  if (kind === "profile") return { content: profilePage(book, subject, scope), components };
  if (kind === "statistics") return { content: statistics(book, scope), components };
  const key = index > 0 ? index % 100 : 1;
  const m = boards[scope][key - 1];
  if (!m || !Number.isSafeInteger(index)) return { content: "请选择有效的榜单。", components };
  const rows = rankings(book, scope, m);
  const pages = Math.max(1, Math.ceil(rows.length / 10));
  const page = Math.min(pages, Math.max(1, Math.floor(index / 100) + 1));
  const options = boardNames(scope).map((label, i) => ({
    label,
    value: String(i + 1),
    default: i + 1 === key,
  }));
  components.push({
    type: 1,
    components: [{ type: 3, custom_id: make(scope, kind, 0), placeholder: "切换榜单", options }],
  });
  const pager: Button[] = [];
  if (page > 1) pager.push(button("上一页", make(scope, kind, (page - 2) * 100 + key)));
  if (page < pages) pager.push(button("下一页", make(scope, kind, page * 100 + key)));
  if (pager.length) components.push({ type: 1, components: pager });
  return { content: recordBoard(book, scope, key, page, viewer, rows), components };
}

// 只接收主持器的终局统计与惩罚成功回执。不存手牌、动作顺序、昵称或 Discord 原消息。
import { isId } from "../config.js";

export {
  boardNames,
  type RecordKind,
  recordBoard,
  recordPage,
  recordProfile,
} from "./records-view.js";

export const items = {
  handcuffs: "手铐",
  adrenaline: "肾上腺素",
  saw: "手锯",
  magnifier: "放大镜",
  inverter: "逆转器",
  phone: "手机",
  beer: "啤酒",
  cigarette: "香烟",
  medicine: "过期药",
} as const;
export type DevilItem = keyof typeof items;
type ItemCounts = Partial<Record<DevilItem, number>>;

export type RecordGame = "duel" | "devil" | "pressure";
export type RecordScope = RecordGame | "all";
export type PlayerStats = {
  rockPoints?: number;
  scissorsPoints?: number;
  paperPoints?: number;
  ties?: number;
  timeouts?: number;
  manual?: number;
  auto?: number;
  hitOpponent?: number;
  missOpponent?: number;
  damageDealt?: number;
  minHealth?: number;
  steals?: number;
  stolenFrom?: number;
  items?: ItemCounts;
  effects?: ItemCounts;
  rock?: number;
  paper?: number;
  scissors?: number;
  points?: number;
  rounds?: number;
  maxTies?: number;
  comeback?: boolean;
  health?: number;
  damageTaken?: number;
  healed?: number;
  tools?: number;
  kinds?: number;
  ejected?: number;
  critical?: boolean;
  reversed?: boolean;
  stolen?: boolean;
  stolenSaw?: boolean;
  medicine?: boolean;
  defeated?: boolean;
  survived?: number;
  shots?: number;
  hits?: number;
  blanks?: number;
  duds?: number;
  loads?: number;
  bullets?: number;
  again?: number;
  passes?: number;
  quits?: number;
  maxCharge?: number;
  faced?: number;
  expectedHits?: number;
  unloads?: number;
  ripostes?: number;
  riposteKills?: number;
  riposted?: number;
};

type Result = {
  game: RecordGame;
  done: boolean;
  cancelled?: boolean;
  surrendered?: boolean;
  aborted?: boolean;
  test?: boolean;
  simulated?: boolean;
  players: readonly string[];
  winner?: string | undefined;
  loser?: string | undefined;
  stats: Readonly<Record<string, PlayerStats>>;
};

const games = { duel: 1, devil: 2, pressure: 4 };
const common = () => ({
  games: 0,
  wins: 0,
  losses: 0,
  streak: 0,
  longest: 0,
  losing: 0,
  worst: 0,
  muted: 0,
  renamed: 0,
  renames: 0,
  quits: 0,
  rivals: 0,
  muteCount: 0,
  selected: 0,
  automatic: 0,
  started: 0,
});
type Summary = ReturnType<typeof common>;

export function fresh() {
  return {
    duel: {
      ...common(),
      sweeps: 0,
      swept: 0,
      comebacks: 0,
      overtaken: 0,
      rockPoints: 0,
      paperPoints: 0,
      scissorsPoints: 0,
      ties: 0,
      timeouts: 0,
      single: 0,
      seventh: 0,
      maxTies: 0,
      rock: 0,
      paper: 0,
      scissors: 0,
      rounds: 0,
    },
    devil: {
      ...common(),
      perfect: 0,
      critical: 0,
      reversed: 0,
      stolen: 0,
      healed: 0,
      tools: 0,
      beaten: 0,
      surrenderedTo: 0,
      manual: 0,
      auto: 0,
      hitOpponent: 0,
      missOpponent: 0,
      damageDealt: 0,
      damageTaken: 0,
      minHealth: 4,
      steals: 0,
      stolenFrom: 0,
      items: {} as ItemCounts,
      effects: {} as ItemCounts,
    },
    pressure: {
      ...common(),
      survived: 0,
      clown: 0,
      shots: 0,
      hits: 0,
      blanks: 0,
      duds: 0,
      loads: 0,
      bullets: 0,
      again: 0,
      passes: 0,
      maxCharge: 0,
      faced: 0,
      expectedHits: 0,
      unloads: 0,
      ripostes: 0,
      riposteKills: 0,
      riposted: 0,
      peaceful: 0,
    },
    // 每个对手只保留游戏种类与上次死斗是否失利，供跨局成就判断。
    peers: {} as Record<string, { played: number; renamed: number; lost: boolean }>,
    winDays: {} as Record<string, number>,
    tripleDays: 0,
    met: 0,
    targets: 0,
    earned: {} as Record<string, true>,
  };
}
export type PlayerRecord = ReturnType<typeof fresh>;
export type Records = {
  players: Record<string, PlayerRecord>;
  receipts: Record<string, true>;
};
export function emptyRecords(): Records {
  return { players: {}, receipts: {} };
}

function peer(r: PlayerRecord, id: string) {
  r.peers[id] ??= { played: 0, renamed: 0, lost: false };
  return r.peers[id];
}
function unlock(r: PlayerRecord, title: string, condition: unknown) {
  if (condition) r.earned[title] = true;
}

function player(b: Records, user: string) {
  b.players[user] ??= fresh();
  return b.players[user];
}

function score(t: Summary, won: boolean, lost: boolean) {
  t.games++;
  if (won) t.wins++;
  if (lost) t.losses++;
  t.streak = won ? t.streak + 1 : 0;
  t.longest = Math.max(t.longest, t.streak);
  t.losing = lost ? t.losing + 1 : 0;
  t.worst = Math.max(t.worst, t.losing);
}

function everyRound(s: PlayerStats) {
  return (
    !s.timeouts && !!s.rounds && (s.rock ?? 0) + (s.scissors ?? 0) + (s.paper ?? 0) === s.rounds
  );
}
function countDuel(
  r: PlayerRecord,
  s: PlayerStats,
  other: PlayerStats,
  id: string,
  won: boolean,
  lost: boolean,
) {
  const t = r.duel;
  const p = peer(r, id);
  for (const k of [
    "rock",
    "paper",
    "scissors",
    "rounds",
    "rockPoints",
    "paperPoints",
    "scissorsPoints",
    "timeouts",
    "ties",
  ] as const)
    t[k] += s[k] ?? 0;
  const revenge = p.lost;
  p.lost = lost;
  if (!everyRound(s) || !everyRound(other) || s.rounds !== other.rounds) return;
  if (lost && other.comeback && other.points === 2 && s.points === 1) t.overtaken++;
  t.maxTies = Math.max(t.maxTies, s.maxTies ?? 0);
  if (lost && s.points === 0 && other.points === 2) t.swept++;
  if (won) {
    const kinds = [s.rock, s.paper, s.scissors].filter(Boolean).length;
    if (s.points === 2 && other.points === 0) {
      t.sweeps++;
      unlock(r, "今天轮到我", revenge);
    }
    const comeback = s.comeback && s.points === 2 && other.points === 1;
    if (comeback) t.comebacks++;
    if (s.rounds === 7) t.seventh++;
    const single = kinds === 1;
    if (single) t.single++;
    unlock(r, "石头到底", single && s.rock);
    unlock(r, "剪刀手", single && s.scissors);
    unlock(r, "包治百病", single && s.paper);
    unlock(r, "全都要", kinds === 3);
    unlock(r, "下班前一分钟", s.rounds === 7 && comeback);
  }
}

function countDevil(
  r: PlayerRecord,
  s: PlayerStats,
  other: PlayerStats,
  won: boolean,
  surrendered: boolean,
) {
  const t = r.devil;
  for (const k of [
    "healed",
    "tools",
    "manual",
    "auto",
    "hitOpponent",
    "missOpponent",
    "damageDealt",
    "damageTaken",
    "steals",
    "stolenFrom",
  ] as const)
    t[k] += s[k] ?? 0;
  t.minHealth = Math.min(t.minHealth, s.minHealth ?? s.health ?? 4);
  for (const item of Object.keys(items) as DevilItem[]) {
    for (const key of ["items", "effects"] as const) {
      const count = s[key]?.[item];
      if (count) t[key][item] = (t[key][item] ?? 0) + count;
    }
  }
  if (surrendered) {
    if (won) t.surrenderedTo++;
    else if (!s.quits) t.quits++;
    return;
  }
  if (!s.manual || !other.manual) return;
  if (!won) {
    if (other.defeated) t.beaten++;
    return;
  }
  if (s.auto) return;
  if (!s.damageTaken) t.perfect++;
  if (s.critical) t.critical++;
  if (s.reversed) t.reversed++;
  if (s.stolen || s.steals) t.stolen++;
  unlock(r, "就剩一格", s.health === 1);
  unlock(r, "借来不还", s.stolenSaw);
  unlock(r, "过期也管用", s.medicine);
  unlock(r, "退货成功", (s.ejected ?? 0) >= 2);
  unlock(r, "工具箱", (s.kinds ?? Object.values(s.effects ?? {}).filter(Boolean).length) >= 4);
  unlock(r, "省着下局用", !s.tools && s.defeated);
}
function countPressure(r: PlayerRecord, s: PlayerStats, survived: boolean) {
  const t = r.pressure;
  for (const k of [
    "shots",
    "hits",
    "blanks",
    "duds",
    "loads",
    "bullets",
    "again",
    "passes",
    "unloads",
    "ripostes",
    "riposteKills",
    "riposted",
    "expectedHits",
  ] as const)
    t[k] += s[k] ?? 0;
  t.faced = Math.max(t.faced, s.faced ?? 0);
  t.maxCharge = Math.max(t.maxCharge, s.maxCharge ?? 0);
  if (!s.loads) t.peaceful++;
  if (survived) t.survived++;
}

function awardDay(r: PlayerRecord, day: string, mask: number) {
  const old = r.winDays[day] ?? 0;
  r.winDays[day] = old | mask;
  if (old !== 7 && (old | mask) === 7) r.tripleDays++;
}

/** 在同一服务器单写段与对局结束同步持久化。id 为本局稳定标识。 */
export function recordMatch(book: Records, id: string, m: Result, now: number): boolean {
  const receipt = `m:${id}`;
  const { game, players, stats, winner, loser } = m;
  if (
    !id ||
    book.receipts[receipt] ||
    !m.done ||
    m.cancelled ||
    m.simulated ||
    m.test ||
    m.aborted ||
    (game !== "pressure" && !winner) ||
    !Object.hasOwn(games, game) ||
    !Number.isSafeInteger(now) ||
    now < 0 ||
    now > 8.63e15 ||
    (game === "pressure" ? players.length < 3 || players.length > 6 : players.length !== 2) ||
    new Set(players).size !== players.length ||
    (winner !== undefined && !players.includes(winner)) ||
    (loser !== undefined && (!players.includes(loser) || winner === loser)) ||
    !players.every((p) => isId(p) && Object.hasOwn(stats, p) && stats[p])
  )
    return false;
  const surrendered = !!m.surrendered || players.some((id) => stats[id]?.quits);
  const day = String(Math.floor((now + 8 * 3600000) / 86400000));
  const mask = games[game];
  for (const user of players) {
    const s = stats[user];
    if (!s) continue;
    const r = player(book, user),
      t = r[game];
    const won = user === winner && !s.quits;
    const survived = won || (!s.quits && s.survived === 1);
    const lost = game === "pressure" ? !survived : user === loser || (!won && !!winner);
    score(t, won, lost);
    if (user === players[0]) t.started++;
    t.quits += s.quits ?? 0;
    if (won) awardDay(r, day, mask);
    for (const opponent of players) {
      if (opponent === user) continue;
      const p = peer(r, opponent);
      if (!p.played) r.met++;
      if (!(p.played & mask)) t.rivals++;
      p.played |= mask;
      unlock(r, "又是你啊", p.played === 7);
      if (game === "duel") countDuel(r, s, stats[opponent] ?? {}, opponent, won, lost);
      if (game === "devil") countDevil(r, s, stats[opponent] ?? {}, won, surrendered);
    }
    if (game === "pressure") countPressure(r, s, survived);
  }
  book.receipts[receipt] = true;
  return true;
}

/** 仅在 Discord 确认成功后调用。id 按一笔实际执行去重，允许先于多人局整体结算。 */
export function recordPenalty(
  book: Records,
  id: string,
  game: RecordGame,
  user: string,
  kind: "mute" | "rename",
  seconds: number,
  actor?: string,
  options: { segment?: number; auto?: boolean } = {},
): boolean {
  const key = `p:${id}`;
  // 第 0 段只确认本次生效。第 1 段及以后由宿主传已去除重叠的实际时长。
  const segment = options.segment ?? 1;
  const receipt = `s:${segment}:${id}`;
  if (
    !id ||
    book.receipts[receipt] ||
    (book.receipts[key] && (kind === "rename" || segment === 0)) ||
    !Object.hasOwn(games, game) ||
    !isId(user) ||
    (actor !== undefined && (!isId(actor) || actor === user)) ||
    !Number.isSafeInteger(segment) ||
    segment < 0 ||
    !Number.isFinite(seconds) ||
    seconds < 0 ||
    (kind === "mute" ? (segment === 0 ? seconds !== 0 : seconds === 0) : kind !== "rename")
  )
    return false;
  const row = player(book, user)[game];
  if (kind === "mute") {
    row.muted = Math.round((row.muted + seconds) * 1000) / 1000;
    if (!book.receipts[key]) {
      row.muteCount++;
      if (game !== "pressure" && actor) {
        const source = player(book, actor)[game];
        if (options.auto) source.automatic++;
        else source.selected++;
      }
    }
    book.receipts[receipt] = true;
  } else {
    if (game === "pressure" && !actor) player(book, user).pressure.clown += seconds;
    else row.renamed++;
    if (actor) {
      const source = player(book, actor);
      source[game].renames++;
      const pair = peer(source, user);
      if (!pair.renamed) source.targets++;
      pair.renamed |= games[game];
      const reverse = book.players[user]?.peers[actor]?.renamed ?? 0;
      if (
        (game === "duel" && reverse & games.devil) ||
        (game === "devil" && reverse & games.duel)
      ) {
        unlock(source, "礼尚往来", true);
        unlock(player(book, user), "礼尚往来", true);
      }
    }
  }
  book.receipts[key] = true;
  return true;
}

import { button, finish, type Match, type Random, shuffled, stats } from "./match-state.js";
import { defaultParameters } from "./parameters.js";

type Round = "live" | "dud";
type Chamber = Round | "blank";
export interface Pressure {
  alive: string[];
  turn: string;
  phase: "fire" | "choice" | "vote";
  resume: "fire" | "choice" | "pass";
  gun: Chamber[];
  pool: Round[];
  wave: number;
  initialDuds: number;
  stake: number;
  charge: number;
  debt: number;
  target: string | null;
  retaliator: string | null;
  voted: string[];
  timeouts: Record<string, number>;
  cowards: Record<string, { seconds: number; until: number }>;
  redeemers: Record<string, number>;
}

function next(p: Pressure, id: string): string {
  const user = p.alive[(p.alive.indexOf(id) + 1) % p.alive.length];
  if (!user) throw new Error("未找到接棒者");
  return user;
}
function rounds(p: Pressure): Round[] {
  return p.gun.filter((r) => r !== "blank");
}
function room(p: Pressure) {
  return Math.min(1 + p.charge, p.pool.length, 6 - rounds(p).length);
}
function spin(p: Pressure, loaded: Chamber[], random: Random) {
  while (loaded.length < 6) loaded.push("blank");
  p.gun = shuffled(loaded, random);
}
function wave(p: Pressure, random: Random) {
  p.wave++;
  p.initialDuds = 1 + random(3);
  p.pool = shuffled(
    Array.from({ length: 9 }, (_, i): Round => (i < p.initialDuds ? "dud" : "live")),
    random,
  );
  spin(p, p.pool.splice(0, 1), random);
}

function draw(m: Match, p: Pressure, now: number, event: string) {
  const id = p.turn;
  const tier = p.timeouts[id] ?? 0;
  const rules = m.parameters ?? defaultParameters;
  const seconds =
    p.phase === "vote"
      ? rules.pressureVote
      : tier === 0
        ? rules.pressureTurn
        : tier === 1
          ? rules.pressureShort
          : rules.pressureFast;
  m.deadline = now + 1000 * seconds;
  m.buttons = [];
  m.text = [
    event,
    `存活顺序 ${p.alive.map((u) => `<@${u}>`).join(" → ")}`,
    `第 ${p.wave} 批（共 9 发，含 ${p.initialDuds} 哑弹） · 库存 ${p.pool.length} · 当前禁言 ${p.stake} 秒`,
  ].join("\n");
  if (p.phase === "vote") {
    m.text += "\n弹药已耗尽，是否平局？有一人反对就续局，超时默认同意。";
    button(m, "agree", "同意平局");
    button(m, "object", "反对，继续");
    return;
  }
  const phase = p.phase === "fire" ? "开火" : "选择下一步";
  m.text += `\n未揭晓 ${p.gun.length} 格，含弹 ${rounds(p).length} 发 · <@${id}> ${phase} · 蓄力 ${p.charge}`;
  if (p.phase === "fire") {
    if (p.retaliator) m.text += `\n受到 <@${p.retaliator}> 反击，本枪不能退出或退弹。`;
    if (p.debt) m.text += `\n连开要求还剩 ${p.debt} 枪。`;
    button(m, "fire", "开火");
    if (!p.retaliator) {
      if (!stats(m, id).unloads) button(m, "unload", p.debt === 1 ? "退弹并跳过" : "退弹并开火");
      if (!p.redeemers[id]) button(m, "quit", "主动退出（🤡）");
    }
  } else {
    button(m, "pass", "交棒");
    button(m, "again", "再开一枪蓄力");
    if (room(p)) button(m, "load", `加压 ${room(p)} 发${p.charge >= 2 ? " · 下家两枪" : ""}`);
    if (p.target) button(m, "riposte", "反击加压者");
  }
}

export function startPressure(
  m: Match,
  now: number,
  redeemers: Record<string, number>,
  random: Random,
) {
  const alive = shuffled([...m.players], random);
  const turn = alive[0];
  if (!turn) throw new Error("未分配先手");
  const p: Pressure = {
    alive,
    turn,
    phase: "fire",
    resume: "fire",
    gun: [],
    pool: [],
    wave: 0,
    initialDuds: 0,
    stake: 60 * (m.parameters ?? defaultParameters).pressureMute,
    charge: 0,
    debt: 0,
    target: null,
    retaliator: null,
    voted: [],
    timeouts: {},
    cowards: {},
    redeemers: {},
  };
  for (const id of alive) {
    const until = redeemers[id];
    if (until && until > now) p.redeemers[id] = until;
  }
  m.pressure = p;
  wave(p, random);
  draw(
    m,
    p,
    now,
    `加压轮盘 · 每加压一发，禁言增加 ${(m.parameters ?? defaultParameters).pressureStep} 秒。`,
  );
}

function settle(m: Match, p: Pressure, event: string, now: number) {
  for (const id of m.players) stats(m, id).survived = p.alive.includes(id) ? 1 : 0;
  for (const [user, exit] of Object.entries(p.cowards)) {
    // 结算只缩短退出产生的临时期限，离线恢复也不能重新锁定已到期的昵称。
    const seconds = Math.min(exit.seconds, Math.floor((exit.until - now) / 1000));
    if (seconds <= 0) continue;
    m.effects ??= [];
    m.effects.push({ user, kind: "clown", seconds });
  }
  const champion = p.alive.length === 1 ? p.alive[0] : undefined;
  const summary = m.players.map((user) => {
    const s = stats(m, user);
    const status = s.quits ? "退出" : s.hits ? "中弹" : "幸存";
    return `<@${user}> ${status} · ${s.shots ?? 0} 枪 · 加压 ${s.bullets ?? 0} 发`;
  });
  if (Object.keys(p.redeemers).length) summary.push("🤡 本局包含赎罪结算。");
  finish(m, [event, ...summary].join("\n"), champion);
}

function pass(m: Match, p: Pressure) {
  const s = stats(m, p.turn);
  s.passes = (s.passes ?? 0) + 1;
  p.turn = next(p, p.turn);
  p.target = null;
  p.charge = 0;
  p.phase = "fire";
}

function choice(m: Match, p: Pressure, action: string, random: Random) {
  const id = p.turn;
  const s = stats(m, id);
  const prefix = `<@${id}> `;
  p.phase = "fire";
  if (action === "pass") {
    pass(m, p);
    return `${prefix}交给下一位。`;
  }
  if (action === "again") {
    p.charge++;
    s.again = (s.again ?? 0) + 1;
    s.maxCharge = Math.max(p.charge, s.maxCharge ?? 0);
    return `${prefix}继续蓄力。`;
  }
  if (action === "riposte" && p.target) {
    p.retaliator = id;
    p.turn = p.target;
    p.target = null;
    p.charge = 0;
    s.ripostes = (s.ripostes ?? 0) + 1;
    const other = stats(m, p.turn);
    other.riposted = (other.riposted ?? 0) + 1;
    return `${prefix}向 <@${p.turn}> 反击。`;
  }
  if (action === "load" && room(p)) {
    const count = room(p);
    spin(p, [...rounds(p), ...p.pool.splice(0, count)], random);
    p.stake += (m.parameters ?? defaultParameters).pressureStep * count;
    s.loads = (s.loads ?? 0) + 1;
    s.bullets = (s.bullets ?? 0) + count;
    p.debt = p.charge >= 2 ? 2 : 0;
    p.charge = 0;
    p.target = id;
    p.turn = next(p, id);
    return `${prefix}加压 ${count} 发。`;
  }
  return "";
}

function eliminate(p: Pressure) {
  const victim = p.turn;
  const anchor = p.retaliator ?? victim;
  const successor = next(p, anchor);
  p.turn = successor === victim ? next(p, victim) : successor;
  p.alive = p.alive.filter((u) => u !== victim);
  p.target = null;
  p.charge = 0;
  p.debt = 0;
  p.retaliator = null;
  p.phase = "fire";
}

function shoot(m: Match, p: Pressure, unload: boolean, now: number, random: Random) {
  const id = p.turn;
  const s = stats(m, id);
  let event = `<@${id}> `;
  if (unload) {
    s.unloads = 1;
    const keep = rounds(p);
    keep.splice(random(keep.length), 1);
    spin(p, keep, random);
    p.charge = 0;
    const skip = p.debt === 1;
    p.debt = 0;
    if (skip) {
      return `${event}退弹，免除最后一枪。`;
    }
    event += "退弹后";
  }
  const loaded = rounds(p);
  s.faced = Math.max(s.faced ?? 0, loaded.length);
  s.expectedHits = (s.expectedHits ?? 0) + loaded.filter((x) => x === "live").length / p.gun.length;
  s.shots = (s.shots ?? 0) + 1;
  const result = p.gun.shift();
  const counter = p.retaliator;
  if (result === "live") {
    s.hits = 1;
    if (counter) {
      const from = stats(m, counter);
      from.riposteKills = (from.riposteKills ?? 0) + 1;
    }
    const remaining = Math.max(0, (p.redeemers[id] ?? 0) - now);
    const seconds = p.stake + 60 * Math.ceil(remaining / 60000);
    m.effects = [{ user: id, kind: "mute", seconds }];
    eliminate(p);
    const extra = seconds - p.stake;
    const { pressureMute, pressureStep } = m.parameters ?? defaultParameters;
    const base = 60 * pressureMute;
    const penalty = `基础 ${base} 秒 + 加压 ${(p.stake - base) / pressureStep} 发 × ${pressureStep} 秒${extra ? ` + 赎罪 ${extra} 秒` : ""}`;
    return `${event}中弹出局，${penalty}，应禁言 ${seconds} 秒。`;
  }
  if (result === "dud") s.duds = (s.duds ?? 0) + 1;
  else s.blanks = (s.blanks ?? 0) + 1;
  if (counter) {
    p.turn = next(p, counter);
    p.retaliator = null;
    p.phase = p.turn === id ? "choice" : "fire";
  } else if (!unload) {
    p.debt = Math.max(0, p.debt - 1);
    p.phase = p.debt ? "fire" : "choice";
  }
  return event + (result === "dud" ? "遇到哑弹。" : "开了空枪。");
}

function vote(m: Match, p: Pressure, actor: string, action: string, now: number, random: Random) {
  if (actor && (!p.alive.includes(actor) || p.voted.includes(actor))) return false;
  if (action === "object") {
    p.voted = [];
    wave(p, random);
    if (p.resume === "pass") pass(m, p);
    else p.phase = p.resume;
    draw(m, p, now, "有人选择继续，新一批弹药已装好。");
  } else {
    if (actor) p.voted.push(actor);
    if (actor && p.voted.length < p.alive.length) return "已同意平局，等待其他存活玩家。";
    settle(m, p, "存活玩家同意平局。", now);
  }
  return true;
}

export function stepPressure(m: Match, actor: string, action: string, now: number, random: Random) {
  const p = m.pressure;
  if (!p) return false;
  if (p.phase === "vote") return vote(m, p, actor, action, now, random);
  const id = p.turn;
  if (actor && id !== actor) return false;
  if (!actor) {
    p.timeouts[id] = Math.min(2, (p.timeouts[id] ?? 0) + 1);
    action = p.phase === "choice" ? "pass" : "fire";
  }
  let event = "";
  if (p.phase === "choice") event = choice(m, p, action, random);
  else if (action === "quit" && !p.redeemers[id] && !p.retaliator) {
    stats(m, id).quits = 1;
    const seconds =
      Math.min(
        60,
        Math.max((m.parameters ?? defaultParameters).pressureClown, Math.ceil(p.stake / 60)),
      ) * 60;
    p.cowards[id] = { seconds, until: now + 3_600_000 };
    m.effects = [{ user: id, kind: "clown", seconds: 3600 }];
    eliminate(p);
    event = `<@${id}> 退出，本局结束后 🤡 最多保留 ${seconds} 秒。`;
  } else if (action === "fire" || (action === "unload" && !p.retaliator && !stats(m, id).unloads)) {
    event = shoot(m, p, action === "unload", now, random);
  }
  if (!event) return false;
  if (!actor) event = `超时 · ${event}`;
  if (p.alive.length === 1) {
    // 本步若退出即收局，直接用最终的昵称期限。
    if (action === "quit") delete m.effects;
    settle(m, p, event, now);
    return true;
  }
  const autoPass = action === "unload" && p.turn === id;
  if (rounds(p).length === 0) {
    const round = p.pool.shift();
    if (round) {
      if (!p.gun.length) spin(p, [round], random);
      else p.gun[random(p.gun.length)] = round;
      event += " 已补充一发。";
    } else {
      p.resume = autoPass ? "pass" : p.phase;
      p.phase = "vote";
    }
  }
  if (autoPass && p.phase !== "vote") pass(m, p);
  draw(m, p, now, event);
  return true;
}

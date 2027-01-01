import { button, finish, type Match, type Random, rival, shuffled, stats } from "./match-state.js";
import { defaultParameters } from "./parameters.js";
import type { DevilItem, PlayerStats } from "./records.js";

const names = {
  handcuffs: "手铐",
  adrenaline: "肾上腺素",
  saw: "手锯",
  magnifier: "放大镜",
  inverter: "逆转器",
  phone: "手机",
  beer: "啤酒",
  cigarette: "香烟",
  medicine: "过期药",
} satisfies Record<DevilItem, string>;
type Item = keyof typeof names;
const weights: Record<Item, number> = {
  handcuffs: 2,
  adrenaline: 2,
  saw: 2,
  magnifier: 3,
  inverter: 4,
  phone: 4,
  beer: 4,
  cigarette: 5,
  medicine: 5,
};
const groups: Item[][] = [
  ["handcuffs", "adrenaline", "saw"],
  ["cigarette", "medicine"],
  ["inverter"],
];

interface Seat {
  hp: number;
  inventory: Item[];
  known: number[];
}
export interface Devil {
  turn: string;
  first: string;
  seats: Record<string, Seat>;
  shells: boolean[];
  cuffed: string | null;
  saw: { owner: string; borrowed: boolean } | null;
  obscured: boolean;
  invertedBy: string | null;
}

function seat(d: Devil, id: string): Seat {
  const s = d.seats[id];
  if (!s) throw new Error("恶魔轮盘座位缺失");
  return s;
}
function replenish(s: Seat, count: number, random: Random) {
  for (let n = 0; n < count && s.inventory.length < 4; n++) {
    const pool = (Object.keys(names) as Item[]).filter(
      (item) =>
        s.inventory.filter((v) => v === item).length < 2 &&
        !groups.some((group) => group.includes(item) && s.inventory.some((v) => group.includes(v))),
    );
    const roll = random(pool.reduce((sum, k) => sum + weights[k], 0));
    let threshold = 0;
    for (const k of pool) {
      threshold += weights[k];
      if (roll < threshold) {
        s.inventory.push(k);
        break;
      }
    }
  }
}

function reload(m: Match, d: Devil, random: Random) {
  if (d.shells.length) return;
  if (d.first) {
    d.first = rival(m, d.first);
    d.turn = d.first;
    d.cuffed = null;
  } else d.first = d.turn;
  const size = 5 + random(4);
  const min = Math.round(size * 0.4);
  const live = min + random(Math.round(size * 0.6) - min + 1);
  d.shells = shuffled(
    Array.from({ length: size }, (_, i) => i < live),
    random,
  );
  const count = 2 + random(2);
  for (const id of m.players) {
    const s = seat(d, id);
    s.known = [];
    replenish(s, count, random);
  }
}

function usable(d: Devil, item: Item) {
  if (item === "adrenaline") return false;
  if (item === "phone") return d.shells.length > 1;
  if (item === "handcuffs") return d.shells.length > 1 && !d.cuffed;
  return true;
}

function draw(m: Match, d: Devil, now: number, event: string) {
  const live = d.shells.filter(Boolean).length;
  const count = d.obscured ? "本发已翻转，数量暂时隐藏" : `${live} 实 ${d.shells.length - live} 空`;
  const summary = m.players.map((id) => {
    const s = seat(d, id);
    const data = stats(m, id);
    data.health = s.hp;
    data.minHealth = Math.min(data.minHealth ?? 4, s.hp);
    if (s.hp === 1 && seat(d, rival(m, id)).hp >= 3) data.critical = true;
    const bag = s.inventory.map((i) => names[i]).join("、") || "无道具";
    return `<@${id}> ${s.hp}/4 ${d.cuffed === id ? "（被铐）" : ""}${bag}`;
  });
  m.text = [
    event,
    ...summary,
    `剩余 ${d.shells.length} 发 · ${count}${d.saw ? " · 已装手锯" : ""}`,
    `<@${d.turn}> 行动，超时将对对方开火。`,
  ].join("\n");
  m.deadline = now + 1000 * (m.parameters ?? defaultParameters).devilTurn;
  m.buttons = [];
  button(m, "self", "对自己开火");
  button(m, "opponent", "对对方开火");
  const inventory = seat(d, d.turn).inventory;
  for (const k of new Set(inventory)) if (usable(d, k)) button(m, k, names[k]);
  if (inventory.includes("adrenaline")) {
    for (const k of new Set(seat(d, rival(m, d.turn)).inventory)) {
      if (k !== "adrenaline") button(m, `take${k}`, `肾上腺素 · 借${names[k]}`);
    }
  }
  button(m, "intel", "我的情报");
  button(m, "itemguide", "道具说明");
  if (m.players.some((id) => seat(d, id).hp > 2)) button(m, "surrender", "认输（需 3 点以上生命）");
}

export function startDevil(m: Match, now: number, random: Random) {
  const turn = m.players[random(2)];
  if (!turn) throw new Error("未分配先手");
  m.devil = {
    turn,
    first: "",
    seats: Object.fromEntries(m.players.map((id) => [id, { hp: 4, inventory: [], known: [] }])),
    shells: [],
    cuffed: null,
    saw: null,
    obscured: false,
    invertedBy: null,
  };
  reload(m, m.devil, random);
  draw(m, m.devil, now, "恶魔轮盘 · 空弹打自己可以继续，换弹后轮换先手。");
}

function intel(d: Devil, s: Seat) {
  return (
    [...s.known]
      .sort((i, j) => i - j)
      .map(
        (i) => `${i === 0 ? "当前" : `从现在起第 ${i + 1} 发`}：${d.shells[i] ? "实弹" : "空弹"}`,
      )
      .join("　") || "暂无已探明的弹位。"
  );
}

// 只记已探明的位置，翻转当前弹时不增加任何人的情报。
function pop(d: Devil) {
  d.obscured = false;
  d.invertedBy = null;
  for (const s of Object.values(d.seats)) s.known = s.known.filter((n) => n > 0).map((n) => n - 1);
  return d.shells.shift();
}
function damage(m: Match, d: Devil, target: string, amount: number) {
  const s = seat(d, target);
  const rec = stats(m, target);
  rec.damageTaken = (rec.damageTaken ?? 0) + Math.min(s.hp, amount);
  s.hp = Math.max(0, s.hp - amount);
  rec.health = s.hp;
  rec.minHealth = Math.min(rec.minHealth ?? 4, s.hp);
  return s.hp === 0;
}

function use(data: PlayerStats, item: Item) {
  data.items ??= {};
  data.items[item] = (data.items[item] ?? 0) + 1;
  data.tools = (data.tools ?? 0) + 1;
}

function effect(data: PlayerStats, item: Item) {
  data.effects ??= {};
  data.effects[item] = (data.effects[item] ?? 0) + 1;
  data.kinds = Object.keys(data.effects).length;
}

function settle(m: Match, d: Devil, event: string, winner: string) {
  finish(m, `${event}\n胜者剩余 ${seat(d, winner).hp} 点生命。`, winner);
}
function fire(m: Match, d: Devil, self: boolean, now: number, random: Random, timeout: boolean) {
  const actor = d.turn;
  const other = rival(m, actor);
  const target = self ? actor : other;
  const inverted = d.invertedBy === actor;
  const live = pop(d);
  const saw = d.saw;
  d.saw = null;
  const loss = Math.min(seat(d, target).hp, saw ? 2 : 1);
  const data = stats(m, actor);
  if (live && saw) effect(stats(m, saw.owner), "saw");
  if (!self) {
    if (live) {
      data.hitOpponent = (data.hitOpponent ?? 0) + 1;
      data.damageDealt = (data.damageDealt ?? 0) + loss;
    } else data.missOpponent = (data.missOpponent ?? 0) + 1;
  }
  const hit = live ? `实弹命中，伤害 ${loss}` : "空弹。";
  const event = `<@${actor}> ${timeout ? "超时，自动" : ""}向${self ? "自己" : "对方"}开火，${hit}`;
  if (live && damage(m, d, target, loss)) {
    if (!self) {
      data.defeated = true;
      data.stolenSaw = saw?.owner === actor && saw.borrowed;
      data.reversed = inverted && !timeout;
    }
    settle(m, d, event, rival(m, target));
    return;
  }
  if (!d.shells.length) reload(m, d, random);
  else if (!self || live) {
    if (d.cuffed === other) {
      effect(data, "handcuffs");
      d.cuffed = null;
    } else d.turn = other;
  }
  draw(m, d, now, event);
}

function useItem(m: Match, d: Devil, action: string, now: number, random: Random) {
  const actor = d.turn;
  const who = seat(d, actor);
  const other = rival(m, actor);
  const data = stats(m, actor);
  const borrowed = action.startsWith("take");
  const item = (borrowed ? action.slice(4) : action) as Item;
  const source = borrowed ? seat(d, other) : who;
  if (!source.inventory.includes(item) || item === "adrenaline") return false;
  if (borrowed) {
    const injection = who.inventory.indexOf("adrenaline");
    if (injection < 0) return false;
    who.inventory.splice(injection, 1);
    data.stolen = true;
    data.steals = (data.steals ?? 0) + 1;
    const victim = stats(m, other);
    victim.stolenFrom = (victim.stolenFrom ?? 0) + 1;
    use(data, "adrenaline");
    effect(data, "adrenaline");
  } else if (!usable(d, item)) return false;
  source.inventory.splice(source.inventory.indexOf(item), 1);
  use(data, item);
  let event = `<@${actor}> ${borrowed ? "用肾上腺素借用了" : "使用了"}${names[item]}`;
  let secret = "";
  switch (item) {
    case "saw":
      d.saw = { owner: actor, borrowed };
      break;
    case "handcuffs":
      d.cuffed = other;
      break;
    case "beer": {
      effect(data, item);
      const live = pop(d);
      if (live) data.ejected = (data.ejected ?? 0) + 1;
      event += live ? "，退出实弹。" : "，退出空弹。";
      reload(m, d, random);
      break;
    }
    case "inverter":
      effect(data, item);
      d.shells[0] = !d.shells[0];
      d.invertedBy = d.invertedBy ? null : actor;
      d.obscured = true;
      break;
    case "magnifier":
    case "phone": {
      const future = d.shells.map((_, i) => i).slice(1);
      const unknown = future.filter((n) => !who.known.includes(n));
      const slots = unknown.length ? unknown : future;
      const slot =
        item === "magnifier" ? 0 : slots.length ? slots[random(slots.length)] : undefined;
      if (slot !== undefined) {
        effect(data, item);
        if (!who.known.includes(slot)) who.known.push(slot);
      }
      secret = slot !== undefined ? intel(d, who) : "已无后续弹位可查。";
      break;
    }
    case "medicine":
    case "cigarette": {
      if (item === "medicine" && random(5) >= 2) {
        event += "，损失 1 点生命。";
        if (damage(m, d, actor, 1)) {
          settle(m, d, event, other);
          return true;
        }
      } else {
        const gain = Math.min(4 - who.hp, item === "medicine" ? 2 : 1);
        if (who.hp === 1 && gain === 2) data.medicine = true;
        if (gain > 0) effect(data, item);
        who.hp += gain;
        data.healed = (data.healed ?? 0) + gain;
        event += `，恢复 ${gain} 点生命。`;
      }
      break;
    }
  }
  draw(m, d, now, event);
  return secret || true;
}

export function stepDevil(m: Match, actor: string, action: string, now: number, random: Random) {
  const d = m.devil;
  if (!d) return false;
  if (action === "itemguide")
    return [
      "放大镜查看当前弹位，手机查看随机后续弹位。情报仅自己可见。",
      "逆转器交换当前弹的虚实，啤酒退出当前弹。手锯将下一枪伤害提高至 2，空弹也会消耗。",
      "手铐跳过对方下次行动，重新装弹时解除。肾上腺素借用对方一件其他道具并立即发动。",
      "香烟恢复 1 点，过期药有 40% 机会恢复 2 点，其余情况失去 1 点。生命上限 4 点。",
    ].join("\n");
  if (action === "intel") return intel(d, seat(d, actor));
  if (action === "surrender") {
    if (seat(d, actor).hp <= 2) return false;
    m.surrendered = true;
    stats(m, actor).quits = 1;
    finish(m, `<@${actor}> 主动认输。`, rival(m, actor));
    return true;
  }
  if (actor && d.turn !== actor) return false;
  const data = stats(m, d.turn);
  if (actor) data.manual = (data.manual ?? 0) + 1;
  else data.auto = (data.auto ?? 0) + 1;
  if (!actor || action === "self" || action === "opponent") {
    fire(m, d, action === "self", now, random, !actor);
    return true;
  }
  return useItem(m, d, action, now, random);
}

import { cardFaces } from "./catalog.js";
import type { Card } from "./deck.js";
import type { FenghuoAction, FenghuoOption } from "./protocol.js";
import { type Flow, type Hero, option, type SkillApi } from "./skill-api.js";

export { phaseSkills } from "./phase-skills.js";

const weapons = new Set<string>(cardFaces.filter((c) => c.subtype === "武器").map((c) => c.artId));
const suits = { spade: "黑桃", heart: "红桃", club: "梅花", diamond: "方块" } as const;
const seat = (p: Hero) => p.seat;
const id = (c: Card) => c.id;
const wounded = (p: Hero) => p.hp < p.maxHp;

function duelPairs(api: SkillApi, others: Hero[]) {
  const men = others.filter((p) => !api.female(p));
  const pairs: [number, number][] = [];
  for (const source of men) {
    for (const target of men) {
      if (source !== target && (target.hand.length || !api.has(target, "空城"))) {
        pairs.push([source.seat, target.seat]);
      }
    }
  }
  return pairs;
}

/** 只在本人出牌窗生成，开销和目标的候选集均取自当前局面。 */
export function activeSkills(api: SkillApi): FenghuoOption[] {
  const p = api.turn;
  if (p.dead || api.phase !== "play" || api.skip.play) return [];
  const living = api.living();
  const others = living.filter((q) => q !== p);
  const hand = p.hand.map(id);
  const own = [...p.hand, ...p.equipment];
  const all = own.map(id);
  const options: FenghuoOption[] = [];
  function add(skill: string, key: string, label: string, fields: Partial<FenghuoOption> = {}) {
    if (fields.ids?.length === 0 || fields.targets?.length === 0) return;
    options.push(option("skill", `hero:${key}`, label, { skill, ...fields }));
  }

  if (api.has(p, "驱虎") && !p.flags.驱虎 && hand.length) {
    add("驱虎", "quhu", "驱虎 · 与体力更高的角色拼点", {
      targets: others.filter((q) => q.hp > p.hp && q.hand.length).map(seat),
    });
  }
  if (api.has(p, "强袭") && (p.flags.强袭 ?? 0) < 2) {
    const targets = others.filter((q) => !p.flags[`强袭目标${q.seat}`]).map(seat);
    add("强袭", "qiangxi", "强袭 · 失去一点体力", { targets });
    add("强袭", "qiangxi-weapon", "强袭 · 弃一张武器牌", {
      targets,
      ids: own.filter((c) => weapons.has(c.artId)).map(id),
    });
  }
  if (api.has(p, "仁德")) {
    add("仁德", "rende", "仁德 · 交给一名其他角色任意张手牌", {
      targets: others.map(seat),
      ids: hand,
      maxCards: hand.length,
    });
  }
  if (api.has(p, "制衡") && !p.flags.制衡) {
    add("制衡", "zhiheng", "制衡 · 弃牌并摸等量的牌", { ids: all, maxCards: all.length });
  }
  if (api.has(p, "苦肉")) add("苦肉", "kurou", "苦肉 · 失去一点体力，摸两张牌");
  if (api.has(p, "反间") && !p.flags.反间 && hand.length) {
    add("反间", "fanjian", "反间 · 令其他角色猜花色", { targets: others.map(seat) });
  }
  if (api.has(p, "结姻") && !p.flags.结姻 && hand.length >= 2) {
    add("结姻", "jieyin", "结姻 · 弃两张手牌，与受伤男性各回复一点体力", {
      ids: hand,
      minCards: 2,
      maxCards: 2,
      targets: others.filter((q) => wounded(q) && !api.female(q)).map(seat),
    });
  }
  if (api.has(p, "天义") && !p.flags.天义发动 && hand.length) {
    add("天义", "tianyi", "天义 · 与一名其他角色拼点", {
      targets: others.filter((q) => q.hand.length).map(seat),
    });
  }
  if (api.has(p, "青囊") && !p.flags.青囊) {
    add("青囊", "qingnang", "青囊 · 弃一张手牌，令受伤角色回复一点体力", {
      ids: hand,
      targets: living.filter(wounded).map(seat),
    });
  }
  if (api.has(p, "离间") && !p.flags.离间 && all.length) {
    const pairs = duelPairs(api, others);
    add("离间", "lijian", "离间 · 第一名男性向第二名男性发起决斗", {
      ids: all,
      pairs,
      targets: [...new Set(pairs.flat())],
      minTargets: 2,
      maxTargets: 2,
    });
  }
  if (p !== api.lord && api.faction(p) === "群" && api.has(api.lord, "黄天") && !p.flags.黄天) {
    add("黄天", "huangtian", "黄天 · 将闪或闪电交给主公", {
      ids: p.hand.filter((c) => c.artId === "C04" || c.artId === "C21").map(id),
      targets: [api.lord.seat],
    });
  }
  if (api.has(p, "乱武") && others.length)
    add("乱武", "luanwu", "乱武 · 限定技，其他角色依次向最近者出杀或失去一点体力");
  return options;
}

function* driveTiger(api: SkillApi, foe: Hero): Flow {
  const p = api.turn;
  const win = yield* api.compare(p, foe);
  if (foe.dead || p.dead) return;
  if (!win) return yield* api.damage(foe, p, 1);
  // 这里只检查攻击范围，不需要出杀，空城不会免去驱虎的伤害。
  const targets = api
    .living()
    .filter((q) => q !== foe && api.distance(foe, q) <= api.range(foe))
    .map(seat);
  if (!targets.length) return;
  const a = yield* api.ask(
    p,
    "驱虎 · 选择由拼点对手伤害的角色",
    [option("skill", "hero:quhu-hit", "受到一点伤害", { skill: "驱虎", targets })],
    false,
  );
  if (a) yield* api.damage(foe, targetOf(api, a), 1);
}

function* guessSuit(api: SkillApi, target: Hero): Flow {
  const options = Object.entries(suits).map(([suit, label]) =>
    option("skill", `hero:fanjian-${suit}`, label, { skill: "反间" }),
  );
  const a = yield* api.ask(target, "反间 · 猜测即将获得的手牌花色", options, false);
  if (!a) return;
  const c = api.randomHand(api.turn);
  const suit = api.suit(api.turn, c);
  const hit = a.key === `hero:fanjian-${suit}`;
  api.log(`反间揭晓${suits[suit]}，${hit ? "猜中。" : "未猜中。"}`);
  yield* api.give(api.turn, target, [c.id]);
  if (!hit && !target.dead) yield* api.damage(api.turn, target, 1);
}

function* chaos(api: SkillApi): Flow {
  const p = api.turn;
  p.spent.push("乱武");
  // 固定待行动的座次。先前的杀可能改变存活圈和装备，每次重新计算最近者。
  for (const q of api.living(p)) {
    if (q === p || q.dead) continue;
    const others = api.living().filter((x) => x !== q);
    const nearest = Math.min(...others.map((x) => api.distance(q, x)));
    const targets = others.filter((x) => api.distance(q, x) === nearest && api.canSlash(q, x));
    if (
      targets.length &&
      (yield* api.requestSlash(q, targets, "乱武 · 向最近的角色使用杀，否则失去一点体力"))
    )
      continue;
    if (!q.dead) yield* api.loseHp(q, 1);
  }
}

function targetOf(api: SkillApi, a: FenghuoAction, index = 0) {
  const n = a.targets[index];
  if (n === undefined) throw new Error("技能缺少目标");
  return api.at(n);
}

/** 调用方已按 activeSkills 核对出牌人、键、牌张和有序目标。先占用次数，再进入可暂停的结算。 */
export function* useSkill(api: SkillApi, a: FenghuoAction): Flow {
  const p = api.turn;
  const skill = activeSkills(api).find((o) => o.key === a.key)?.skill;
  if (!skill) throw new Error("当前不能发动此技能");
  api.log(`${p.seat + 1} 号位发动${skill}。`);
  switch (skill) {
    case "驱虎":
      p.flags.驱虎 = 1;
      return yield* driveTiger(api, targetOf(api, a));
    case "强袭": {
      const q = targetOf(api, a);
      p.flags.强袭 = (p.flags.强袭 ?? 0) + 1;
      p.flags[`强袭目标${q.seat}`] = 1;
      if (a.cards.length) yield* api.discard(p, a.cards);
      else yield* api.loseHp(p, 1);
      if (!q.dead) yield* api.damage(p, q, 1);
      return;
    }
    case "仁德": {
      const before = p.flags.仁德 ?? 0;
      const total = before + a.cards.length;
      p.flags.仁德 = total;
      yield* api.give(p, targetOf(api, a), a.cards);
      if (before < 2 && total >= 2 && !p.dead) api.heal(p, 1);
      return;
    }
    case "制衡":
      p.flags.制衡 = 1;
      yield* api.discard(p, a.cards);
      if (!p.dead) api.draw(p, a.cards.length);
      return;
    case "苦肉":
      yield* api.loseHp(p, 1);
      if (!p.dead) api.draw(p, 2);
      return;
    case "反间":
      p.flags.反间 = 1;
      return yield* guessSuit(api, targetOf(api, a));
    case "结姻":
    case "青囊": {
      p.flags[skill] = 1;
      const q = targetOf(api, a);
      yield* api.discard(p, a.cards);
      if (skill === "结姻" && !p.dead) api.heal(p, 1);
      if (!q.dead) api.heal(q, 1);
      return;
    }
    case "天义":
      p.flags.天义发动 = 1;
      p.flags.天义 = (yield* api.compare(p, targetOf(api, a))) ? 1 : -1;
      return;
    case "离间":
      p.flags.离间 = 1;
      yield* api.discard(p, a.cards);
      return yield* api.duel(targetOf(api, a), targetOf(api, a, 1));
    case "黄天":
      p.flags.黄天 = 1;
      return yield* api.give(p, api.lord, a.cards);
    case "乱武":
      return yield* chaos(api);
    default:
      throw new Error("未识别的出牌技能");
  }
}

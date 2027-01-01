import { cardFaces } from "./catalog.js";
import type { Card } from "./deck.js";
import { type Flow, type Hero, option, type SkillApi } from "./skill-api.js";
import { trial } from "./trial.js";

const equipment = new Set<string>(
  cardFaces.filter((c) => c.category === "装备牌").map((c) => c.artId),
);
const seat = (p: Hero) => p.seat;
const id = (c: Card) => c.id;
const faces = new Map<string, string>(cardFaces.map((c) => [c.artId, c.name]));
const suits = { spade: "黑桃", heart: "红桃", club: "梅花", diamond: "方块" };

function* stargaze(api: SkillApi): Flow {
  const p = api.turn;
  if (!(yield* api.confirm(p, "观星"))) return;
  const cards = api.take(5);
  const order = option("order", "hero:guanxing", "整理牌堆顶与牌堆底", {
    skill: "观星",
    ids: cards.map(id),
    minCards: cards.length,
    maxCards: cards.length,
  });
  const a = yield* api.ask(p, "观星 · 按顺序放回牌堆顶或底", [order], false, cards);
  // 私选区只通过 ask 发给本人。其余视角不展示花色、张数分配或排序。
  const sorted = a ? a.cards.map((key) => api.card(key)) : cards;
  const split = a?.split ?? cards.length;
  api.putBack(sorted.slice(0, split), sorted.slice(split));
}

function* soul(api: SkillApi): Flow {
  const p = api.turn;
  const x = p.maxHp - p.hp;
  const targets = api
    .living()
    .filter((q) => q !== p)
    .map(seat);
  if (x < 1 || !targets.length) return;
  const options = [
    option("skill", "hero:yinghun-draw", `摸${x}张，弃一张`, { skill: "英魂", targets }),
  ];
  if (x > 1)
    options.push(
      option("skill", "hero:yinghun-discard", `摸一张，弃${x}张`, { skill: "英魂", targets }),
    );
  const a = yield* api.ask(p, "英魂 · 选择一名其他角色和摸弃方式", options, true);
  if (!a || a.targets[0] === undefined) return;
  const q = api.at(a.targets[0]);
  const more = a.key === "hero:yinghun-draw";
  api.draw(q, more ? x : 1);
  yield* api.forceDiscard(q, more ? 1 : x);
}

function* speed(api: SkillApi): Flow {
  const p = api.turn;
  const phase = api.phase;
  if (phase !== "prepare" && phase !== "play" && phase !== "discard") return;
  if (phase === "prepare" && (api.skip.judge || api.skip.draw)) return;
  const targets = api
    .living()
    .filter((q) => q !== p && api.canSlash(p, q, true))
    .map(seat);
  if (!targets.length) return;
  const ids = [...p.hand, ...p.equipment].filter((c) => equipment.has(c.artId)).map(id);
  // 只按公开的牌数决定是否建窗，避免通过等待状态泄露手牌里有没有装备。
  if (phase === "play" && !p.hand.length && !p.equipment.length) return;
  const cost = {
    prepare: "跳过判定和摸牌",
    play: "弃一张装备牌，跳过出牌",
    discard: "翻面，跳过弃牌",
  }[phase];
  const a = yield* api.ask(
    p,
    `神速 · ${cost}，视为使用无距离限制的杀`,
    phase === "play" && !ids.length
      ? []
      : [
          option("skill", `hero:shensu-${phase}`, cost, {
            skill: "神速",
            targets,
            ...(phase === "play" ? { ids } : {}),
          }),
        ],
    true,
  );
  if (!a || a.targets[0] === undefined) return;
  if (phase === "prepare") {
    api.skip.judge = true;
    api.skip.draw = true;
  } else if (phase === "play") {
    api.skip.play = true;
    yield* api.discard(p, a.cards);
  } else {
    api.skip.discard = true;
    p.flipped = !p.flipped;
  }
  const q = api.at(a.targets[0]);
  if (!p.dead && !q.dead) yield* api.slash(p, q);
}

function* raid(api: SkillApi): Flow {
  const p = api.turn;
  const targets = api
    .living()
    .filter((q) => q !== p && q.hand.length)
    .map(seat);
  if (!targets.length) return;
  const a = yield* api.ask(
    p,
    "突袭 · 放弃摸牌，随机获得所选角色各一张手牌",
    [
      option("skill", "hero:tuxi", "选一至两名其他角色", {
        skill: "突袭",
        targets,
        maxTargets: Math.min(targets.length, 2),
      }),
    ],
    true,
  );
  if (!a) return;
  api.skip.draw = true;
  for (const n of a.targets) {
    const q = api.at(n);
    if (!p.dead && !q.dead && q.hand.length) yield* api.give(q, p, [api.randomHand(q).id]);
  }
}

function* replaceDraw(api: SkillApi): Flow {
  const p = api.turn;
  if (api.has(p, "突袭")) return yield* raid(api);
  for (const skill of ["裸衣", "英姿", "双雄", "再起"]) {
    if (!api.has(p, skill) || (skill === "再起" && p.hp >= p.maxHp)) continue;
    if (!(yield* api.confirm(p, skill))) return;
    api.skip.draw = true;
    switch (skill) {
      case "裸衣":
        p.flags.裸衣 = 1;
        api.draw(p, Math.max(0, trial.draw - 1));
        return;
      case "英姿":
        api.draw(p, trial.draw + 1);
        return;
      case "双雄": {
        const card = yield* api.judge(p, "双雄", true);
        p.flags.双雄 = api.red(p, card) ? 1 : -1;
        return;
      }
      case "再起": {
        const cards = api.take(p.maxHp - p.hp + 1);
        api.log(
          "再起亮出" +
            cards.map((c) => `${suits[c.suit] + c.rank}【${faces.get(c.artId)}】`).join("、") +
            "。",
        );
        const hearts = cards.filter((c) => api.suit(p, c) === "heart");
        api.drop(hearts);
        if (hearts.length) api.heal(p, hearts.length);
        api.receive(
          p,
          cards.filter((c) => !hearts.includes(c)),
        );
        return;
      }
    }
  }
}

function* finish(api: SkillApi): Flow {
  const p = api.turn;
  if (api.has(p, "据守") && (yield* api.confirm(p, "据守"))) {
    p.flipped = !p.flipped;
    api.draw(p, 4);
    const a = yield* api.ask(
      p,
      "据守 · 弃一张手牌，装备牌改为使用",
      [option("skill", "hero:jushou", "选择一张手牌", { skill: "据守", ids: p.hand.map(id) })],
      false,
    );
    if (a?.cards[0]) {
      const c = api.card(a.cards[0]);
      if (equipment.has(c.artId)) yield* api.equip(p, c);
      else yield* api.discard(p, a.cards);
    }
  }
  if (api.has(p, "闭月") && (yield* api.confirm(p, "闭月"))) api.draw(p, 1);
  if (api.has(p, "崩坏") && api.living().some((q) => q.hp < p.hp)) {
    const a = yield* api.ask(
      p,
      "崩坏 · 你的体力并非全场最低",
      [
        option("skill", "hero:benghuai-hp", "失去一点体力", { skill: "崩坏" }),
        option("skill", "hero:benghuai-max", "减一点体力上限", { skill: "崩坏" }),
      ],
      false,
    );
    if (a?.key === "hero:benghuai-max") yield* api.loseMaxHp(p);
    else yield* api.loseHp(p, 1);
  }
}

/** 进入阶段时调用一次。每阶段额度与整回合的增益、目标记录分开。 */
export function* phaseSkills(api: SkillApi): Flow {
  const p = api.turn;
  if (p.dead || api.skip[api.phase]) return;
  if (api.phase === "play") {
    for (const key of ["驱虎", "强袭", "仁德", "制衡", "反间", "结姻", "天义发动", "青囊", "离间"])
      delete p.flags[key];
  }
  if (api.has(p, "神速")) return yield* speed(api);
  switch (api.phase) {
    case "prepare":
      if (api.has(p, "观星")) return yield* stargaze(api);
      if (api.has(p, "英魂")) return yield* soul(api);
      while (api.has(p, "洛神") && (yield* api.confirm(p, "洛神"))) {
        const c = yield* api.judge(p, "洛神", "black");
        if (api.red(p, c)) break;
      }
      return;
    case "draw":
      return yield* replaceDraw(api);
    case "discard":
      if (api.has(p, "克己") && !p.flags.用杀 && (yield* api.confirm(p, "克己")))
        api.skip.discard = true;
      return;
    case "finish":
      return yield* finish(api);
  }
}

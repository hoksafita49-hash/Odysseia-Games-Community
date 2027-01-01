import { describe, expect, it } from "vitest";
import { checkCards, need } from "../src/board.js";
import { activeSkills, phaseSkills, useSkill } from "../src/skills.js";
import { expire, legal, view, type Window } from "../src/window.js";
import { phase, pick, play, resolve, sample, table } from "./skill-table.js";

describe("出牌技能的成本、次数和目标", () => {
  it("驱虎只和体力更高且有手牌的角色拼点，赢后按对方攻击范围选受伤者", () => {
    const t = table("H10");
    const [p, foe, near, far] = t.seats;
    p.hp = 3;
    foe.hp = 4;
    near.hp = 3;
    t.seats[4].hp = 3;
    far.hand = [];
    expect(t.menu("驱虎").targets).toEqual([1]);
    p.hand.unshift(sample("C01", "club", 13));
    foe.hand.unshift(sample("C01", "club", 6));
    play(t, "驱虎", [1], [], ["timeout", "timeout", pick([2])]);
    expect(t.requests[2]?.menus[0]?.options[0]?.targets).toEqual([0, 2]);
    expect(t.damageLog).toEqual([[foe.seat, near.seat, 1]]);
    expect(t.can("驱虎")).toBe(false);
    phase(t, "play");
    expect(t.can("驱虎")).toBe(true);
  });
  it("驱虎没赢由对方伤自己，任一方空手不能发起", () => {
    const t = table("H10");
    t.turn.hp = 2;
    t.turn.hand.unshift(sample("C01", "club", 1));
    play(t, "驱虎", [1], [], ["timeout", "timeout", pick([1])]);
    expect(t.requests[2]?.prompt).toContain("节命");
    expect(t.seats[1].hand).toHaveLength(4);
    expect(t.damageLog).toEqual([[1, 0, 1]]);
    phase(t, "play");
    t.turn.hand = [];
    expect(t.can("驱虎")).toBe(false);
  });
  it("强袭可失体力或弃武器，结算前锁定目标，每阶段至多两次，同回合不重复", () => {
    const t = table("H11");
    t.turn.equipment = [sample("C22"), sample("C36")];
    const weapon = sample("C23");
    t.turn.hand.push(weapon);
    const cost = t.menu("强袭", true);
    expect(cost.ids).toEqual([weapon.id, t.turn.equipment[0]?.id]);
    play(t, "强袭", [1]);
    expect(t.turn.hp).toBe(3);
    expect(t.menu("强袭").targets).not.toContain(1);
    play(t, "强袭", [2], [weapon.id]);
    expect(t.damageLog).toEqual([
      [0, 1, 1],
      [0, 2, 1],
    ]);
    expect(t.can("强袭")).toBe(false);
    phase(t, "play");
    expect(t.menu("强袭").targets).toEqual([3, 4]);
  });
  it("仁德可分次多人，累计越过第二张时仅回复一次", () => {
    const t = table("H13");
    t.turn.hp = 1;
    const cards = t.turn.hand.map((c) => c.id);
    play(t, "仁德", [2], cards.slice(0, 1));
    expect(t.turn.hp).toBe(1);
    play(t, "仁德", [1], cards.slice(1, 3));
    play(t, "仁德", [3], cards.slice(3));
    expect(t.turn.hp).toBe(2);
    expect(t.can("仁德")).toBe(false);
  });
  it("制衡允许装备和手牌，不含判定区，按实际弃牌数摸牌", () => {
    const t = table("H25");
    t.turn.equipment = [sample("C22")];
    t.turn.judgments = [sample("C19")];
    const ids = t.menu("制衡").ids;
    expect(ids).toHaveLength(5);
    play(t, "制衡", [], ids);
    expect(t.turn.hand).toHaveLength(5);
    expect(t.turn.equipment).toEqual([]);
    expect(t.can("制衡")).toBe(false);
  });
  it("苦肉失去体力，先结算濒死，死亡后不摸牌，不产生伤害事件", () => {
    const t = table("H28");
    t.turn.hp = 2;
    play(t, "苦肉");
    expect(t.turn.hand).toHaveLength(6);
    const remaining = t.b.pile.length;
    play(t, "苦肉", [], [], Array(5).fill("timeout"));
    expect(t.turn.dead).toBe(true);
    expect(t.b.pile.length).toBe(remaining);
    expect(t.b.discard).toHaveLength(6);
    expect(t.damageLog).toEqual([]);
    expect(activeSkills(t)).toEqual([]);
  });
  it("反间让目标先猜再随机获得，猜错才造成伤害", () => {
    for (const suit of ["spade", "heart"] as const) {
      const t = table("H29");
      const hidden = sample("C06", suit);
      t.turn.hand = [hidden];
      const flow = useSkill(t, t.action("反间", [2]));
      const wait = flow.next();
      if (wait.done) throw new Error("反间未等待猜花色");
      expect(JSON.stringify(wait.value)).not.toContain(hidden.id);
      expect(t.randomCalls).toBe(0);
      expect(wait.value.actor).toBe(2);
      const key = wait.value.menus[0]?.options.find((o) => o.label.includes("红桃"))?.key;
      expect(key).toBeTruthy();
      resolve(flow, wait, [pick([], [], key)]);
      expect(t.randomCalls).toBe(1);
      expect(t.seats[2].hand).toContain(hidden);
      expect(t.damageLog.length).toBe(suit === "heart" ? 0 : 1);
      expect(t.can("反间")).toBe(false);
    }
  });
  it("结姻限两张手牌和受伤男性，青囊可指定受伤的自己", () => {
    const t = table("H32");
    t.seats[1].hp = 1;
    t.seats[2].hp = 1;
    t.seats[2].hero = "H30";
    t.turn.hp = 1;
    expect(t.menu("结姻").targets).toEqual([1]);
    expect(t.menu("结姻").minCards).toBe(2);
    play(t, "结姻", [1], t.menu("结姻").ids.slice(0, 2));
    expect([t.turn.hp, t.seats[1].hp]).toEqual([2, 2]);
    expect(t.can("结姻")).toBe(false);
    const h = table("H37");
    expect(h.can("青囊")).toBe(false);
    h.turn.hp = 1;
    play(h, "青囊", [0], h.menu("青囊").ids.slice(0, 1));
    expect(h.turn.hp).toBe(2);
    expect(h.can("青囊")).toBe(false);
  });
  it("天义拼点后写入回合结果，输赢均不可在同一阶段再用", () => {
    for (const win of [true, false]) {
      const t = table("H35");
      t.turn.hand.unshift(sample("C01", "club", win ? 13 : 1));
      t.seats[4].hand.unshift(sample("C01", "club", 6));
      t.seats[3].hand = [];
      expect(t.menu("天义").targets).toEqual([1, 2, 4]);
      play(t, "天义", [4], [], ["timeout", "timeout"]);
      expect(t.turn.flags.天义).toBe(win ? 1 : -1);
      expect(t.can("天义")).toBe(false);
    }
  });
  it("离间可弃装备，指定两个不同男性，空城不能作决斗目标", () => {
    const t = table("H39");
    t.seats[1].hero = "H16";
    t.seats[1].hand = [];
    t.seats[2].hero = "H30";
    t.seats[4].dead = true;
    const card = sample("C22");
    t.turn.equipment = [card];
    expect(t.menu("离间").pairs).toEqual([[1, 3]]);
    play(t, "离间", [1, 3], [card.id], ["timeout", "timeout"]);
    expect(t.requests.map((r) => r.stage)).toEqual(["counter", "respond"]);
    expect(t.damageLog).toEqual([[1, 3, 1]]);
    expect(t.duels).toEqual([[1, 3]]);
    expect(t.turn.equipment).toHaveLength(0);
    expect(t.can("离间")).toBe(false);
  });
  it("黄天仅其他群将可给真实张角主公一张闪或闪电，每回合一次", () => {
    const t = table("H38");
    t.lord.hero = "H40";
    const gift = [sample("C04"), sample("C21")];
    t.turn.hand.push(...gift);
    expect(t.menu("黄天").ids).toEqual(gift.map((c) => c.id));
    t.lord.disabled = true;
    expect(t.can("黄天")).toBe(false);
    t.lord.disabled = false;
    play(
      t,
      "黄天",
      [t.lord.seat],
      gift.slice(0, 1).map((c) => c.id),
    );
    expect(t.lord.hand).toContain(gift[0]);
    phase(t, "play");
    expect(t.can("黄天")).toBe(false);
    t.turn.flags = {};
    t.turn.hero = "H13";
    expect(t.can("黄天")).toBe(false);
    t.turn.hero = "H38";
    t.lord.role = "R02";
    expect(t.can("黄天")).toBe(false);
  });
  it("乱武按存活座次重算最近距离，不能跳过最近者打远人，未出杀只失体力，限定技跨回合有效", () => {
    const t = table("H46");
    t.seats[1].hp = 1;
    t.seats[2].hero = "H16";
    t.seats[2].hand = [];
    play(t, "乱武", [], [], Array(6).fill("timeout"));
    expect(t.requests.filter((r) => r.stage === "rescue").map((r) => r.actor)).toEqual([0, 1]);
    expect(t.chaos).toEqual([
      [1, [0]],
      [2, [0, 3]],
      [3, [4]],
      [4, [0, 3]],
    ]);
    expect(t.seats.map((p) => p.hp)).toEqual([4, 0, 3, 3, 3]);
    expect(t.damageLog).toEqual([]);
    t.turn.flags = {};
    expect(t.can("乱武")).toBe(false);
  });
});

describe("阶段触发、跳过和暂停", () => {
  it("突袭可选一至两人，各取一张，不能选自己、空手者和阵亡者", () => {
    const t = table("H04");
    t.seats[1].hand = [];
    t.seats[3].dead = true;
    phase(t, "draw", [pick([4, 2])]);
    const op = t.requests[0]?.menus[0]?.options[0];
    expect([op?.targets, op?.minTargets, op?.maxTargets]).toEqual([[2, 4], 1, 2]);
    expect(t.seats.map((p) => p.hand.length)).toEqual([6, 0, 3, 4, 3]);
    expect(t.randomCalls).toBe(2);
    expect(t.skip.draw).toBe(true);
    const b = table("H04");
    b.seats[1].hero = "H31";
    b.seats[1].hand = [sample("C03")];
    phase(b, "draw", [pick([1, 3]), pick()]);
    expect(b.requests[1]?.actor).toBe(1);
    expect(b.seats[1].hand).toHaveLength(1);
    expect(b.turn.hand).toHaveLength(6);
  });
  it.each([
    ["H05", "裸衣", 1],
    ["H29", "英姿", 3],
  ] as const)("%s 的%s替换普通摸牌，超时仍由公共流程摸牌", (hero, skill, count) => {
    const t = table(hero);
    phase(t, "draw", ["timeout"]);
    expect(t.skip.draw).toBeUndefined();
    expect(t.turn.hand.length).toBe(4);
    phase(t, "draw", [pick()]);
    expect(t.skip.draw).toBe(true);
    expect(t.turn.hand.length).toBe(4 + count);
    expect(t.turn.flags.裸衣).toBe(skill === "裸衣" ? 1 : undefined);
    phase(t, "draw");
    expect(t.turn.hand.length).toBe(4 + count);
  });
  it("洛神每次重新询问，红牌中止，鬼才改判后只收入最终黑牌", () => {
    const t = table("H07");
    const takeRed = () => {
      const i = t.b.pile.findIndex((c) => c.suit === "heart" || c.suit === "diamond");
      if (i < 0) throw new Error("洛神判例缺少红牌");
      return need(t.b.pile.splice(i, 1)[0]);
    };
    const old = takeRed();
    const red = takeRed();
    t.b.pile.unshift(old, red);
    t.seats[1].hero = "H02";
    const black = t.extract("C03");
    t.seats[1].hand.push(black);
    phase(t, "prepare", [pick(), pick([], [black.id]), pick(), "timeout"]);
    expect(t.turn.hand.at(-1)).toEqual(black);
    expect(t.b.discard).toEqual([old, red]);
    expect(t.b.processing).toEqual([]);
    checkCards(t.b);
    const b = table("H07");
    b.b.pile.unshift(b.extract("C03"));
    phase(b, "prepare", [pick(), "timeout"]);
    expect(b.turn.hand.length).toBe(5);
    checkCards(b.b);
  });
  it("据守翻面摸四张，选装备则替换同槽并触发失去白银狮子，普通牌弃置", () => {
    const t = table("H08");
    t.turn.hp = 2;
    const old = t.extract("C36"),
      armor = t.extract("C33");
    t.turn.equipment = [old];
    t.b.pile.unshift(armor);
    phase(t, "finish", [pick(), pick([], [armor.id])]);
    expect(t.turn.flipped).toBe(true);
    expect(t.turn.hp).toBe(3);
    expect(t.turn.hand).toHaveLength(7);
    expect(t.turn.equipment).toEqual([armor]);
    expect(t.b.discard).toEqual([old]);
    const b = table("H08");
    const first = need(b.turn.hand[0]);
    phase(b, "finish", [pick(), "timeout"]);
    expect(b.b.discard).toEqual([first]);
    expect(b.turn.hand.length).toBe(7);
  });
  it("神速三项分别扣除阶段、装备和翻面，忽略距离但仍遵守空城", () => {
    const t = table("H09");
    t.seats[1].hero = "H16";
    t.seats[1].hand = [];
    phase(t, "prepare", [pick([2]), "timeout"]);
    expect(t.requests[0]?.menus[0]?.options[0]?.targets).toEqual([2, 3, 4]);
    expect(t.skip).toEqual({ judge: true, draw: true });
    phase(t, "play", ["timeout"]);
    expect(t.requests[0]?.menus[0]?.options.map((o) => o.type)).toEqual(["pass"]);
    expect(t.skip.play).toBeUndefined();
    const horse = sample("C42");
    t.turn.equipment = [horse];
    phase(t, "play", [pick([3], [horse.id]), "timeout"]);
    expect(t.b.discard).toEqual([horse]);
    phase(t, "discard", [pick([4]), "timeout"]);
    expect(t.slashes).toEqual([
      [0, 2],
      [0, 3],
      [0, 4],
    ]);
    expect(t.skip).toEqual({ judge: true, draw: true, play: true, discard: true });
    expect(t.turn.flipped).toBe(true);
    const b = table("H09");
    b.skip.play = true;
    b.turn.equipment = [sample("C22")];
    phase(b, "play");
    phase(b, "discard", ["timeout"]);
    expect(b.turn.flipped).toBe(false);
    expect(b.slashes).toEqual([]);
  });
  it("观星不因减员少看，顶底顺序可控，投影不泄露私选，强制超时原序放回", () => {
    const t = table("H16");
    t.seats[1].dead = true;
    t.seats[2].dead = true;
    t.b.phase = "prepare";
    const old = t.b.pile.slice();
    const cards = old
      .slice(0, 5)
      .reverse()
      .map((c) => c.id);
    const f = phaseSkills(t);
    const ask = f.next();
    if (ask.done) throw new Error("没有观星询问");
    const second = f.next([
      {
        seat: 0,
        action: { type: "skill", key: "invoke", targets: [], cards: [] },
        timedOut: false,
        elapsed: 1,
      },
    ]);
    if (second.done) throw new Error("没有排序窗口");
    const w: Window = { ...second.value, opened: 100, answers: [] };
    expect(view(t.b, w, 0).self?.privateCards).toEqual(old.slice(0, 5));
    for (const seat of [null, 1, 3]) {
      const json = JSON.stringify(view(t.b, w, seat));
      for (const key of cards) expect(json).not.toContain(`"${key}"`);
    }
    const order = { type: "order", key: "hero:guanxing", targets: [], cards, split: 2 } as const;
    const valid = { ...order, targets: [] };
    for (const split of [undefined, -1, 0.5, 6]) {
      expect(
        legal(
          w,
          0,
          split === undefined
            ? { type: "order", key: order.key, targets: [], cards }
            : { ...valid, split },
        ),
      ).toBe(false);
    }
    expect(legal(w, 3, valid)).toBe(false);
    expect(legal(w, 0, { ...valid, cards: cards.map(() => need(cards[0])) })).toBe(false);
    expect(legal(w, 0, valid)).toBe(true);
    const timed = structuredClone(w);
    expire(timed);
    expect(timed.answers[0]?.action).toMatchObject({
      split: 5,
      cards: old.slice(0, 5).map((c) => c.id),
    });
    resolve(f, second, [pick([], cards, undefined, 2)]);
    expect(t.b.pile).toEqual([
      ...old.slice(3, 5).reverse(),
      ...old.slice(5),
      ...old.slice(0, 3).reverse(),
    ]);
    expect(t.b.processing).toHaveLength(0);
    const b = table("H16");
    const before = b.b.pile.slice();
    phase(b, "prepare", [pick(), "timeout"]);
    expect(b.b.pile).toEqual(before);
  });
  it("再起按已失体力加一，红桃弃置并回复，其余入手，满体力无此选项", () => {
    const t = table("H23");
    phase(t, "draw");
    t.turn.hp = 2;
    const red = sample("C05", "heart"),
      black = sample("C03", "club"),
      red2 = sample("C04", "heart");
    t.b.pile.unshift(red, black, red2);
    phase(t, "draw", [pick()]);
    expect(t.turn.hp).toBe(4);
    expect(t.turn.hand.at(-1)).toEqual(black);
    expect(t.b.discard).toEqual([red, red2]);
    expect(t.b.processing).toHaveLength(0);
    expect(t.skip.draw).toBe(true);
  });
  it("克己只有本回合没使用或打出杀才可跳弃牌", () => {
    const t = table("H27");
    t.turn.flags.用杀 = 1;
    phase(t, "discard");
    expect(t.skip.discard).toBeUndefined();
    t.turn.flags = {};
    phase(t, "discard", ["timeout"]);
    expect(t.skip.discard).toBeUndefined();
    phase(t, "discard", [pick()]);
    expect(t.skip.discard).toBe(true);
  });
  it.each([
    ["draw", 6],
    ["discard", 2],
  ] as const)("英魂由本人指定其他人，目标负责选弃牌，方案 %s", (kind, n) => {
    const t = table("H34");
    phase(t, "prepare");
    t.turn.hp = 1;
    phase(t, "prepare", [pick([1], [], `hero:yinghun-${kind}`), "timeout"]);
    expect(t.requests.map((r) => r.actor)).toEqual([0, 1]);
    expect(t.requests[0]?.menus[0]?.options[0]?.targets).not.toContain(0);
    expect(t.seats[1].hand.length).toBe(n);
  });
  it("闭月只在结束阶段可选，双雄按最终判定色记录并获得判定牌", () => {
    const t = table("H39");
    phase(t, "prepare");
    phase(t, "finish", ["timeout"]);
    expect(t.turn.hand).toHaveLength(4);
    phase(t, "finish", [pick()]);
    expect(t.turn.hand).toHaveLength(5);
    for (const suit of ["diamond", "club"] as const) {
      const b = table("H44");
      const card = sample("C04", suit);
      b.b.pile.unshift(card);
      phase(b, "draw", [pick()]);
      expect(b.turn.hand.at(-1)).toEqual(card);
      expect(b.turn.flags.双雄).toBe(suit === "club" ? -1 : 1);
      expect(b.skip.draw).toBe(true);
    }
  });
  it("崩坏并列最低不触发，忽略死者，强制二选一且超时按固定首项", () => {
    const t = table("H48");
    t.seats[1].hp = 0;
    t.seats[1].dead = true;
    phase(t, "finish");
    t.seats[2].hp = 2;
    phase(t, "finish", [pick([], [], "hero:benghuai-max")]);
    expect([t.turn.hp, t.turn.maxHp]).toEqual([3, 3]);
    expect(t.requests[0]?.menus[0]?.options.map((o) => o.type)).toEqual(["skill", "skill"]);
    phase(t, "finish", ["timeout"]);
    expect([t.turn.hp, t.turn.maxHp]).toEqual([2, 3]);
    phase(t, "finish");
  });
  it("被断肠或阵亡时不生成本人技能，非出牌阶段没有出牌技", () => {
    const t = table("H29");
    t.turn.disabled = true;
    expect(activeSkills(t)).toEqual([]);
    phase(t, "draw");
    t.turn.disabled = false;
    expect(activeSkills(t)).toEqual([]);
    t.turn.dead = true;
    phase(t, "draw");
  });
});

describe("手牌私密与多层续算", () => {
  it("神速第二项的公开等待不随手牌中是否有装备改变", () => {
    function pair(hasEquipment: boolean) {
      const t = table("H09");
      if (hasEquipment) t.turn.hand[0] = t.extract("C33");
      else t.turn.hand[0] = t.extract("C05");
      const flow = phaseSkills(t);
      const next = flow.next();
      if (next.done) throw new Error("旁观能够通过是否出现神速询问推断装备");
      const w = { ...next.value, opened: 100, answers: [] };
      return {
        pub: view(t.b, w, null),
        other: view(t.b, w, 1),
        own: view(t.b, w, 0).self?.actions.map((o) => o.type),
      };
    }
    const a = pair(false),
      b = pair(true);
    expect(a.pub).toEqual(b.pub);
    expect(a.other).toEqual(b.other);
    expect(a.own).toEqual(["pass"]);
    expect(b.own).toEqual(["skill", "pass"]);
  });
  it("苦肉濒死由下家给桃恢复，原技能只摸一次，手牌和弃牌守恒", () => {
    const t = table("H28");
    t.turn.hp = 1;
    const peach = t.extract("C05");
    t.seats[1].hand.unshift(peach);
    const tail = t.b.pile.slice(2);
    play(t, "苦肉", [], [], ["timeout", pick([], [peach.id])]);
    expect(t.requests.map((r) => [r.stage, r.actor])).toEqual([
      ["rescue", 0],
      ["rescue", 1],
    ]);
    expect(t.turn.hp).toBe(1);
    expect(t.turn.hand).toHaveLength(6);
    expect(t.b.discard).toEqual([peach]);
    expect(t.b.pile).toEqual(tail);
    expect(t.damageLog).toEqual([]);
    checkCards(t.b);
  });
  it("乱武可实际使用杀并等待闪，回来后由下一席行动，不重复结算", () => {
    const t = table("H46");
    const slash = need(t.seats[1].hand[0]);
    const dodge = t.extract("C04");
    t.seats[2].hand.push(dodge);
    play(
      t,
      "乱武",
      [],
      [],
      [pick([2], [slash.id]), pick([], [dodge.id]), "timeout", "timeout", "timeout"],
    );
    expect(t.requests.map((r) => r.actor)).toEqual([1, 2, 2, 3, 4]);
    expect(t.b.discard).toEqual([dodge, slash]);
    expect(t.seats.map((p) => p.hp)).toEqual([4, 4, 3, 3, 3]);
    expect(t.damageLog).toEqual([]);
    checkCards(t.b);
  });
  it("裸衣增加杀和决斗伤害，但不放大其他伤害", () => {
    const t = table("H05");
    phase(t, "draw", [pick()]);
    t.b.phase = "play";
    const slash = t.slash(t.turn, t.at(1));
    resolve(slash, slash.next(), ["timeout"]);
    const duel = t.duel(t.turn, t.at(2));
    resolve(duel, duel.next(), ["timeout", "timeout"]);
    const other = t.damage(t.turn, t.at(3), 1);
    resolve(other, other.next(), []);
    expect(t.damageLog).toEqual([
      [0, 1, 2],
      [0, 2, 2],
      [0, 3, 1],
    ]);
    checkCards(t.b);
  });
});

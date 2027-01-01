import { describe, expect, it } from "vitest";
import { checkCards, need } from "../src/board.js";
import { fenghuoEngine as engine } from "../src/index.js";
import { Round } from "./round-fixture.js";

function resume(r: Round) {
  const original = r.state;
  r.restore();
  expect(r.state).toEqual(original);
  checkCards(r.b);
}
const at = (r: Round, n = 0) => need(r.b.players[n]);
const hpLost = (r: Round, n = 0) => at(r, n).maxHp - at(r, n).hp;
const skill = (r: Round, name: string, targets?: number[], cards?: string[], seat = 0) =>
  r.act(seat, (o) => o.skill === name, targets, cards);
const hand = (r: Round, n = 0) => need(r.view(n).self).hand;
function endPlay(r: Round) {
  r.act(0, (o) => o.type === "end");
  if (r.window.stage === "discard") r.timeout();
}
function wound(r: Round) {
  r.play(0, "C01", [1]);
  r.pass(1);
  expect(hpLost(r, 1)).toBe(1);
}

describe.each([5, 8] as const)("%i 席·实发手牌和 SDK 日志回放", (seats) => {
  const lineup = (hero: string, second = "H14") =>
    [hero, second, "H15", "H17", "H20", "H21", "H26", "H12"].slice(0, seats);
  it("突袭实际取走两人各一张，随机记录重放后完全相同", () => {
    const r = new Round(lineup("H04"));
    const before = r.randomCalls;
    const first = hand(r, 1).at(-1),
      last = hand(r, seats - 1).at(-1);
    skill(r, "突袭", [seats - 1, 1]);
    expect(r.randomCalls - before).toBe(2);
    expect(hand(r).slice(-2)).toEqual([last, first]);
    resume(r);
    expect(hand(r, 1)).toHaveLength(3);
    expect(hand(r, seats - 1)).toHaveLength(3);
  });
  it("裸衣只摸一张，杀的响应恢复后只增伤一次", () => {
    const r = new Round(lineup("H05"), [["C01"]]);
    skill(r, "裸衣");
    expect(hand(r)).toHaveLength(5);
    r.play(0, "C01", [1]);
    resume(r);
    r.pass(1);
    expect(hpLost(r, 1)).toBe(2);
    expect(r.view().turn).toBe(0);
  });
  it("据守摸四翻面，重启后本人从手牌选装备，下一家接续", () => {
    const r = new Round(lineup("H08"), [], ["C01", "C01", "C33"]);
    endPlay(r);
    skill(r, "据守");
    expect(at(r).flipped).toBe(true);
    expect(hand(r)).toHaveLength(9);
    const armor = need(hand(r).find((c) => c.artId === "C33"));
    resume(r);
    skill(r, "据守", [], [armor.id]);
    expect(at(r).equipment).toEqual([armor]);
    expect(r.view().turn).toBe(1);
  });
  it.each([
    ["H10", "驱虎"],
    ["H35", "天义"],
  ] as const)("%s %s 拼点私选未公开，恢复后才同时揭晓", (hero, name) => {
    const r = new Round(lineup(hero, "H48"));
    skill(r, name, [1]);
    const selected = need(hand(r).at(-1));
    r.act(0, (o) => o.key === "compare", [], [selected.id]);
    expect(JSON.stringify(r.view(1))).not.toContain(`"${selected.id}"`);
    expect(r.window.actor).toBe(1);
    resume(r);
    const second = need(hand(r, 1)[0]);
    r.act(1, (o) => o.key === "compare", [], [second.id]);
    if (name === "驱虎") {
      if (selected.rank > second.rank) {
        skill(r, name, [2]);
        expect(hpLost(r, 2)).toBe(1);
      } else {
        expect(hpLost(r)).toBe(1);
        if (r.window.stage === "skill") r.timeout();
      }
    } else expect(at(r).flags.天义).toBe(selected.rank > second.rank ? 1 : -1);
    expect(r.menu(0).some((o) => o.skill === name)).toBe(false);
    resume(r);
  });
  it("强袭两种成本，跨刷新和旧目标重放仍不能重复指定", () => {
    const r = new Round(lineup("H11"), [["C22"]]);
    const weapon = need(hand(r).find((c) => c.artId === "C22"));
    const a = skill(r, "强袭", [1]);
    resume(r);
    expect(
      engine.reduce(r.state, { ...a, actionId: "again", expectedVersion: r.b.version }, r.ctx()),
    ).toBeNull();
    r.act(0, (o) => o.skill === "强袭" && o.ids.includes(weapon.id), [2], [weapon.id]);
    expect([hpLost(r), hpLost(r, 1), hpLost(r, 2)]).toEqual([1, 1, 1]);
    expect(r.menu(0).some((o) => o.skill === "强袭")).toBe(false);
  });
  it("仁德先在决斗中受伤，分两次交牌跨刷新回复一次", () => {
    const r = new Round(lineup("H13"), [["C10"], ["C01"]]);
    r.play(0, "C10", [1]);
    r.timeout();
    r.act(1, (o) => o.face === "C01");
    r.pass(0);
    expect(hpLost(r)).toBe(1);
    skill(r, "仁德", [1]);
    resume(r);
    skill(r, "仁德", [2]);
    expect(hpLost(r)).toBe(0);
    expect(hand(r, 2)).toHaveLength(5);
  });
  it("制衡一次弃多张，重发原动作无效", () => {
    const r = new Round(lineup("H25"));
    const ids = hand(r).map((c) => c.id);
    const c = skill(r, "制衡", [], ids);
    resume(r);
    expect(engine.reduce(r.state, c, r.ctx())).toBeNull();
    expect(hand(r)).toHaveLength(ids.length);
    expect(hand(r).some((x) => ids.includes(x.id))).toBe(false);
    expect(r.menu(0).some((o) => o.skill === "制衡")).toBe(false);
  });
  it("克己无杀才可保留超额手牌，响应杀同样计入", () => {
    const r = new Round(lineup("H27"));
    endPlay(r);
    skill(r, "克己");
    expect(hand(r)).toHaveLength(6);
    resume(r);
    const used = new Round(lineup("H27"), [["C10", "C01"], ["C01"]], ["C01", "C01"]);
    used.play(0, "C10", [1]);
    used.timeout();
    used.act(1, (o) => o.face === "C01");
    used.act(0, (o) => o.face === "C01");
    used.pass(1);
    expect(at(used).flags.用杀).toBe(1);
    endPlay(used);
    expect(used.view().turn).toBe(1);
  });
  it("苦肉失去体力，回放不增加摸牌或重复扣血", () => {
    const r = new Round(lineup("H28"));
    skill(r, "苦肉");
    resume(r);
    expect(hpLost(r)).toBe(1);
    expect(hand(r)).toHaveLength(8);
  });
  it("英姿多摸与反间猜花色是独立窗口，猜完只抽一次", () => {
    const r = new Round(lineup("H29"));
    skill(r, "英姿");
    expect(hand(r)).toHaveLength(7);
    skill(r, "反间", [1]);
    resume(r);
    const c = need(hand(r).at(-1));
    const n = r.randomCalls;
    r.act(1, (o) => o.key === `hero:fanjian-${c.suit}`);
    expect(r.randomCalls - n).toBe(1);
    expect(hpLost(r, 1)).toBe(0);
    expect(hand(r, 1).at(-1)).toEqual(c);
    resume(r);
  });
  it.each([
    ["H32", "结姻", 2],
    ["H37", "青囊", 1],
  ] as const)("%s %s 受伤后开放、弃牌并回复", (hero, name, cost) => {
    const r = new Round(lineup(hero), [["C01"]]);
    expect(r.menu(0).some((o) => o.skill === name)).toBe(false);
    wound(r);
    const old = hand(r).length;
    skill(r, name, [1]);
    expect(hpLost(r, 1)).toBe(0);
    expect(hand(r)).toHaveLength(old - cost);
    resume(r);
  });
  it("离间先询问无懈，决斗结算后闭月，不在应答者手中扣技能成本", () => {
    const r = new Round(lineup("H39"));
    skill(r, "离间", [1, 2]);
    expect(r.window.stage).toBe("counter");
    resume(r);
    r.timeout();
    r.pass(2);
    expect(hpLost(r, 2)).toBe(1);
    expect(hand(r, 1)).toHaveLength(4);
    endPlay(r);
    const before = hand(r).length;
    skill(r, "闭月");
    expect(hand(r)).toHaveLength(before + 1);
    resume(r);
  });
  it("黄天由群将主动交给主公，第二张不再获准", () => {
    const r = new Round(lineup("H40", "H38"), [[], ["C04", "C21"]]);
    endPlay(r);
    const count = hand(r).length;
    skill(r, "黄天", [0], undefined, 1);
    resume(r);
    expect(hand(r)).toHaveLength(count + 1);
    expect(r.menu(1).some((o) => o.skill === "黄天")).toBe(false);
  });
  it("双雄收入判定牌且仅有相反色手牌能转为决斗", () => {
    const r = new Round(lineup("H44"), [["C03"]], [["C01", "heart"]]);
    skill(r, "双雄");
    expect(hand(r)).toHaveLength(5);
    const convert = need(r.menu(0).find((o) => o.skill === "双雄"));
    const id = need(convert.ids[0]);
    const card = need(hand(r).find((c) => c.id === id));
    expect(["spade", "club"]).toContain(card.suit);
    skill(r, "双雄", [1]);
    resume(r);
    r.timeout();
    r.pass(1);
    expect(hpLost(r, 1)).toBe(1);
  });
  it("崩坏必须选择，恢复后超时执行固定首项", () => {
    const r = new Round(lineup("H48"));
    endPlay(r);
    resume(r);
    expect(r.menu(0).map((o) => o.skill)).toEqual(["崩坏", "崩坏"]);
    r.timeout();
    expect(hpLost(r)).toBe(1);
    expect(r.view().turn).toBe(1);
  });
  it.each([
    ["H23", "再起"],
    ["H34", "英魂"],
  ] as const)("%s %s 在受伤的非主公席下一回合触发", (hero, name) => {
    const r = new Round(
      lineup("H13", hero),
      [["C01"]],
      ["C01", "C01", ["C01", "heart"], ["C01", "spade"]],
    );
    wound(r);
    endPlay(r);
    expect(r.window.actor).toBe(1);
    skill(r, name, name === "英魂" ? [0] : [], undefined, 1);
    resume(r);
    if (name === "英魂") {
      expect(r.window.stage).toBe("discard");
      expect(r.window.actor).toBe(0);
      r.timeout();
      expect(r.view().turn).toBe(1);
    } else {
      expect(hpLost(r, 1)).toBe(0);
      expect(hand(r, 1)).toHaveLength(5);
    }
  });
});

import { expect, it } from "vitest";
import { checkCards, need } from "../src/board.js";
import { fenghuoEngine as engine } from "../src/engine.js";
import { Match } from "../src/match.js";
import { confirmedRules, trial } from "../src/trial.js";
import { Arena, play } from "./arena.js";
import { eight, plain, Round } from "./round-fixture.js";

it("锁定开发者已确认的阶段时限、起始摸牌、首轮行动顺序及主公未选归池", () => {
  expect(confirmedRules.ms).toEqual({
    lord: 30000,
    choose: 30000,
    play: 40000,
    respond: 10000,
    counter: 5000,
    skill: 10000,
    rescue: 10000,
    discard: 15000,
  });
  const r = new Round(["H01", "H13", "H25", "H40", "H48"], [], [], true);
  expect(r.due - r.now).toBe(30000);
  r.choose(0);
  const offered = r.b.players.slice(1).flatMap((p) => p.candidates);
  for (const hero of ["H13", "H25", "H40", "H48"]) expect(offered).toContain(hero);
  for (let i = 1; i < 5; i++) r.choose(i);
  for (let i = 0; i < 5; i++) {
    expect(r.view().actor).toBe(i);
    expect(r.view().stage).toBe("play");
    expect(r.due - r.now).toBe(40000);
    expect(r.view().players[i]?.count).toBe(6);
    const hp = need(r.view().players[i]).hp;
    const hand = need(r.view(i).self).hand;
    r.timeout();
    if (hp < 6) {
      expect(r.view().stage).toBe("discard");
      expect(r.due - r.now).toBe(15000);
      r.timeout();
      expect(r.view(i).self?.hand).toEqual(hand.slice(6 - hp));
    }
  }
  expect(r.view().phase).toBe("finish");
  expect(r.due - r.now).toBe(10000);
  r.timeout();
  expect(r.view().round).toBe(2);
  expect(r.view().turn).toBe(0);
});
it("救援起点取当前行动席，跳过阵亡者，非濒死者只能交桃", () => {
  const m = new Arena("H15", "H17", "H26", "H14", "H12");
  m.b.turn = 3;
  m.q.dead = true;
  m.t.hp = 1;
  m.hand(3, "C06");
  m.hand(2, "C06");
  m.run(m.damage(m.at(3), m.t, 1), "timeout", "timeout", "timeout", { face: "C06" });
  expect(m.requests.map((w) => w.actor)).toEqual([3, 4, 0, 2]);
  expect(m.requests.every((w) => w.ms === 10000 && w.stage === "rescue")).toBe(true);
  expect(m.requests[0]?.menus[0]?.options.map((o) => o.type)).toEqual(["pass"]);
  expect(m.t.hp).toBe(1);
  expect(m.t.dead).toBe(false);
});
it("主公误杀忠臣仅弃手牌和装备，其他角色误杀没有惩罚，非终局击杀反贼摸三", () => {
  for (const killer of [0, 2]) {
    const m = new Arena();
    const attacker = m.at(killer);
    m.hand(killer, "C06");
    m.arm(killer, "C30");
    attacker.judgments.push(m.extract("C19"));
    m.run(m.damage(attacker, m.q, 4), "timeout", "timeout", "timeout", "timeout", "timeout");
    expect(m.q.dead).toBe(true);
    expect(attacker.judgments.length).toBe(1);
    expect(attacker.hand.length).toBe(Number(killer !== 0));
    expect(attacker.equipment.length).toBe(Number(killer !== 0));
    const other = m.at(3);
    m.run(m.damage(attacker, other, other.hp), "timeout", "timeout", "timeout", "timeout");
    expect(other.dead).toBe(true);
    expect(attacker.hand.length).toBe(Number(killer !== 0) + 3);
    expect(m.distance(m.p, m.t)).toBe(1);
    expect(m.b.result).toBeNull();
  }
});
it("最后一名反贼阵亡立即判胜，不再摸三张或结算后续连环伤害", () => {
  const m = new Arena();
  m.at(3).dead = true;
  m.at(4).dead = true;
  m.t.chained = m.q.chained = true;
  m.t.hp = 1;
  m.run(m.damage(m.p, m.t, 1, { element: "fire" }), "timeout", "timeout", "timeout");
  expect(m.b.result?.winner).toBe("lord");
  expect(m.p.hand.length).toBe(0);
  expect(m.q.hp).toBe(m.q.maxHp);
  expect(m.b.pile.length).toBe(160);
});
it("无来源伤害不触发击杀奖励，伤害来源阵亡时不摸牌", () => {
  for (const unowned of [true, false]) {
    const m = new Arena();
    m.q.dead = true;
    m.run(m.damage(unowned ? null : m.q, m.t, 4), "timeout", "timeout", "timeout", "timeout");
    expect(m.t.dead).toBe(true);
    expect(m.players.every((p) => p.hand.length === 0)).toBe(true);
  }
});
it("摸牌不足时只重洗弃牌，处理中、装备、他人手牌、创和判定牌不得回堆", () => {
  const m = new Arena();
  m.b.phase = "draw";
  const weapon = m.arm(0, "C28"),
    judge = m.extract("C20"),
    held = m.extract("C03"),
    wound = m.extract("C04");
  m.q.judgments.push(judge);
  m.b.processing.push(held);
  m.t.wounds.push(wound);
  const a = m.extract("C06"),
    b = m.extract("C08");
  m.b.discard.push(a, b);
  m.q.hand.push(...m.b.pile.splice(1));
  const first = need(m.b.pile[0]);
  const calls: number[] = [];
  const match = new Match(m.b, (n) => {
    calls.push(n);
    return 0;
  });
  m.run(match.unit());
  expect(calls).toEqual([2]);
  expect(m.p.hand).toEqual([first, b]);
  expect(m.b.pile).toEqual([a]);
  expect(m.b.processing).toEqual([held]);
  expect(m.p.equipment).toEqual([weapon]);
  expect(m.q.judgments).toEqual([judge]);
  expect(m.t.wounds).toEqual([wound]);
});
it("仍无牌可发时以异常中止并保全实体，不套用任一阵营输赢", () => {
  const m = new Arena();
  m.b.phase = "draw";
  m.q.hand.push(...m.b.pile.splice(1));
  m.run(m.unit());
  expect(m.b.result?.winner).toBeNull();
  expect(m.b.result?.reason).toContain("无牌可发");
  expect(m.b.result?.players.every((p) => p.won === null)).toBe(true);
  checkCards(m.b);
});
it("酒后出杀、反击死亡与同批全退不追改已结结果；到点先判截止，旧令无效", () => {
  const r = new Round(eight, [["C06", "C01"]]);
  r.play(0, "C06");
  r.play(0, "C01", [1]);
  const command = r.command(1, r.action(need(r.menu(1).find((o) => o.type === "pass"))));
  const timer = need(engine.timer(r.state));
  const leaveAll = { ...r.ctx(), now: timer.deadline, leaving: eight.map((_, i) => i) };
  expect(engine.reduce(r.state, command, leaveAll)).toBeNull();
  const final = need(engine.timeout(r.state, timer, leaveAll)).state;
  expect(engine.finish(final)?.winner).toBeNull();
  expect(engine.finish(final)?.players.every((p) => p.left)).toBe(true);
  expect(engine.reduce(final, command, leaveAll)).toBeNull();
  expect(engine.timeout(final, timer, leaveAll)).toBeNull();
  expect(engine.finish(engine.restore(engine.snapshot(final)))).toEqual(engine.finish(final));
  checkCards(final.board);
});
it("常规网络离线不算全退，转回合后仍标记离线且时钟不重发", () => {
  const r = new Round(plain);
  for (let i = 0; i < plain.length; i++)
    r.state = need(engine.presence(r.state, i, "offline", r.ctx())).state;
  const deadline = r.due;
  r.restore();
  expect(r.view().players.every((p) => p.offline && !p.left)).toBe(true);
  expect(r.due).toBe(deadline);
  r.timeout();
  r.timeout();
  expect(r.view().turn).toBe(1);
  expect(r.b.result).toBeNull();
  expect(r.view().players.every((p) => p.offline && !p.left)).toBe(true);
});
it("极端长局试算边界仅作异常中止，不按谁先出牌或剩余体力结算", () => {
  const m = new Arena();
  m.b.turn = 4;
  m.b.round = trial.maxRounds;
  m.b.phase = "finish";
  m.run(m.unit());
  expect(m.b.result?.winner).toBeNull();
  expect(m.b.result?.reason).toContain("试局轮数");
});
it("伤害来源在响应链中离场后，原行动者不会获得额外出牌窗口", () => {
  const m = new Arena("H15", "H03");
  m.p.hp = 1;
  m.hand(0, "C01");
  m.top("club");
  m.use(play("C01", 1), "pass", { skill: "刚烈" }, "pass", "pass", "pass", "pass", "pass");
  expect(m.p.dead).toBe(true);
  expect(m.b.result?.winner).toBe("rebel");
  checkCards(m.b);
});

import { describe, expect, it } from "vitest";
import { checkCards, createBoard, heroOf, need } from "../src/board.js";
import { Match } from "../src/match.js";
import { fenghuoVersion } from "../src/protocol.js";
import { EndOfGame } from "../src/table.js";
import { trial } from "../src/trial.js";
import { Round } from "./round-fixture.js";
import { resolve } from "./skill-table.js";

function prepare(seats: 5 | 8) {
  const b = createBoard({ gameId: "rulings", ruleVersion: fenghuoVersion, seats }, (n) => n - 1);
  b.round = 1;
  b.phase = "play";
  b.playMs = trial.ms.play;
  const m = new Match(b, (n) => n - 1);
  for (const q of m.players) {
    q.hero = need(["H11", "H14", "H15", "H17", "H20", "H21", "H12", "H26"][q.seat]);
    q.hp = q.maxHp = heroOf(q).baseHp + Number(q === m.lord);
    q.candidates = [];
  }
  function extract(face: string) {
    const i = b.pile.findIndex((c) => c.artId === face);
    if (i === -1) throw new Error("缺少指定牌");
    return need(b.pile.splice(i, 1)[0]);
  }
  return { m, b, extract };
}

describe.each([5, 8] as const)("%i 席·已确认的计时、救援、奖惩和洗牌", (seats) => {
  it("主公未选归池，普通武将可任主公，首轮也摸二，响应停钟后只用剩余时长", () => {
    const heroes = ["H15", "H01", "H13", "H25", "H40", "H48", "H14", "H26"].slice(0, seats);
    const r = new Round(heroes, [["C01"]], [], true);
    expect(r.due - r.now).toBe(30000);
    const pool = need(r.view(0).self).candidates;
    expect(pool.slice(0, 5)).toEqual(["H01", "H13", "H25", "H40", "H48"]);
    expect(pool).toHaveLength(8);
    expect(new Set(pool).size).toBe(8);
    r.choose(0);
    expect(r.due - r.now).toBe(30000);
    const remaining = new Set<string>();
    for (let i = 1; i < seats; i++) {
      const candidates = need(r.view(i).self).candidates;
      expect(candidates.length).toBe(5);
      for (const id of candidates) remaining.add(id);
      r.choose(i);
    }
    expect(remaining.size).toBe((seats - 1) * 5);
    expect(remaining.has("H15")).toBe(false);
    expect(remaining.has("H01")).toBe(true);
    expect(r.view().players.map((p) => p.count)).toEqual([6, ...Array(seats - 1).fill(4)]);
    expect(r.due - r.now).toBe(40000);
    r.now += 27999;
    r.play(0, "C01", [1]);
    expect(r.due - r.now).toBe(10000);
    r.timeout();
    // 曹操受伤后可发动奸雄，原出牌钟继续暂停。
    expect(r.window.stage).toBe("skill");
    expect(r.due - r.now).toBe(10000);
    r.timeout();
    expect(r.due - r.now).toBe(12000);
    r.restore();
    expect(r.due - r.now).toBe(12000);
    r.timeout();
    expect(r.view().turn).toBe(1);
    expect(r.view().players[1]?.count).toBe(6);
    expect(r.menu(1).some((o) => o.skill === "护驾")).toBe(false);
    r.timeout();
    expect(r.window.stage).toBe("discard");
    expect(r.due - r.now).toBe(15000);
  });
  it("无懈每层五秒，决斗要求杀十秒，反制和重启都不重发出牌时间", () => {
    const heroes = ["H15", "H14", "H17", "H20", "H21", "H26", "H12", "H28"].slice(0, seats);
    const r = new Round(heroes, [["C10", "C18", "C18"]]);
    r.now += 27999;
    r.play(0, "C10", [1]);
    for (let i = 0; i < 2; i++) {
      expect(r.window.stage).toBe("counter");
      expect(r.due - r.now).toBe(5000);
      r.act(0, (o) => o.face === "C18");
      r.restore();
    }
    expect(r.due - r.now).toBe(5000);
    r.timeout();
    expect(r.window.stage).toBe("respond");
    expect(r.due - r.now).toBe(10000);
    r.timeout();
    expect(r.window.stage).toBe("play");
    expect(r.due - r.now).toBe(12000);
    expect(r.b.discard).toHaveLength(3);
    checkCards(r.b);
  });
  it("杀反先按行动席开始求桃，未到终局且来源存活时才摸三", () => {
    const { m, b } = prepare(seats);
    b.turn = seats - 1;
    const killer = m.turn;
    const victim = need(m.players.find((q) => q.role === "R03" && q !== killer));
    victim.hp = 1;
    const expectedOrder = [seats - 1, ...Array.from({ length: seats - 1 }, (_, i) => i)];
    const reward = b.pile.slice(0, 3);
    const flow = m.damage(killer, victim, 1);
    const prompts = resolve(flow, flow.next(), Array(seats).fill("timeout"));
    expect(prompts.map((r) => r.actor)).toEqual(expectedOrder);
    expect(prompts.every((w) => w.stage === "rescue" && w.ms === 10000)).toBe(true);
    expect(victim.dead).toBe(true);
    expect(killer.hand).toEqual(reward);
    expect(b.result).toBeNull();
    checkCards(b);
  });
  it("击杀已进入终局则不摸奖牌，已死亡来源也不摸", () => {
    const { m, b } = prepare(seats);
    const victim = m.at(2);
    for (const q of m.players) if (q !== m.lord && q !== victim) q.dead = true;
    victim.hp = 1;
    const flow = m.damage(m.lord, victim, 1);
    expect(() => resolve(flow, flow.next(), ["timeout", "timeout"])).toThrow(EndOfGame);
    expect(b.result?.winner).toBe("lord");
    expect(m.lord.hand).toHaveLength(0);
    expect(b.pile).toHaveLength(160);
    checkCards(b);
    const other = prepare(seats);
    const source = other.m.at(1);
    source.dead = true;
    const q = other.m.at(2);
    q.hp = 1;
    const afterDeath = other.m.damage(source, q, 1);
    resolve(afterDeath, afterDeath.next(), Array(seats - 1).fill("timeout"));
    expect(other.b.result).toBeNull();
    expect(source.hand).toHaveLength(0);
    expect(other.b.pile).toHaveLength(160);
    checkCards(other.b);
  });
  it("主公误杀忠臣弃净手牌与四个装备位，保留判定牌，失去白银狮子照常回血", () => {
    const { m, b, extract } = prepare(seats);
    const p = m.lord;
    p.hp--;
    p.equipment.push(...["C22", "C36", "C37", "C40"].map(extract));
    p.hand.push(extract("C03"), extract("C04"));
    const delay = extract("C19");
    p.judgments.push(delay);
    const q = m.at(1);
    q.hp = 1;
    const flow = m.damage(p, q, 1);
    resolve(flow, flow.next(), Array(seats).fill("timeout"));
    expect(p.hp).toBe(p.maxHp);
    expect([p.hand, p.equipment, p.judgments]).toEqual([[], [], [delay]]);
    expect(b.discard).toHaveLength(6);
    expect(b.result).toBeNull();
    checkCards(b);
  });
  it("堆空只重洗弃牌，不抽处理中牌，不够第二张时中止且无阵营胜负", () => {
    const { m, b, extract } = prepare(seats);
    const card = extract("C05");
    const pending = extract("C10");
    b.processing.push(pending);
    b.discard.push(card);
    m.at(1).hand.push(...b.pile.splice(0));
    checkCards(b);
    expect(() => m.draw(m.turn, 2)).toThrow(EndOfGame);
    expect(b.result?.winner).toBeNull();
    expect(b.result?.players.every((p) => p.won === null)).toBe(true);
    expect(m.turn.hand).toEqual([]);
    expect(b.discard).toEqual([pending, card]);
    expect(b.processing).toEqual([]);
    checkCards(b);
  });
  it("摸到最后一张后仍能洗弃牌补齐，只发一次且保持原有手牌与装备", () => {
    const { m, b, extract } = prepare(seats);
    const first = extract("C01"),
      second = extract("C02"),
      horse = extract("C37");
    m.turn.equipment.push(horse);
    m.at(1).hand.push(...b.pile.splice(0));
    b.pile.push(first);
    b.discard.push(second);
    m.draw(m.turn, 2);
    expect(m.turn.hand).toEqual([first, second]);
    expect(m.turn.equipment).toEqual([horse]);
    expect(b.result).toBeNull();
    checkCards(b);
  });
});

import { describe, expect, it } from "vitest";
import { checkCards, createBoard, heroOf, need } from "../src/board.js";
import type { Card } from "../src/deck.js";
import { Match } from "../src/match.js";
import { fenghuoVersion } from "../src/protocol.js";
import type { Answer } from "../src/skill-api.js";
import { EndOfGame } from "../src/table.js";
import { trial } from "../src/trial.js";
import { expire, legal } from "../src/window.js";
import { pick, resolve } from "./skill-table.js";

// 从真实开局堆中指定判例局面，主角固定坐在末席。所有手牌、装备均从原牌堆移动。
function setup(hero: string, seats: 5 | 8) {
  const b = createBoard(
    { seats, gameId: "skill-match", ruleVersion: fenghuoVersion },
    (n) => n - 1,
  );
  const m = new Match(b, (n) => n - 1);
  b.turn = seats - 1;
  b.round = 2;
  b.phase = "prepare";
  for (const q of m.players) {
    q.hero = q === m.turn ? hero : need(["H14", "H15", "H17", "H20", "H21", "H26", "H12"][q.seat]);
    q.hp = q.maxHp = heroOf(q).baseHp + Number(q === m.lord);
    q.candidates = [];
  }
  const extract = (test: (c: Card) => boolean) => {
    const i = b.pile.findIndex(test);
    if (i === -1) throw new Error("缺少判例牌");
    return need(b.pile.splice(i, 1)[0]);
  };
  const face = (artId: string) => extract((c) => c.artId === artId);
  const run = (...answers: Parameters<typeof resolve>[2]) => {
    const flow = m.unit();
    const requests = resolve(flow, flow.next(), answers);
    checkCards(b);
    expect(b.processing).toEqual([]);
    return requests;
  };
  return { m, b, p: m.turn, face, extract, run };
}

describe.each([5, 8] as const)("%i 席·阶段技能通过实际回合入口执行", (seats) => {
  it("神速连续三项可分别插入响应，保留被跳过的判定牌，翻面只跳一次", () => {
    const { m, b, p, face, run } = setup("H09", seats);
    const delay = face("C19"),
      horse = face("C37");
    p.judgments.push(delay);
    p.hand.push(horse);
    const remaining = b.pile.length;
    expect(run(pick([1]), "timeout").map((r) => r.actor)).toEqual([p.seat, 1]);
    expect(b.phase).toBe("judge");
    run();
    run();
    expect(p.judgments).toEqual([delay]);
    expect(b.pile).toHaveLength(remaining);
    expect(b.phase).toBe("play");
    run(pick([2], [horse.id]), "timeout");
    expect(b.phase).toBe("discard");
    expect(b.discard).toEqual([horse]);
    run(pick([0]), "timeout");
    expect(p.flipped).toBe(true);
    expect(b.phase).toBe("finish");
    run();
    expect(m.turn).toBe(m.lord);
    b.turn = p.seat;
    run();
    expect(p.flipped).toBe(false);
    expect(m.turn).toBe(m.lord);
    expect(m.at(1).hp).toBe(m.at(1).maxHp - 1);
  });
  it("天义胜后可跨距离双目标及二杀，下一回合清除，平点按未胜处理", () => {
    for (const win of [false, true]) {
      const { m, b, p, face, extract, run } = setup("H35", seats);
      const high = extract((c) => c.rank === (win ? 13 : 1));
      const low = extract((c) => c.rank === 1);
      p.hand.push(high, face("C01"), face("C01"), face("C01"));
      m.at(1).hand.push(low);
      run();
      run();
      run();
      const before = b.playMs;
      const requests = run(pick([1], [], "hero:tianyi"), pick([], [high.id]), pick([], [low.id]));
      expect(requests.map((r) => r.actor)).toEqual([p.seat, p.seat, 1]);
      expect(b.playMs).toBe(before - 1);
      expect(p.flags.天义).toBe(win ? 1 : -1);
      const available = () => m.options().filter((o) => o.face === "C01");
      expect(m.options().some((o) => o.skill === "天义")).toBe(false);
      if (win) {
        const a = need(available()[0]);
        expect(a.targets.length).toBe(seats - 1);
        expect(a.maxTargets).toBe(2);
        run(pick([1, 2], a.ids, a.key), "timeout", "timeout");
        const second = need(available()[0]);
        run(pick([1], second.ids, second.key), "timeout");
        expect(m.at(1).hp).toBe(m.at(1).maxHp - 2);
        expect(m.at(2).hp).toBe(m.at(2).maxHp - 1);
      }
      expect(available()).toHaveLength(0);
      run(pick([], [], "end"));
      if (p.hand.length > p.hp) run("timeout");
      else run();
      run();
      run();
      expect(p.flags.天义).toBeUndefined();
    }
  });
  it("双雄判定牌归手，仅相反颜色的手牌可转决斗，经无懈窗回到原出牌时间", () => {
    const { m, b, p, face, extract, run } = setup("H44", seats);
    const judge = extract((c) => c.suit === "heart");
    const convert = extract((c) => c.suit === "spade");
    p.hand.push(convert);
    p.equipment.push(face("C22"));
    b.pile.unshift(judge);
    run();
    run();
    run(pick());
    expect(p.hand).toEqual([convert, judge]);
    const options = m.options().filter((o) => o.skill === "双雄");
    expect(options).toHaveLength(1);
    const option = need(options[0]);
    expect(option.ids).toEqual([convert.id]);
    const sequence = run(pick([1], [convert.id], option.key), "timeout", "timeout");
    expect(sequence.map((w) => w.stage)).toEqual(["play", "counter", "respond"]);
    expect(b.playMs).toBe(trial.ms.play - 1);
    expect(b.phase).toBe("play");
    expect(b.discard).toEqual([convert]);
    expect(m.at(1).hp).toBe(m.at(1).maxHp - 1);
  });
  it("乱武经完杀、濒死、多人连续阵亡到唯一终局，跳过已阵亡者", () => {
    const { m, b, p } = setup("H46", seats);
    b.phase = "play";
    b.playMs = trial.ms.play;
    for (const q of m.players) if (q !== p) q.hp = 1;
    // 仅将末席和主公的身份互换，让所有敌对身份按顺序进入濒死。
    m.lord.role = p.role;
    p.role = "R01";
    b.lord = p.seat;
    const flow = m.unit();
    let step = flow.next();
    const died: number[] = [];
    const order: number[] = [];
    try {
      while (!step.done) {
        const w = { ...step.value, opened: 0, answers: [] as Answer[] };
        if (w.stage === "play") {
          const input = { type: "skill" as const, key: "hero:luanwu", cards: [], targets: [] };
          expect(legal(w, p.seat, input)).toBe(true);
          w.answers.push({ seat: p.seat, action: input, timedOut: false, elapsed: 1 });
        } else {
          if (w.stage === "rescue") order.push(need(w.actor));
          expire(w);
        }
        checkCards(b);
        step = flow.next(w.answers);
        for (const q of m.players) if (q.dead && !died.includes(q.seat)) died.push(q.seat);
      }
    } catch (e) {
      if (!(e instanceof EndOfGame)) throw e;
    }
    checkCards(b);
    expect(b.result?.winner).toBe("lord");
    expect(b.result?.players).toHaveLength(seats);
    expect(b.result?.players.filter((q) => q.dead)).toHaveLength(seats - 1);
    expect(p.spent).toEqual(["乱武"]);
    expect(order).toEqual(Array.from({ length: seats - 1 }, (_, i) => [p.seat, i]).flat());
    expect(died).toEqual(Array.from({ length: seats - 2 }, (_, i) => i));
  });
});

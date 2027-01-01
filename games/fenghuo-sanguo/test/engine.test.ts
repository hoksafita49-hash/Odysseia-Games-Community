import { describe, expect, it } from "vitest";
import { checkCards, need } from "../src/board.js";
import { fenghuoEngine as engine } from "../src/engine.js";
import { fenghuoVersion } from "../src/protocol.js";
import { eight, plain, Round } from "./round-fixture.js";

describe.each([plain, eight].map((heroes) => ({ heroes, n: heroes.length })))(
  "$n 人同一引擎",
  ({ heroes, n }) => {
    it("主公候选与其余席分批锁定，同窗命令不互相失效，快照重启不重发身份", () => {
      const r = new Round(heroes, [], [], true);
      const first = r.view(0);
      expect(first.scene).toBe("S05");
      expect(first.self?.candidates).toHaveLength(8);
      expect(first.self?.candidates.slice(0, 5)).toEqual(["H01", "H13", "H25", "H40", "H48"]);
      expect(r.view().players.filter((p) => p.role)).toHaveLength(1);
      expect(r.view(1).self?.candidates).toEqual([]);
      const lord = r.choose(0);
      expect(engine.reduce(r.state, lord, r.ctx())).toBeNull();
      const hidden = r.view(),
        pending = r.view(2);
      const choices = heroes.slice(1).flatMap((_, i) => need(r.view(i + 1).self).candidates);
      expect(new Set(choices).size).toBe((n - 1) * 5);
      expect(choices).not.toContain(heroes[0]);
      expect(r.view(1).self?.selected).toBeNull();
      const cmd = r.choose(1);
      expect(engine.reduce(r.state, cmd, r.ctx())).toBeNull();
      expect(r.view(1).self?.actions).toEqual([]);
      expect(r.view(1).self?.selected).toBe(heroes[1]);
      expect(r.view()).toEqual(hidden);
      expect(r.view(2)).toEqual(pending);
      const before = structuredClone(r.state);
      r.restore();
      expect(r.state).toEqual(before);
      for (let s = n - 1; s >= 2; s--) r.choose(s);
      expect(r.view().players.map((p) => p.hero)).toEqual(heroes);
      expect(r.view().players.map((p) => p.count)).toEqual([6, ...Array(n - 1).fill(4)]);
      expect(r.view().players[0]).toMatchObject({ hp: 5, maxHp: 5 });
      expect(r.view().remaining).toBe(160 - 4 * n - 2);
      expect(r.view().players.filter((p) => p.role)).toHaveLength(1);
      expect(r.view(1).players.filter((p) => p.role)).toHaveLength(2);
      const publicCopy = r.view(1);
      need(publicCopy.self).hand.length = 0;
      expect(r.view(1).self?.hand).toHaveLength(4);
      const opponent = engine.project(r.state, 2);
      const alternate = structuredClone(r.state);
      const a = need(alternate.board.players[1]),
        b = need(alternate.board.players[3]);
      [a.hand, b.hand] = [b.hand, a.hand];
      [a.role, b.role] = [b.role, a.role];
      expect(engine.project(alternate, 2)).toEqual(opponent);
      expect(engine.project(alternate, null)).toEqual(r.view());
      checkCards(r.b);
    });
    it("选将超时按原序，迟到动作、旧时钟及重放动作均不触发额外抽值", () => {
      const r = new Round(heroes, [], [], true);
      const c = r.command(0, r.action(need(r.menu(0)[0])));
      const due = need(engine.timer(r.state));
      const initial = structuredClone(r.state);
      const calls = r.randomCalls;
      for (const f of [
        { ...c, gameId: "else" },
        { ...c, seat: n },
        { ...c, seat: -1 },
        { ...c, seat: 1 },
        { ...c, expectedVersion: 2 },
        { ...c, actionId: " " },
        { ...c, action: { ...c.action, who: 0 } },
        { ...c, action: { ...c.action, targets: [0] } },
        { ...c, action: { ...c.action, cards: ["F001"] } },
      ])
        expect(engine.reduce(r.state, f, r.ctx())).toBeNull();
      expect(engine.timeout(r.state, due, r.ctx())).toBeNull();
      r.now = due.deadline;
      expect(engine.reduce(r.state, c, r.ctx())).toBeNull();
      expect(r.randomCalls).toBe(calls);
      expect(r.state).toEqual(initial);
      const old = r.timeout();
      expect(r.b.players[0]?.hero).toBe("H01");
      expect(engine.timeout(r.state, old, r.ctx())).toBeNull();
      const selected = r.b.players.slice(1).map((p) => p.candidates[0]);
      r.timeout();
      expect(r.b.players.slice(1).map((p) => p.hero)).toEqual(selected);
      const snapshot = engine.snapshot(r.state);
      expect(() => engine.restore({ ...snapshot, eventSeq: 1 })).toThrow();
      need(need(snapshot.data[0]).rolls[0]).value = 900;
      expect(() => engine.restore(snapshot)).toThrow();
      r.restore();
      expect(r.view().stage).toBe("play");
    });
    it("断线仍走原时限，接回不刷新，明确退出与阵亡不同，全退没有赢家", () => {
      const r = new Round(heroes);
      const due = r.due;
      const first = r.command(0, r.action(need(r.menu(0).find((o) => o.type === "end"))));
      r.state = need(engine.presence(r.state, 0, "offline", r.ctx())).state;
      expect(engine.reduce(r.state, first, r.ctx())).toBeNull();
      r.restore();
      expect(r.due).toBe(due);
      r.now = due - 1;
      r.state = need(engine.presence(r.state, 0, "online", r.ctx())).state;
      expect(r.due).toBe(due);
      r.leave(0);
      expect(r.view(0).self).toBeNull();
      expect(r.view().players[0]).toMatchObject({ left: true, dead: false, role: "R01" });
      expect(engine.presence(r.state, 0, "online", r.ctx())).toBeNull();
      expect(engine.reduce(r.state, first, r.ctx())).toBeNull();
      r.timeout();
      expect(r.view().stage).toBe("discard");
      r.leave(...Array.from({ length: n - 1 }, (_, i) => i + 1));
      r.restore();
      expect(engine.finish(r.state)).toMatchObject({ winner: null });
      expect(r.view().result?.players.every((p) => p.won === null)).toBe(true);
      expect(engine.timer(r.state)).toBeNull();
    });
    it.each([
      ["lord", 0],
      ["rebel", 2],
      ["spy", 4],
    ] as const)("真实出牌、逐目标响应及多席救援，下桌保留 %s 阵营结果", (winner, seat) => {
      const names = ["H19", "H37", "H39", "H06", "H32", "H33", "H02", "H16"].slice(0, n);
      names[seat] = "H15";
      const hands = names.map((_, i) => (i === seat ? ["C14", "C14", "C15", "C01"] : []));
      const r = new Round(names, hands);
      let steps = 0;
      let left: number | null = null;
      const untilPlay = () => {
        while (!r.b.result && !(r.view().stage === "play" && r.view().actor === seat)) {
          if (++steps > 210) throw new Error("整局流程未收束");
          const fallen = r.b.players.find((p) => p.dead && !p.left);
          if (fallen && left === null) {
            left = fallen.seat;
            expect(r.view(left).self).toBeNull();
            expect(r.view().players[left]?.role).toBe(fallen.role);
            r.leave(left);
          }
          r.timeout();
        }
      };
      untilPlay();
      for (const face of ["C14", "C14", "C15"]) {
        r.play(seat, face);
        expect(r.window.stage).toBe("counter");
        untilPlay();
      }
      if (!r.b.result) {
        expect(r.b.players[0]?.hp).toBe(1);
        r.play(seat, "C01", [0]);
        untilPlay();
      }
      expect(left).not.toBeNull();
      const result = need(engine.finish(r.state));
      expect(result.winner).toBe(winner);
      expect(result.players).toHaveLength(n);
      expect(result.players.filter((p) => p.won)).toHaveLength(
        winner === "spy" ? 1 : winner === "lord" ? (n === 5 ? 2 : 3) : n === 5 ? 2 : 4,
      );
      expect(result.players[need<number>(left)]).toMatchObject({ left: true, dead: true });
      expect(r.view().players.every((p) => p.role)).toBe(true);
      expect(r.view(seat).self).toBeNull();
      expect(engine.timer(r.state)).toBeNull();
      expect(engine.leave(r.state, [seat], r.ctx())).toBeNull();
      checkCards(r.b);
      r.restore();
      expect(engine.finish(r.state)).toEqual(result);
    });
  },
);

it("人数、版本及房主自带配置在抽值前拒绝", () => {
  const input = { ruleVersion: fenghuoVersion, seats: 5, gameId: "x" } as const;
  let rolls = 0;
  for (const i of [
    { ...input, seats: 4 },
    { ...input, seats: 6 },
    { ...input, seats: 7 },
    { ...input, seats: 9 },
    { ...input, ruleVersion: "legacy" },
    { ...input, lord: 1 },
    { ...input, gameId: "" },
  ]) {
    expect(() => engine.init(i as typeof input, { now: 0, random: () => rolls++ })).toThrow();
  }
  expect(rolls).toBe(0);
});

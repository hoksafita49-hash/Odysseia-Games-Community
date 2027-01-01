import { describe, expect, it } from "vitest";
import { checkCards, need } from "../src/board.js";
import { eight, plain, Round } from "./round-fixture.js";

describe.each([5, 8])("%i 席酒与铁索连环", (seats) => {
  it.each([
    ["C01", "普通", false],
    ["C02", "火焰", true],
    ["C03", "雷电", true],
  ] as const)("%s 只按实际属性传导，酒不二次增伤，恢复后不重扣体力", (face, kind, spread) => {
    const r = new Round(seats === 5 ? plain : eight, [["C13", "C06", face, "C01"]]);
    r.play(0, "C13", [1, 2]);
    r.timeout();
    r.timeout();
    r.play(0, "C06");
    r.play(0, face, [1]);
    const due = r.due;
    r.restore();
    expect(r.due).toBe(due);
    expect(r.view().face).toBe(face);
    r.pass(1);
    const settled = r.view();
    r.restore();
    expect(r.view()).toEqual(settled);
    const victims = settled.players.slice(1, 3);
    expect(victims.map((p) => p.maxHp - p.hp)).toEqual([2, spread ? 2 : 0]);
    expect(victims.map((p) => p.chained)).toEqual([!spread, !spread]);
    expect(settled.logs.filter((s) => s.includes(`2 点${kind}伤害`))).toHaveLength(spread ? 2 : 1);
    expect(settled.players.slice(3).every((p) => p.hp === p.maxHp)).toBe(true);
    expect(need(settled.players[0]).marks).not.toContain("酒");
    r.play(0, "C01", [1]);
    r.pass(1);
    const first = need(r.view().players[1]);
    expect(first.maxHp - first.hp).toBe(3);
    expect(need(r.view().players[2]).hp).toBe(victims[1]?.hp);
    expect(r.b.processing).toEqual([]);
    checkCards(r.b);
  });
});

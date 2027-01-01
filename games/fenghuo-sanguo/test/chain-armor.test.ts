import { describe, expect, it } from "vitest";
import { checkCards, need } from "../src/board.js";
import { Round } from "./round-fixture.js";

describe.each([5, 8])("%i 席青釭剑与连环传导", (seats) => {
  it.each([
    ["C35", 1, 2],
    ["C36", 2, 1],
  ] as const)("只无视杀的直接目标的防具，另一名角色的 %s 仍生效", (armor, direct, indirect) => {
    // 直接目标穿藤甲。另一人穿第二件藤甲，或全副唯一的白银狮子。
    const r = new Round(["H14", "H15", "H17", "H12", "H19", "H26", "H28", "H32"].slice(0, seats), [
      [armor],
      ["C35"],
      ["C23", "C13", "C02", "C06"],
    ]);
    for (const seat of [0, 1]) {
      r.play(seat, seat === 0 ? armor : "C35");
      r.act(seat, (o) => o.type === "end");
      if (r.window.stage === "discard") r.timeout();
    }
    r.play(2, "C23");
    r.play(2, "C13", [1, 0]);
    r.timeout();
    r.timeout();
    expect(
      r
        .view()
        .players.slice(0, 2)
        .every((p) => p.chained),
    ).toBe(true);
    if (armor === "C36") r.play(2, "C06");
    r.play(2, "C02", [1]);
    const due = r.due;
    r.restore();
    expect(r.due).toBe(due);
    r.pass(1);
    r.restore();
    const first = need(r.view().players[1]),
      second = need(r.view().players[0]);
    expect(first.maxHp - first.hp).toBe(direct);
    expect(second.maxHp - second.hp).toBe(indirect);
    expect([first.chained, second.chained]).toEqual([false, false]);
    expect(r.window.stage).toBe("play");
    checkCards(r.b);
  });
});

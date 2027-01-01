import { describe, expect, it } from "vitest";
import { checkCards, need } from "../src/board.js";
import { fenghuoEngine as engine } from "../src/index.js";
import { eight, plain, Round } from "./round-fixture.js";

describe.each([5, 8])("%i 席无中生有的无懈奇偶结算", (seats) => {
  it.each([0, 1, 2, 3])("%i 次无懈，只在偶数次时摸两张，嵌套恢复不重复扣牌", (count) => {
    const r = new Round(seats === 5 ? plain : eight, [["C07", "C18"], ["C18"], ["C18"]]);
    const hand = (seat: number) => need(r.view(seat).self).hand;
    const top = r.b.pile.slice(0, 2);
    const initial = hand(0).length;
    const used = [need(hand(0).find((c) => c.artId === "C07"))];
    r.play(0, "C07");
    for (let seat = 0; seat < count; seat++) {
      const card = need(hand(seat).find((c) => c.artId === "C18"));
      const before = r.view();
      const cmd = r.act(seat, (o) => o.key === `counter:${card.id}`);
      r.restore();
      expect(engine.reduce(r.state, cmd, r.ctx())).toBeNull();
      if (seat > 0) expect(r.view()).toEqual(before);
      for (let earlier = 0; earlier < seat; earlier++) r.pass(earlier);
      used.push(card);
      expect(r.view().table).toEqual([card]);
      expect(r.view().source).toBe(seat);
      expect(r.view().target).toBe(0);
      expect(r.due - r.now).toBe(5000);
    }
    const due = r.due;
    r.restore();
    expect(r.due).toBe(due);
    const expired = r.timeout();
    r.restore();
    expect(engine.timeout(r.state, expired, r.ctx())).toBeNull();
    const drawn = count % 2 === 0 ? 2 : 0;
    expect(r.window.stage).toBe("play");
    expect(hand(0)).toHaveLength(initial - 1 - Number(count > 0) + drawn);
    if (drawn) expect(hand(0).slice(-2)).toEqual(top);
    else expect(r.b.pile.slice(0, 2)).toEqual(top);
    expect(r.b.processing).toEqual([]);
    expect(r.b.discard).toHaveLength(used.length);
    expect(r.b.discard).toEqual(expect.arrayContaining(used));
    checkCards(r.b);
  });
});

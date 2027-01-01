import { describe, expect, it } from "vitest";
import { checkCards, need } from "../src/board.js";
import { fenghuoEngine as game } from "../src/index.js";
import { Round } from "./round-fixture.js";

describe.each([5, 8])("%i 席五谷丰登的明牌池", (seats) => {
  const lineup = ["H15", "H14", "H17", "H12", "H26", "H28", "H32", "H22"].slice(0, seats);

  it("首轮无懈及反制公开剩余牌，未裁决应答保密，已选实体不再出现", () => {
    const r = new Round(lineup, [["C17", "C18", "C18"], ["C18"]]);
    const pool = r.b.pile.slice(0, seats);
    const hidden = need(r.b.pile[seats]);
    const card = need(r.view(0).self?.hand.find((c) => c.artId === "C17"));
    const answer = need(r.view(1).self?.hand.find((c) => c.artId === "C18"));
    const viewers = [null, ...r.b.players.map((p) => p.seat)];
    function counter(active: typeof card, target: number) {
      expect(r.window.stage).toBe("counter");
      const due = r.due;
      r.restore();
      expect(r.due).toBe(due);
      for (const seat of viewers) {
        const v = r.view(seat);
        expect(v.target).toBe(target);
        expect(v.face).toBe(active.artId);
        expect(v.table).toEqual([...pool, active]);
        expect(JSON.stringify(v)).not.toContain(hidden.id);
      }
      checkCards(r.b);
    }

    r.play(0, "C17");
    counter(card, 0);
    const before = r.view();
    r.act(1, (o) => o.face === "C18");
    r.restore();
    expect(r.view()).toEqual(before);
    expect(r.menu(1)).toEqual([]);
    expect(JSON.stringify(r.view())).not.toContain(answer.id);
    r.pass(0);
    counter(answer, 0);
    const first = need(r.view(0).self?.hand.find((c) => c.artId === "C18"));
    r.act(0, (o) => o.key === `counter:${first.id}`);
    counter(first, 0);
    r.timeout();
    const taken = need(pool[1]);
    expect(r.view().table).toEqual(pool);
    r.act(0, (o) => o.key === taken.id);
    pool.splice(1, 1);
    expect(r.view(0).self?.hand).toContainEqual(taken);
    counter(card, 1);

    const second = need(r.view(0).self?.hand.find((c) => c.artId === "C18"));
    r.act(0, (o) => o.key === `counter:${second.id}`);
    counter(second, 1);
    r.timeout();
    counter(card, 2);
    for (let seat = 2; seat < seats; seat++) {
      r.timeout();
      const current = need(pool.shift());
      expect(r.window.actor).toBe(seat);
      expect(r.menu(seat).map((o) => o.key)).toEqual([current.id, ...pool.map((c) => c.id)]);
      r.act(seat, (o) => o.key === current.id);
      if (seat + 1 < seats) counter(card, seat + 1);
    }
    r.restore();
    expect(r.window.stage).toBe("play");
    expect(r.view().table).toEqual([]);
    expect(pool).toHaveLength(1);
    expect(r.b.discard).toContainEqual(pool[0]);
    expect(r.b.processing).toEqual([]);
    expect(r.b.pile[0]).toEqual(hidden);
    checkCards(r.b);
  });

  it("普通锦囊反制不公开牌堆或其他处理区实体", () => {
    const r = new Round(lineup, [["C10", "C18"]]);
    const duel = need(r.view(0).self?.hand.find((c) => c.artId === "C10"));
    const negate = need(r.view(0).self?.hand.find((c) => c.artId === "C18"));
    r.play(0, "C10", [1]);
    expect(r.view().table).toEqual([duel]);
    r.act(0, (o) => o.face === "C18");
    expect(r.view().table).toEqual([negate]);
    const before = game.snapshot(r.state);
    r.restore();
    expect(game.snapshot(r.state)).toEqual(before);
  });
});

import { describe, expect, it } from "vitest";
import { checkCards, need } from "../src/board.js";
import { fenghuoEngine as game } from "../src/index.js";
import { Round } from "./round-fixture.js";

describe.each([5, 8])("%i 席青龙偃月刀的追击目标", (seats) => {
  const lineup = (lord: string, next: string) =>
    [lord, next, "H12", "H17", "H19", "H26", "H28", "H32"].slice(0, seats);

  it("诸葛亮打出最后一张闪后已空城，不再开追击窗或消耗下一张杀", () => {
    const r = new Round(
      lineup("H15", "H16"),
      [
        ["C28", "C01", "C01", "C01"],
        ["C04", "C04", "C04", "C04"],
      ],
      ["C01", "C01"],
    );
    r.play(0, "C28");
    r.play(0, "C01", [1]);
    for (let n = 4; n > 0; n--) {
      expect(r.window.actor).toBe(1);
      r.act(1, (o) => o.type === "respond" && o.face === "C04");
      if (n > 1) r.act(0, (o) => o.type === "respond" && o.face === "C01");
    }
    r.restore();
    expect(r.view().players[1]?.count).toBe(0);
    expect(r.window.stage).toBe("play");
    expect(r.menu(0).some((o) => o.face === "C01" && o.targets.includes(1))).toBe(false);
    expect(r.view(0).self?.hand).toHaveLength(1);
    checkCards(r.b);
  });

  it("距离二的追击不能把刀本身武圣转杀，其他手牌可以正常追击", () => {
    const r = new Round(lineup("H14", "H15"), [["C28", "C01", "C01"], [], ["C04"]]);
    r.play(0, "C28");
    const weapon = need(r.view().players[0]?.equipment[0]);
    r.play(0, "C01", [2]);
    r.act(2, (o) => o.type === "respond" && o.face === "C04");
    r.restore();
    const before = game.snapshot(r.state);
    const key = `武圣:C01:${weapon.id}`;
    const forged = r.command(0, { type: "skill", key, cards: [weapon.id], targets: [] });
    expect(game.reduce(r.state, forged, r.ctx()) === null).toBe(true);
    expect(game.snapshot(r.state)).toEqual(before);
    expect(r.menu(0).some((o) => o.key === key)).toBe(false);
    r.act(0, (o) => o.type === "respond" && o.face === "C01");
    r.pass(2);
    r.restore();
    expect(r.view().players[0]?.equipment).toEqual([weapon]);
    expect(r.b.players[2]?.hp).toBe(3);
    checkCards(r.b);
  });

  it("相邻目标仍允许武圣消耗刀追击，刀离场后不再继续", () => {
    const r = new Round(lineup("H14", "H15"), [
      ["C28", "C01"],
      ["C04", "C04"],
    ]);
    r.play(0, "C28");
    const weapon = need(r.view().players[0]?.equipment[0]);
    r.play(0, "C01", [1]);
    r.act(1, (o) => o.face === "C04");
    r.act(0, (o) => o.skill === "武圣" && o.ids.includes(weapon.id));
    r.restore();
    r.act(1, (o) => o.face === "C04");
    expect(r.window.stage).toBe("play");
    expect(r.b.discard).toContainEqual(weapon);
    expect(r.view().players[0]?.equipment).toEqual([]);
    checkCards(r.b);
  });
});

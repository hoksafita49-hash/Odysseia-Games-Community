import { expect, it } from "vitest";
import { checkCards, need } from "../src/board.js";
import { fenghuoEngine as game } from "../src/index.js";
import { eight, plain, Round } from "./round-fixture.js";

it.each([5, 8])("%i 席七种坐骑依次替换，骅骝阻挡相邻的杀，进攻马恢复射程", (seats) => {
  const defense = ["C40", "C41", "C42", "C43"];
  const offense = ["C37", "C38", "C39"];
  const r = new Round(seats === 5 ? plain : eight, [defense, [...offense, "C01"]]);
  const distance = (from: number, to: number) => need(r.view(from).players[to]).distance;
  function replace(seat: number, faces: string[], index: number) {
    const face = need(faces[index]);
    r.play(seat, face);
    r.restore();
    expect(need(r.view().players[seat]).equipment.map((card) => card.artId)).toEqual([face]);
    if (index > 0) expect(r.b.discard.at(-1)?.artId).toBe(faces[index - 1]);
    expect(distance(0, 1)).toBe(1);
    checkCards(r.b);
  }

  expect(distance(1, 0)).toBe(1);
  for (const i of defense.keys()) {
    replace(0, defense, i);
    expect(distance(1, 0)).toBe(2);
  }
  r.act(0, (o) => o.type === "end");
  const slash = () => need(r.menu(1).find((o) => o.type === "play" && o.face === "C01"));
  expect(slash().targets).not.toContain(0);
  const before = game.snapshot(r.state);
  expect(game.reduce(r.state, r.command(1, r.action(slash(), [0])), r.ctx())).toBeNull();
  expect(game.snapshot(r.state)).toEqual(before);
  for (const i of offense.keys()) {
    replace(1, offense, i);
    expect(distance(1, 0)).toBe(1);
    expect(slash().targets).toContain(0);
  }
  const hp = need(r.b.players[0]).hp;
  r.play(1, "C01", [0]);
  r.pass(0);
  r.restore();
  expect(need(r.b.players[0]).hp).toBe(hp - 1);
  checkCards(r.b);
});

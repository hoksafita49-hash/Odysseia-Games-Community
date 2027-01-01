import { expect, it } from "vitest";
import { need } from "../src/board.js";
import { Round } from "./round-fixture.js";

function lightning(r: Round) {
  r.act(1, (o) => o.type === "respond" && o.face === "C04");
  r.act(1, (o) => o.key === "lightning", [0]);
  if (r.window.actor === 1 && r.window.stage === "skill") r.pass(1);
}

it.each(["C27", "C28"])("雷击触发涅槃后，闪避结算不能再使用已弃置的 %s", (weapon) => {
  const r = new Round(
    ["H22", "H40", "H14", "H17", "H15"],
    [
      ["C15", weapon, "C01"],
      ["C04", "C04"],
    ],
    ["C02", "C02", ["C01", "spade"], ["C01", "spade"], "C01", "C05", "C01"],
  );
  r.play(0, weapon);
  r.play(0, "C15");
  r.timeout();
  lightning(r);
  expect(need(r.b.players[0]).hp).toBe(2);
  for (let i = 0; i < 10 && r.window.stage !== "play"; i++) r.timeout();
  r.play(0, "C01", [1]);
  lightning(r);
  expect(need(r.b.players[0]).hp).toBe(0);
  r.restore();
  r.act(0, (o) => o.skill === "涅槃");
  r.restore();
  expect(need(r.b.players[0]).equipment).toEqual([]);
  expect(r.b.discard.some((c) => c.artId === weapon)).toBe(true);
  expect(need(r.b.players[0]).hand).toHaveLength(3);
  expect(r.window.stage, r.window.prompt).toBe("play");
  expect(r.menu(0).some((o) => o.key === "axe" || o.type === "respond")).toBe(false);
});

it.each(["C26", "C32"])("八卦阵判定时用 %s 鬼道改判，命中时不可再加伤或弃马", (weapon) => {
  const r = new Round(
    ["H15", "H40", "H14", "H17", "H12"],
    [
      ["C33", "C37", "C01", "C01"],
      [weapon, "C01"],
    ],
    ["C01", "C01"],
  );
  r.play(0, "C33");
  r.play(0, "C37");
  for (const target of [4, 1, 4, 1]) {
    r.play(0, "C01", [target]);
    r.pass(target);
  }
  expect(need(r.b.players[0]).hand).toEqual([]);
  r.act(0, (o) => o.type === "end");
  r.play(1, weapon);
  const id = need(need(r.b.players[1]).equipment[0]).id;
  r.play(1, "C01", [0]);
  r.act(0, (o) => o.key === "bagua");
  r.restore();
  r.act(1, (o) => o.key === "replace", [], [id]);
  r.pass(0);
  r.restore();
  expect(need(r.b.players[1]).equipment).toEqual([]);
  expect(r.b.discard.some((c) => c.id === id)).toBe(true);
  expect(r.window.stage, r.window.prompt).toBe("play");
  const lord = need(r.b.players[0]);
  expect(lord.hp).toBe(lord.maxHp - 1);
  expect(lord.equipment.some((c) => c.artId === "C37")).toBe(true);
});

it("濒死者质疑真桃并在内层救援中阵亡，不能再次为其发动外层救援", () => {
  const r = new Round(["H15", "H28", "H45", "H17", "H12"], [[], [], ["C05"]]);
  r.act(0, (o) => o.type === "end");
  if (r.window.stage === "discard") r.timeout();
  const hp = need(r.b.players[1]).hp;
  for (let i = 0; i < hp; i++) r.act(1, (o) => o.skill === "苦肉");
  r.pass(1);
  const peach = need(need(r.b.players[2]).hand.find((c) => c.artId === "C05"));
  r.act(2, (o) => o.key === "bluff:C05", [], [peach.id]);
  for (const seat of [3, 4, 0]) r.pass(seat);
  r.act(1, (o) => o.key === "challenge");
  expect(need(r.b.players[1]).hp).toBe(-1);
  r.restore();
  for (const seat of [1, 2, 3, 4, 0]) r.pass(seat);
  r.restore();
  expect(need(r.b.players[1]).dead).toBe(true);
  expect(r.b.processing).toEqual([]);
  expect(r.window.stage, r.window.prompt).toBe("play");
  expect(r.b.turn).toBe(2);
  expect(r.b.logs.filter((s) => s.includes("黄盖 阵亡"))).toHaveLength(1);
});

it("质疑真桃的是另一人，质疑者阵亡不应打断原本对黄盖的救援", () => {
  const r = new Round(
    ["H15", "H28", "H45", "H17", "H12"],
    [["C26", "C01", "C01", "C01"], [], ["C05"]],
  );
  r.play(0, "C26");
  for (let i = 0; i < 3; i++) {
    r.play(0, "C01", [3]);
    r.pass(3);
  }
  expect(need(r.b.players[3]).hp).toBe(1);
  r.act(0, (o) => o.type === "end");
  const hp = need(r.b.players[1]).hp;
  for (let i = 0; i < hp; i++) r.act(1, (o) => o.skill === "苦肉");
  r.pass(1);
  const peach = need(need(r.b.players[2]).hand.find((c) => c.artId === "C05"));
  r.act(2, (o) => o.key === "bluff:C05", [], [peach.id]);
  r.act(3, (o) => o.key === "challenge");
  r.restore();
  for (const seat of [1, 2, 3, 4, 0]) r.pass(seat);
  r.restore();
  expect(need(r.b.players[3]).dead).toBe(true);
  expect(need(r.b.players[1])).toMatchObject({ dead: false, hp: 1 });
  expect(r.b.discard.filter((c) => c.id === peach.id)).toHaveLength(1);
  expect(r.window.stage).toBe("play");
  expect(r.b.turn).toBe(1);
});

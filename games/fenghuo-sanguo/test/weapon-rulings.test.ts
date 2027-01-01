import { expect, it } from "vitest";
import { checkCards, need } from "../src/board.js";
import { fenghuoEngine as engine } from "../src/engine.js";
import { Arena, play } from "./arena.js";
import { Round } from "./round-fixture.js";

it.each(["C38", "C39"])("五席断粮只扣除实际支付的进攻马 %s，保留其他牌的减距", (horse) => {
  const r = new Round(
    ["H12", "H15", "H14", "H21", "H17"],
    [[horse, horse === "C38" ? "C39" : "C38", "C20"]],
  );
  r.play(0, horse);
  r.restore();
  const equipped = need(r.view().players[0]?.equipment[0]);
  const held = need(r.view(0).self?.hand.find((c) => ["C38", "C39"].includes(c.artId)));
  const options = r.menu(0).filter((o) => o.skill === "断粮");
  const paid = need(options.find((o) => o.ids.includes(equipped.id)));
  const saved = need(options.find((o) => o.ids.includes(held.id)));
  expect(paid.targets).toEqual([1, 4]);
  expect(saved.targets).toEqual([1, 2, 3, 4]);
  expect(r.menu(0).find((o) => o.type === "play" && o.face === "C20")?.targets).toEqual(
    saved.targets,
  );
  const before = engine.snapshot(r.state);
  const due = r.due;
  for (const invalid of [r.action(paid, [2]), r.action(saved, [2], [equipped.id])]) {
    expect(engine.reduce(r.state, r.command(0, invalid), r.ctx())).toBeNull();
  }
  expect(engine.snapshot(r.state)).toEqual(before);
  expect(r.due).toBe(due);
  r.act(0, (o) => o.key === saved.key, [2]);
  r.restore();
  expect(r.view().players[0]?.equipment).toEqual([equipped]);
  expect(r.view().players[2]?.judgments).toEqual([{ ...held, artId: "C20" }]);
  checkCards(r.b);
});

function targetWithHorses() {
  const r = new Round(
    ["H33", "H14", "H15", "H26", "H32"],
    [["C37", "C40", ["C01", "spade"]], ["C39"], ["C32", "C01"]],
  );
  r.play(0, "C37");
  r.play(0, "C40");
  r.act(0, (o) => o.type === "end");
  r.play(1, "C39");
  r.act(1, (o) => o.type === "end");
  if (r.window.stage === "discard") r.timeout();
  r.play(2, "C32");
  r.play(2, "C01", [0]);
  r.pass(0);
  r.restore();
  expect(r.window.actor).toBe(0);
  expect(r.menu(0).some((o) => o.skill === "天香")).toBe(true);
  expect(r.menu(2)).toEqual([]);
  return r;
}

it("天香转移伤害不拆原目标的马，也不把替受者当成杀指定的目标", () => {
  const r = targetWithHorses();
  const before = r.view().players;
  r.act(0, (o) => o.key === "scent0", [1]);
  r.restore();
  const after = r.view().players;
  expect(after[0]?.hp).toBe(before[0]?.hp);
  expect(after[1]?.hp).toBe(need(before[1]).hp - 1);
  expect(after[1]?.count).toBe(need(before[1]).count + 1);
  expect(after.map((p) => p.equipment)).toEqual(before.map((p) => p.equipment));
  expect(r.window.stage).toBe("play");
  checkCards(r.b);
});

it.each([true, false])("天香放弃或到期后实际受伤，麒麟弓只拆一匹马，超时放弃 %s", (skip) => {
  const r = targetWithHorses();
  const hp = need(r.view().players[0]).hp;
  if (skip) r.timeout();
  else r.pass(0);
  const deadline = r.due;
  r.restore();
  expect(r.due).toBe(deadline);
  expect(r.window.actor).toBe(2);
  expect(r.window.target).toBe(0);
  expect(r.view().players[0]?.hp).toBe(hp - 1);
  expect(r.window.ms).toBe(10_000);
  expect(r.menu(0)).toEqual([]);
  const choices = r.menu(2).filter((o) => o.skill === "麒麟弓");
  expect(choices.map((o) => o.face)).toEqual(["C37", "C40"]);
  if (skip) r.timeout();
  else {
    const old = r.act(2, (o) => o.face === "C40");
    expect(engine.reduce(r.state, old, r.ctx())).toBeNull();
  }
  r.restore();
  expect(r.window.stage).toBe("play");
  expect(r.view().players[0]?.hp).toBe(hp - 1);
  expect(r.view().players[0]?.equipment.map((c) => c.artId)).toEqual(
    skip ? ["C37", "C40"] : ["C37"],
  );
  checkCards(r.b);
});

it("麒麟弓拆掉防御马不会让原本距离二的伤害补触发狂骨", () => {
  const m = new Arena("H21", "H15");
  m.arm(0, "C32");
  m.arm(1, "C40");
  m.hand(0, "C01");
  expect(m.distance(m.p, m.q)).toBe(2);
  m.use(play("C01", 1), "pass", { face: "C40" });
  expect(m.distance(m.p, m.q)).toBe(1);
  expect(m.q.hp).toBe(m.q.maxHp - 1);
  expect(m.requests.some((w) => w.prompt.includes("狂骨"))).toBe(false);
});

it("属性杀沿连环传播，麒麟弓不会向受传导者再发拆马窗口", () => {
  const m = new Arena("H15", "H17", "H14");
  m.arm(0, "C32");
  m.arm(1, "C40");
  m.arm(2, "C39");
  m.hand(0, "C02");
  m.q.chained = m.t.chained = true;
  m.use(play("C02", 1), "pass", { face: "C40" });
  expect(m.q.hp).toBe(m.q.maxHp - 1);
  expect(m.t.hp).toBe(m.t.maxHp - 1);
  expect(m.t.equipment.map((c) => c.artId)).toEqual(["C39"]);
  expect(m.requests.filter((w) => w.prompt.includes("麒麟弓"))).toHaveLength(1);
});

it("流离实际改换杀的目标，麒麟弓只对改后的目标生效", () => {
  const m = new Arena("H15", "H30", "H14");
  m.arm(0, "C32");
  const first = m.arm(1, "C40");
  const second = m.arm(2, "C38");
  m.hand(0, "C01");
  const cost = m.hand(1, "C04");
  m.use(play("C01", 1), { skill: "流离", targets: [2], cards: [cost.id] }, "pass", {
    face: "C38",
  });
  expect(m.q.hp).toBe(m.q.maxHp);
  expect(m.q.equipment).toEqual([first]);
  expect(m.t.hp).toBe(m.t.maxHp - 1);
  expect(m.t.equipment).toEqual([]);
  expect(m.b.discard).toContainEqual(second);
  expect(m.requests.at(-1)?.target).toBe(2);
});

it("原距离一的伤害仍逐点触发狂骨，酒杀只给一次麒麟弓选择", () => {
  const m = new Arena("H21", "H15");
  m.arm(0, "C32");
  m.arm(1, "C37");
  m.hand(0, "C06");
  m.hand(0, "C01");
  m.use(play("C06"));
  m.use(play("C01", 1), "pass", { face: "C37" }, { key: "draw" }, { key: "draw" });
  expect(m.q.hp).toBe(m.q.maxHp - 2);
  expect(m.p.hand).toHaveLength(2);
  expect(m.requests.filter((w) => w.prompt.includes("麒麟弓"))).toHaveLength(1);
});

it("濒死先求桃，救回后才给仍在场的目标一次麒麟弓选择", () => {
  const m = new Arena("H17", "H15");
  m.arm(0, "C32");
  m.arm(1, "C37");
  m.hand(0, "C01");
  m.hand(0, "C05");
  m.q.hp = 1;
  m.use(play("C01", 1), "pass", { face: "C05" }, { face: "C37" });
  expect(m.q.hp).toBe(1);
  expect(m.q.equipment).toEqual([]);
  expect(m.requests.at(-2)?.stage).toBe("rescue");
  expect(m.requests.at(-1)?.prompt).toContain("麒麟弓");
});

it("濒死未救回，坐骑随阵亡弃置，不再询问麒麟弓", () => {
  const m = new Arena("H17", "H15");
  m.arm(0, "C32");
  const horse = m.arm(1, "C37");
  m.hand(0, "C01");
  m.q.hp = 1;
  m.use(play("C01", 1), "pass", "pass", "pass", "pass", "pass", "pass");
  expect(m.q.dead).toBe(true);
  expect(m.b.discard).toContainEqual(horse);
  expect(m.requests.some((w) => w.prompt.includes("麒麟弓"))).toBe(false);
});

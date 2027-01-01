import { expect, it } from "vitest";
import { checkCards, distance, need } from "../src/board.js";
import { fenghuoEngine as engine } from "../src/engine.js";
import { identitySpeech } from "../src/speech.js";
import { Round } from "./round-fixture.js";

// 均从 SDK 发牌，按本人窗口交牌，经过 JSON 恢复，不直接改写状态。
function end(r: Round, seat: number) {
  r.act(seat, (o) => o.type === "end");
  if (r.window.stage === "discard") r.timeout();
}

it.each(["C38", "C39"])("八席断粮用已装备的黑色进攻马 %s 不得同时借这匹马减距", (horse) => {
  const r = new Round(["H12", "H15", "H14", "H21", "H17", "H26", "H28", "H32"], [[horse, "C20"]]);
  r.play(0, horse);
  r.restore();
  const from = need(r.b.players[0]),
    to = need(r.b.players[2]);
  const cost = need(from.equipment[0]);
  expect([from.hand.length, to.hand.length]).toEqual([5, 4]);
  expect([distance(r.b, from, to), distance(r.b, from, to, [cost.id])]).toEqual([1, 2]);
  const ordinary = need(r.menu(0).find((o) => o.type === "play" && o.face === "C20"));
  expect(ordinary.targets).toContain(2);
  const asSupply = need(r.menu(0).find((o) => o.skill === "断粮" && o.ids.includes(cost.id)));
  const command = r.command(0, r.action(asSupply, [2], [cost.id]));
  const before = engine.snapshot(r.state);
  expect(engine.reduce(r.state, command, r.ctx()) === null, "距离外不应受理").toBe(true);
  expect(engine.snapshot(r.state)).toEqual(before);
  expect(asSupply.targets).toEqual([1, 7]);
  r.act(0, (o) => o.key === asSupply.key, [7]);
  r.restore();
  expect(r.view().players[7]?.judgments).toEqual([{ ...cost, artId: "C20" }]);
  checkCards(r.b);
});

it("八席断粮支付进攻马，目标手牌数足够时仍可无视距离", () => {
  const r = new Round(["H12", "H15", "H14", "H21", "H17", "H26", "H28", "H32"], [["C38", "C23"]]);
  r.play(0, "C38");
  r.play(0, "C23");
  const cost = need(r.b.players[0]?.equipment.find((c) => c.artId === "C38"));
  r.act(0, (o) => o.skill === "断粮" && o.ids.includes(cost.id), [4]);
  r.restore();
  expect(r.view().players[4]?.judgments).toEqual([{ ...cost, artId: "C20" }]);
  checkCards(r.b);
});

function bow() {
  const r = new Round(
    ["H33", "H15", "H14", "H21", "H17", "H26", "H28", "H32"],
    [["C37"], ["C32", "C01"]],
    ["C01", ["C01", "spade"]],
  );
  r.play(0, "C37");
  end(r, 0);
  r.play(1, "C32");
  r.play(1, "C01", [0]);
  r.pass(0);
  r.restore();
  return r;
}

it("八席天香免伤改失去体力，整次杀没有造成伤害，麒麟弓不能拆马", () => {
  const r = bow();
  const heart = need(r.view(0).self?.hand.find((c) => c.suit === "spade"));
  // 同时覆盖误授后的实际后果。若先给拆马，按本人合法选项执行。
  const early = r.menu(1).find((o) => o.skill === "麒麟弓");
  if (early) r.act(1, (o) => o.key === early.key);
  r.act(0, (o) => o.key === "scent1", [7], [heart.id]);
  r.restore();
  expect(r.view().players[0]?.hp).toBe(4);
  expect(r.view().players[7]?.hp).toBe(2);
  expect(r.view(7).self?.hand).toContainEqual(heart);
  expect(r.view().players[0]?.equipment.map((c) => c.artId)).toEqual(["C37"]);
  expect(early).toBeUndefined();
  expect(r.window.stage).toBe("play");
  checkCards(r.b);
});

it("八席护驾按魏将逐一询问，无双两闪均可由末席倾国代打", () => {
  const r = new Round(
    ["H01", "H38", "H12", "H21", "H17", "H26", "H28", "H07"],
    [[], ["C01"], [], [], [], [], [], ["C03", ["C01", "spade"]]],
  );
  end(r, 0);
  r.play(1, "C01", [0]);
  for (let i = 0; i < 2; i++) {
    expect(r.window.actor).toBe(0);
    r.act(0, (o) => o.skill === "护驾");
    expect(r.window.actor).toBe(2);
    r.pass(2);
    r.restore();
    expect(r.window.actor).toBe(7);
    expect(r.window.ms).toBe(10000);
    expect(r.view().self).toBeNull();
    expect(r.menu(0)).toEqual([]);
    r.act(7, (o) => o.skill === "倾国");
  }
  expect(r.b.players[0]?.hp).toBe(5);
  expect(r.b.players[7]?.hand).toHaveLength(2);
  expect(r.window.stage).toBe("play");
  expect(r.b.turn).toBe(1);
});

it("八席激将，首名蜀将拒绝后末席龙胆代杀，只扣主公一次主动出杀", () => {
  const r = new Round(
    ["H13", "H15", "H12", "H25", "H27", "H26", "H28", "H17"],
    [[], [], [], [], [], [], [], ["C04"]],
  );
  r.act(0, (o) => o.skill === "激将", [1]);
  r.pass(1);
  r.restore();
  r.act(7, (o) => o.skill === "龙胆" && o.face === "C01");
  r.pass(1);
  expect(r.b.players[1]?.hp).toBe(3);
  expect(r.b.players[0]?.flags.attacks).toBe(1);
  expect(r.b.players[7]?.flags.attacks).toBeUndefined();
  expect(r.menu(0).some((o) => o.skill === "激将")).toBe(false);
});

it.each(["H28", "H14"])("八席孙权负一点体力，由末席 %s 出桃，按势力和本人分别计算", (helper) => {
  const r = new Round(
    ["H25", "H15", "H12", "H21", "H17", "H26", "H27", helper],
    [["C01", "C06"], ["C01", "C01", "C01", "C01"], [], [], [], [], [], ["C05"]],
    ["C01", "C01", "C06", "C01"],
  );
  end(r, 0);
  for (let i = 0; i < 5; i++) {
    if (i === 4) r.play(1, "C06");
    r.play(1, "C01", [0]);
    r.pass(0);
  }
  expect(r.b.players[0]?.hp).toBe(-1);
  for (let i = 1; i < 7; i++) {
    expect(r.window.stage).toBe("rescue");
    expect(r.window.actor).toBe(i);
    expect(identitySpeech(r.state, 7)).toBe(false);
    r.pass(i);
  }
  r.restore();
  r.act(7, (o) => o.face === "C05");
  if (helper === "H14") {
    expect(r.b.players[0]?.hp).toBe(0);
    r.pass(7);
    r.act(0, (o) => o.face === "C06");
  }
  expect(r.b.players[0]?.hp).toBe(1);
  expect(r.window.stage).toBe("play");
  expect(r.view().result).toBeNull();
  expect(identitySpeech(r.state, 7)).toBe(true);
  checkCards(r.b);
});

it("八席万箭逐目标开无懈，末席已答后恢复，反抵消只影响本目标", () => {
  const r = new Round(
    ["H15", "H14", "H12", "H21", "H17", "H26", "H28", "H32"],
    [["C15", "C18"], [], [], [], [], [], [], ["C18", "C18"]],
  );
  r.play(0, "C15");
  const start = r.due;
  r.act(7, (o) => o.face === "C18");
  r.restore();
  expect(r.due).toBe(start);
  expect(r.menu(7)).toEqual([]);
  r.timeout();
  expect(r.window.face).toBe("C18");
  expect(r.window.target).toBe(1);
  expect(r.due - r.now).toBe(5000);
  r.act(0, (o) => o.face === "C18");
  r.timeout();
  expect(r.window.stage).toBe("respond");
  r.pass(1);
  expect(r.b.players[1]?.hp).toBe(3);
  r.act(7, (o) => o.face === "C18");
  r.timeout();
  r.timeout();
  expect(r.window.target).toBe(3);
  expect(r.b.players[2]?.hp).toBe(4);
  expect(r.b.discard.filter((c) => c.artId === "C18")).toHaveLength(3);
  checkCards(r.b);
});

it("八席拼点获胜后可杀最远席，另一张杀不被误拒，恢复仍按本回合计", () => {
  const r = new Round(
    ["H35", "H15", "H14", "H21", "H17", "H26", "H28", "H32"],
    [["C32", "C01", "C01"], ["C03"]],
  );
  r.act(0, (o) => o.skill === "天义", [1]);
  r.act(0, (o) => o.key === "compare");
  r.restore();
  r.act(1, (o) => o.key === "compare");
  expect(r.view().players[0]?.marks).toContain("天义胜");
  expect(r.view(0).players[4]?.distance).toBe(4);
  r.play(0, "C01", [4, 5]);
  r.pass(4);
  r.pass(5);
  r.restore();
  r.play(0, "C01", [4]);
  r.pass(4);
  expect(r.b.players[4]?.hp).toBe(2);
  expect(r.b.players[5]?.hp).toBe(3);
  expect(r.menu(0).some((o) => o.face === "C01")).toBe(false);
});

it("八席反贼阵亡离座，主公后续苦肉阵亡，终局恢复仍将反贼全员列为胜方", () => {
  const r = new Round(
    ["H28", "H15", "H12", "H21", "H17", "H26", "H27", "H14"],
    [["C22", "C01", "C01", "C01"]],
    ["C01", "C01"],
  );
  r.play(0, "C22");
  for (let i = 0; i < 4; i++) {
    r.play(0, "C01", [7]);
    r.pass(7);
  }
  for (let seat = 0; seat < 8; seat++) r.pass(seat);
  expect(r.b.players[7]?.dead).toBe(true);
  r.leave(7);
  r.restore();
  for (let i = 0; i < 5; i++) r.act(0, (o) => o.skill === "苦肉");
  for (let seat = 0; seat < 7; seat++) r.pass(seat);
  const result = need(engine.finish(r.state));
  expect(result.winner).toBe("rebel");
  expect(result.players.filter((p) => p.won).map((p) => p.seat)).toEqual([2, 3, 6, 7]);
  expect(result.players[7]).toMatchObject({ dead: true, left: true, won: true });
  r.restore();
  expect(engine.finish(r.state)).toEqual(result);
  expect(engine.timer(r.state)).toBeNull();
  checkCards(r.b);
});

it("八席末席鬼才将雷击判定改为黑桃，小乔的红颜让该牌视为红桃", () => {
  const r = new Round(
    ["H15", "H40", "H14", "H21", "H17", "H26", "H33", "H02"],
    [["C01"], ["C04"], [], [], [], [], [], ["C03"]],
    ["C01", "C01", ["C01", "club"]],
  );
  r.play(0, "C01", [1]);
  r.act(1, (o) => o.face === "C04");
  r.act(1, (o) => o.key === "lightning", [6]);
  r.pass(1);
  r.restore();
  expect(r.window.actor).toBe(7);
  expect(r.window.table[0]?.suit).toBe("club");
  const card = need(r.view(7).self?.hand.find((c) => c.artId === "C03"));
  expect(card.suit).toBe("spade");
  r.act(7, (o) => o.key === "replace", [], [card.id]);
  r.restore();
  expect(r.view().players[6]?.hp).toBe(3);
  expect(r.view().logs.some((log) => log.includes("雷杀】红桃"))).toBe(true);
  expect(r.b.discard).toContainEqual(card);
  expect(r.window.stage).toBe("play");
  checkCards(r.b);
});

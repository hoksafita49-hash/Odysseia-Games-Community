import { expect, it } from "vitest";
import { checkCards, has, need } from "../src/board.js";
import { Arena, play, respond, skill } from "./arena.js";
import { Round } from "./round-fixture.js";

it("H23 祸首承担南蛮伤害来源，H24 巨象在整张结算后取得实体，二者免疫", () => {
  const m = new Arena("H15", "H23", "H24");
  const card = m.hand(0, "C14");
  m.use(play("C14"), "timeout", "pass", "timeout", "pass");
  expect(m.q.hp).toBe(m.q.maxHp);
  expect(m.t.hp).toBe(m.t.maxHp);
  expect(m.t.hand).toEqual([card]);
  expect(m.requests.filter((w) => w.stage === "respond").map((w) => w.target)).toEqual([3, 4]);
  expect(m.b.logs.filter((text) => text.startsWith("孟获 对"))).toHaveLength(2);
});
it("H24 烈刃只在杀伤后拼点，获胜取得对方剩余牌，平点不取", () => {
  for (const win of [true, false]) {
    const m = new Arena("H24", "H15");
    m.hand(0, "C02");
    m.p.hand.push(m.value("spade", win ? 13 : 1));
    m.q.hand.push(m.value("heart", 1));
    const remaining = m.hand(1, "C06");
    const c = [
      play("C02", 1),
      "pass" as const,
      skill("烈刃"),
      { key: "compare" },
      { key: "compare" },
    ];
    if (win) m.use(...c, { key: "hand" });
    else m.use(...c);
    expect(m.p.hand.includes(remaining)).toBe(win);
  }
});
it("H25 主公救援只增加其他吴将的桃，每次回复量可使负血脱离濒死", () => {
  const m = new Arena("H25", "H26");
  m.p.hp = 1;
  m.hand(1, "C05");
  m.run(m.damage(m.q, m.p, 2), "pass", respond("C05"));
  expect(m.p.hp).toBe(1);
  expect(m.requests.map((w) => w.actor)).toEqual([0, 1]);
  expect(has(new Arena("H26", "H25").q, "救援")).toBe(false);
});
it("H26 奇袭黑牌拆桥，H30 国色方块设乐，流离转向时支付代价并保留原伤害来源", () => {
  const m = new Arena("H26", "H30");
  m.hand(0, "C01", "spade");
  m.hand(0, "C01", "heart");
  m.hand(1, "C01", "diamond");
  m.hand(1, "C04");
  expect(m.options().filter((o) => o.skill === "奇袭")).toHaveLength(1);
  m.use(skill("奇袭", 1), "timeout", { key: "hand" });
  m.b.turn = 1;
  m.use(skill("国色", 0));
  expect(m.delayed(m.p, "C19")).toBe(true);
  m.b.turn = 0;
  m.hand(1, "C01");
  m.use(play("C01", 1), skill("流离", 2), "pass");
  expect(m.q.hand.length).toBe(0);
  expect(m.q.hp).toBe(m.q.maxHp);
  expect(m.t.hp).toBe(m.t.maxHp - 1);
  expect(m.requests.at(-1)).toMatchObject({ source: 0, target: 2 });
});
it("H31 谦逊禁止顺手和乐，连营仅在最后一张手牌离开时可摸", () => {
  const m = new Arena("H15", "H31");
  m.hand(0, "C09");
  m.hand(0, "C19");
  m.hand(0, "C01");
  m.hand(1, "C04");
  for (const o of m.options().filter((o) => o.face === "C09" || o.face === "C19"))
    expect(o.targets).not.toContain(1);
  m.use(play("C01", 1), respond("C04"), skill("连营"));
  expect(m.q.hand).toHaveLength(1);
  expect(m.q.hp).toBe(m.q.maxHp);
});
it("H32 枭姬按失去的装备件数分别发动，手牌中的装备不触发", () => {
  const m = new Arena("H32");
  const items = [m.arm(0, "C30"), m.arm(0, "C33"), m.hand(0, "C40")];
  m.run(
    m.discard(
      m.p,
      items.map((c) => c.id),
    ),
    skill("枭姬"),
    "pass",
  );
  expect(m.p.hand.length).toBe(2);
  expect(m.requests.length).toBe(2);
});
it("H33 红颜将黑桃视为红桃；天香转移伤害与失去体力给牌两条路径分别结算", () => {
  for (const mode of [0, 1]) {
    const m = new Arena("H15", "H33", "H14");
    const c = m.hand(1, "C01", "spade");
    expect(m.suit(m.q, c)).toBe("heart");
    m.t.hp--;
    m.run(m.damage(m.p, m.q, 2), { key: `scent${mode}`, targets: [2] });
    expect(m.q.hp).toBe(m.q.maxHp);
    expect(m.t.hp).toBe(mode ? 2 : 1);
    expect(m.t.hand.length).toBe(mode ? 1 : 3);
    expect(m.t.hand.includes(c)).toBe(!!mode);
  }
});
it("H36 不屈按点数区分创，重复时只移除新牌并继续正常救援", () => {
  const m = new Arena("H15", "H36");
  m.q.hp = 1;
  const c = m.top("spade", 1);
  m.run(m.damage(m.p, m.q, 1));
  expect(m.q.hp).toBe(1);
  expect(m.q.wounds).toEqual([c]);
  const again = m.top("heart", 1);
  m.hand(1, "C06");
  m.run(m.damage(m.p, m.q, 1), "pass", respond("C06"));
  expect(m.q.wounds).toEqual([c]);
  expect(m.b.discard).toContain(again);
  expect(m.q.flags.wine).toBeUndefined();
});
it("H37 急救限定回合外红牌，真正用桃可跨多人继续求救", () => {
  const m = new Arena("H15", "H37", "H14", "H17");
  m.t.hp = 1;
  m.hand(1, "C01", "heart");
  m.hand(1, "C01", "spade");
  m.hand(3, "C05");
  m.run(m.damage(m.p, m.t, 2), "pass", skill("急救"), "pass", "pass", respond("C05"));
  expect(m.requests.map((w) => w.actor)).toEqual([0, 1, 1, 2, 3]);
  expect(m.t.hp).toBe(1);
  expect(m.q.hand[0]?.suit).toBe("spade");
  m.b.turn = 1;
  m.hand(1, "C01", "heart");
  expect(m.basics(m.q, ["C05"]).some((o) => o.skill === "急救")).toBe(false);
});
it("H40 雷击在打闪后判定，黑桃雷伤二点，梅花回复并造成一点，红色无伤", () => {
  for (const suit of ["spade", "club", "heart"] as const) {
    const m = new Arena("H15", "H40");
    m.q.hp--;
    m.hand(0, "C01");
    m.hand(1, "C04");
    m.top(suit);
    m.use(play("C01", 1), respond("C04"), skill("雷击", 0));
    expect(m.p.hp).toBe(m.p.maxHp - (suit === "spade" ? 2 : suit === "club" ? 1 : 0));
    expect(m.q.hp).toBe(m.q.maxHp - 1 + Number(suit === "club"));
  }
});
it("H41 乱击只授权两张同花色手牌，万箭逐目标结算后两实体均弃置", () => {
  const m = new Arena("H41");
  const first = m.hand(0, "C01", "heart");
  m.hand(0, "C01", "diamond");
  expect(m.options().some((o) => o.skill === "乱击")).toBe(false);
  const second = m.hand(0, "C01", "heart");
  expect(m.options().find((o) => o.skill === "乱击")?.ids).toEqual([first.id, second.id]);
  m.use(skill("乱击"), "timeout", "pass", "timeout", "pass", "timeout", "pass", "timeout", "pass");
  expect(m.b.discard).toEqual([first, second]);
  expect(m.players.slice(1).every((p) => p.hp === p.maxHp - 1)).toBe(true);
});
it("H42 耀武仅在红杀造成伤害后给攻击者选择", () => {
  const m = new Arena("H15", "H42");
  m.hand(0, "C01", "heart");
  m.hand(0, "C01", "spade");
  m.use(play("C01", 1), "pass", { key: "draw" });
  m.use(play("C01", 1), "pass");
  expect(m.p.hand).toHaveLength(1);
  expect(m.q.hp).toBe(4);
});
it("H43 马术与 H18 同名各自生效，鞬出按目标所弃牌类决定是否收杀", () => {
  for (const equipment of [true, false]) {
    const m = new Arena("H43", "H18");
    expect(m.distance(m.p, m.t)).toBe(1);
    expect(m.distance(m.q, m.at(3))).toBe(1);
    const c = m.hand(0, "C01");
    m.hand(2, equipment ? "C23" : "C01");
    m.use(play("C01", 2), skill("鞬出"), { key: "discard" });
    expect(m.t.hp).toBe(m.t.maxHp - Number(equipment));
    expect(m.t.hand.includes(c)).toBe(!equipment);
    expect(m.requests.some((w) => w.stage === "respond")).toBe(false);
  }
});
it("H45 蛊惑真伪在无人质疑前对非本人及旁观完全一致，声明每回合限一次", () => {
  function bluff(face: string) {
    const r = new Round(["H45", "H15", "H14", "H17", "H26"], [["C01", "C05"]]);
    const c = need(r.b.players[0]?.hand.find((item) => item.artId === face));
    r.act(0, (o) => o.skill === "蛊惑" && o.face === "C01", [1], [c.id]);
    return r;
  }
  const a = bluff("C01"),
    b = bluff("C05");
  for (const viewer of [null, 1, 2, 3, 4]) expect(a.view(viewer)).toEqual(b.view(viewer));
  a.restore();
  b.restore();
  for (let i = 1; i <= 4; i++) {
    a.pass(i);
    b.pass(i);
  }
  expect(a.view()).toEqual(b.view());
  expect(a.view().table).toEqual([]);
  a.pass();
  b.pass();
  expect(a.view()).toEqual(b.view());
  expect(a.menu(0).some((o) => o.skill === "蛊惑")).toBe(false);
  expect(b.menu(0).some((o) => o.skill === "蛊惑")).toBe(false);
});
it("H45 质疑真牌失去体力并继续应答，假牌归质疑者且不造成伤害", () => {
  for (const genuine of [true, false]) {
    const m = new Arena("H45");
    const c = m.hand(0, genuine ? "C01" : "C05");
    const a = { key: "bluff:C01", targets: [1] };
    if (genuine) m.use(a, { key: "challenge" }, "pass");
    else m.use(a, { key: "challenge" });
    expect(m.q.hand.includes(c)).toBe(!genuine);
    expect(m.q.hp).toBe(m.q.maxHp - (genuine ? 2 : 0));
  }
});
it("H46 完杀只给本人和濒死者救援窗，帷幕不能成为黑锦囊目标", () => {
  const m = new Arena("H46", "H26", "H14");
  m.t.hp = 1;
  m.hand(1, "C05");
  m.hand(2, "C05");
  m.run(m.damage(m.p, m.t, 1), "pass", respond("C05"));
  expect(m.requests.map((w) => w.actor)).toEqual([0, 2]);
  m.hand(0, "C03");
  m.hand(2, "C03");
  m.b.turn = 1;
  const black = m.hand(1, "C08", "spade");
  const red = m.hand(1, "C08", "heart");
  expect(m.options().find((o) => o.ids.includes(black.id))?.targets).toEqual([2]);
  expect(m.options().find((o) => o.ids.includes(red.id))?.targets).toEqual([2, 0]);
});
it("H47 悲歌四种判定，断肠只清除击杀者武将技能，武器继续有效", () => {
  for (const suit of ["heart", "diamond", "club", "spade"] as const) {
    const m = new Arena("H15", "H26", "H47");
    m.hand(0, "C01");
    m.hand(0, "C01");
    m.hand(0, "C01");
    m.hand(2, "C01");
    m.top(suit);
    if (suit === "club") m.use(play("C01", 1), "pass", skill("悲歌"), "timeout");
    else m.use(play("C01", 1), "pass", skill("悲歌"));
    expect(m.q.hp).toBe(m.q.maxHp - Number(suit !== "heart"));
    expect(m.p.flipped).toBe(suit === "spade");
    expect(m.q.hand.length).toBe(suit === "diamond" ? 2 : 0);
    expect(m.p.hand.length).toBe(suit === "club" ? 0 : 2);
  }
  const m = new Arena("H15", "H26", "H47");
  m.arm(0, "C32");
  m.run(m.damage(m.p, m.t, 3), "pass", "pass", "pass", "pass", "pass");
  expect(m.t.dead).toBe(true);
  expect(has(m.p, "咆哮")).toBe(false);
  expect(m.range(m.p)).toBe(5);
  expect(m.p.hand).toHaveLength(3);
  checkCards(m.b);
});
it("H48 酒池仅黑桃手牌，肉林与女性武将双向两闪，暴虐仅主公受群将伤害事件触发", () => {
  const m = new Arena("H48", "H19", "H41");
  m.hand(0, "C01", "spade");
  m.hand(0, "C01", "heart");
  m.hand(1, "C04");
  expect(m.options().filter((o) => o.skill === "酒池")).toHaveLength(1);
  m.use(skill("酒池"));
  m.use(play("C01", 1), respond("C04"), "pass");
  expect(m.q.hp).toBe(1);
  m.p.hp--;
  m.top("spade");
  m.run(m.damage(m.t, m.at(3), 1), skill("暴虐"));
  expect(m.p.hp).toBe(m.p.maxHp);
  m.hand(0, "C04");
  m.hand(0, "C04");
  m.run(m.slash(m.q, m.p), respond("C04"), respond("C04"));
  expect(m.p.hp).toBe(m.p.maxHp);
  expect(has(new Arena("H15", "H48").q, "暴虐")).toBe(false);
});

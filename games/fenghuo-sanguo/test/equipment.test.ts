import { expect, it } from "vitest";
import { cardFaces } from "../src/catalog.js";
import { Arena, play, respond, skill } from "./arena.js";

it.each(cardFaces.filter((c) => c.category === "装备牌"))(
  "换装 $name 仅替换同槽位，射程和双马独立",
  (f) => {
    const m = new Arena("H17");
    const slots = { 武器: "C22", 防具: "C33", 进攻马: "C37", 防御马: "C40" };
    for (const [slot, face] of Object.entries(slots)) {
      const replacement = slot === f.subtype && face === f.artId;
      m.arm(0, replacement ? (slot === "进攻马" ? "C38" : slot === "防御马" ? "C41" : face) : face);
    }
    const next = m.hand(0, f.artId);
    m.use(play(f.artId));
    expect(m.p.equipment).toHaveLength(4);
    expect(m.p.equipment).toContain(next);
    expect(m.range(m.p)).toBe("range" in f ? f.range : 1);
    expect(m.distance(m.p, m.t)).toBe(1);
    expect(m.distance(m.t, m.p)).toBe(3);
    expect(m.b.discard.length).toBe(1);
  },
);

it("诸葛连弩额外出杀，卸下后仍计已用次数", () => {
  const m = new Arena("H17");
  m.arm(0, "C22");
  m.hand(0, "C23");
  for (let i = 0; i < 3; i++) m.hand(0, "C01");
  m.use(play("C01", 1), "pass");
  m.use(play("C01", 1), "pass");
  m.use(play("C23"));
  expect(m.p.flags.attacks).toBe(2);
  expect(m.options().some((o) => o.face === "C01")).toBe(false);
});

it("青釭剑忽略藤甲火伤加成、仁王盾、八卦阵与白银狮子，但目标仍可打闪", () => {
  for (const armor of ["C33", "C34", "C35", "C36"]) {
    const m = new Arena();
    m.arm(0, "C23");
    m.arm(1, armor);
    m.hand(0, "C06");
    m.hand(0, "C02");
    m.hand(1, "C04");
    m.use(play("C06"));
    m.use(play("C02", 1), "pass");
    expect(m.q.hp).toBe(m.q.maxHp - 2);
    const options = m.requests.at(-1)?.menus[0]?.options;
    expect(options?.some((o) => o.skill === "八卦阵")).toBe(false);
    expect(options?.some((o) => o.face === "C04")).toBe(true);
  }
});
it("雌雄双股剑只在异性间生效并由对方选择代价", () => {
  const m = new Arena("H15", "H19", "H14");
  m.arm(0, "C24");
  m.hand(0, "C01");
  m.hand(0, "C01");
  m.hand(1, "C01");
  m.use(play("C01", 1), skill("雌雄双股剑"), "pass", "pass");
  expect(m.p.hand).toHaveLength(2);
  m.use(play("C01", 2), "pass");
  expect(m.p.hand).toHaveLength(1);
});
it("寒冰剑逐张选择弃牌替代伤害，古锭刀只对空手加伤", () => {
  const m = new Arena();
  m.arm(0, "C25");
  m.arm(1, "C37");
  m.hand(1, "C01");
  m.hand(0, "C01");
  m.hand(0, "C01");
  m.hand(0, "C26");
  m.use(play("C01", 1), "pass", skill("寒冰剑"), { key: "hand" }, { face: "C37" });
  expect(m.q.hp).toBe(m.q.maxHp);
  expect(m.q.equipment).toHaveLength(0);
  expect(m.q.hand).toHaveLength(0);
  m.use(play("C26"));
  m.use(play("C01", 1), "pass");
  expect(m.q.hp).toBe(m.q.maxHp - 2);
});
it("贯石斧须另付两张且不得弃本武器，青龙偃月刀可连续追击", () => {
  const m = new Arena();
  m.arm(0, "C27");
  m.hand(0, "C01");
  m.hand(0, "C01");
  m.hand(0, "C01");
  m.hand(1, "C04");
  m.use(play("C01", 1), respond("C04"), skill("贯石斧"));
  expect(m.q.hp).toBe(m.q.maxHp - 1);
  expect(m.p.hand).toHaveLength(0);
  expect(m.p.equipment).toHaveLength(1);
  m.hand(0, "C28");
  m.use(play("C28"));
  for (let i = 0; i < 3; i++) m.hand(0, "C01");
  m.hand(1, "C04");
  m.hand(1, "C04");
  m.use(play("C01", 1), respond("C04"), respond("C01"), respond("C04"), respond("C01"), "pass");
  expect(m.q.hp).toBe(m.q.maxHp - 2);
  expect(m.p.flags.attacks).toBe(2);
});
it("丈八蛇矛引用两个实体，方天画戟只在最后手牌时授权额外目标", () => {
  const m = new Arena();
  m.arm(0, "C29");
  m.hand(0, "C05");
  expect(m.options().some((o) => o.skill === "丈八蛇矛")).toBe(false);
  m.hand(0, "C04");
  m.use(skill("丈八蛇矛", 1), "pass");
  expect(m.b.discard).toHaveLength(2);
  expect(m.q.hp).toBe(m.q.maxHp - 1);
  m.hand(0, "C30");
  m.hand(0, "C03");
  expect(m.options().find((o) => o.face === "C03")?.maxTargets).toBe(1);
  m.use(play("C30"));
  expect(m.options().find((o) => o.face === "C03")?.maxTargets).toBe(3);
  m.use(play("C03", 3, 2, 1), "pass", "pass", "pass");
  expect(m.requests.slice(-3).map((w) => w.actor)).toEqual([3, 2, 1]);
  expect(m.p.hand).toHaveLength(0);
});
it("朱雀羽扇只转普通杀，麒麟弓只能选目标的坐骑", () => {
  const m = new Arena();
  m.arm(0, "C31");
  m.arm(1, "C35");
  m.arm(1, "C37");
  m.arm(1, "C40");
  m.hand(0, "C01");
  m.hand(0, "C03");
  m.hand(0, "C32");
  expect(m.options().filter((o) => o.skill === "朱雀羽扇")).toHaveLength(1);
  m.use(skill("朱雀羽扇", 1), "pass");
  expect(m.q.hp).toBe(m.q.maxHp - 2);
  m.use(play("C32"));
  m.use(play("C03", 1), "pass", { face: "C40" });
  expect(m.q.equipment.map((c) => c.artId)).toEqual(["C35", "C37"]);
});
it("八卦阵红判成功，黑判仍可出闪且同次不能重复判定", () => {
  for (const red of [true, false]) {
    const m = new Arena();
    m.hand(0, "C01");
    m.arm(1, "C33");
    m.hand(1, "C04");
    m.top(red ? "diamond" : "spade");
    if (red) m.use(play("C01", 1), skill("八卦阵"));
    else m.use(play("C01", 1), skill("八卦阵"), respond("C04"));
    expect(m.q.hp).toBe(m.q.maxHp);
    expect(m.q.hand).toHaveLength(Number(red));
    if (!red)
      expect(m.requests.at(-1)?.menus[0]?.options.some((o) => o.skill === "八卦阵")).toBe(false);
  }
});
it("仁王盾挡黑杀，藤甲挡普通杀与两种群攻，白银狮子限伤且换掉时回复", () => {
  const m = new Arena();
  m.arm(1, "C34");
  m.hand(0, "C03");
  m.hand(0, "C01", "heart");
  m.use(play("C03", 1));
  m.use(play("C01", 1), "pass");
  expect(m.q.hp).toBe(m.q.maxHp - 1);
  m.arm(0, "C36");
  m.hand(0, "C35");
  m.run(m.damage(null, m.p, 3));
  expect(m.p.hp).toBe(m.p.maxHp - 1);
  m.use(play("C35"));
  expect(m.p.hp).toBe(m.p.maxHp);
  expect(m.blocked(m.p, "C14", false)).toBe(true);
  expect(m.blocked(m.p, "C15", false)).toBe(true);
  m.run(m.slash(m.q, m.p));
  expect(m.p.hp).toBe(m.p.maxHp);
});
it("作为武圣代价的进攻马不参与该次距离计算，其余手牌仍享受坐骑", () => {
  const m = new Arena("H14");
  const horse = m.arm(0, "C37");
  expect(m.red(m.p, horse)).toBe(true);
  const hand = m.hand(0, "C01", "heart");
  const opts = m.options().filter((o) => o.skill === "武圣");
  expect(opts.find((o) => o.ids.includes(hand.id))?.targets).toContain(2);
  expect(opts.find((o) => o.ids.includes(horse.id))?.targets).toEqual([1, 4]);
});
it("大乔弃进攻马后仍可流离给原本相邻的角色，不能仍转给距离二者", () => {
  const m = new Arena("H15", "H30");
  m.arm(1, "C37");
  m.hand(0, "C01");
  m.use(play("C01", 1), "pass", "pass");
  expect(m.requests[1]?.menus[0]?.options.find((o) => o.skill === "流离")?.targets).toEqual([2]);
});

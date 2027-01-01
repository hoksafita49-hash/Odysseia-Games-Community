import { expect, it } from "vitest";
import { has, need } from "../src/board.js";
import { Arena, play, respond, skill } from "./arena.js";
import { Round } from "./round-fixture.js";

it("H01 主公护驾获魏将代闪，奸雄取得未被抵消的伤害实体", () => {
  const m = new Arena("H01", "H03", "H17");
  m.hand(1, "C04");
  m.run(m.slash(m.t, m.p), skill("护驾"), respond("C04"));
  expect(m.q.hand.length).toBe(0);
  expect(m.p.hp).toBe(5);
  m.b.turn = 2;
  const c = m.hand(2, "C01");
  m.arm(2, "C23");
  m.use(play("C01", 0), "pass", skill("奸雄"));
  expect(m.p.hand).toEqual([c]);
  expect(m.b.discard).not.toContain(c);
  const other = new Arena("H03", "H01");
  expect(other.basics(other.q, ["C04"]).some((o) => o.skill === "护驾")).toBe(false);
});
it("H02 反馈可选装备或随机手牌，无来源伤害无反馈", () => {
  const m = new Arena("H15", "H02");
  const weapon = m.arm(0, "C28");
  m.hand(0, "C01");
  m.run(m.damage(m.p, m.q, 1), skill("反馈"), { face: "C28" });
  expect(m.q.hand).toEqual([weapon]);
  expect(m.p.equipment.length).toBe(0);
  m.run(m.damage(null, m.q, 1));
  expect(m.p.hand).toHaveLength(1);
});
it("H03 刚烈红桃无追偿，非红桃由来源决定弃两张或受伤，失去体力不发动", () => {
  const m = new Arena("H15", "H03");
  m.hand(0, "C05");
  m.hand(0, "C04");
  m.top("heart");
  m.run(m.damage(m.p, m.q, 1), skill("刚烈"));
  expect(m.p.hand.length).toBe(2);
  m.top("spade");
  m.run(m.damage(m.p, m.q, 1), skill("刚烈"), { key: "shield" });
  expect(m.p.hand.length).toBe(0);
  m.run(m.loseHp(m.q, 1));
  expect(m.p.hp).toBe(m.p.maxHp);
  m.heal(m.q, 3);
  m.top("club");
  m.run(m.damage(m.p, m.q, 1), skill("刚烈"));
  expect(m.p.hp).toBe(m.p.maxHp - 1);
});
it("H06 天妒只收本人生效的判定牌，遗计按每点伤害分配两张暂存牌", () => {
  const m = new Arena("H15", "H06");
  const c = m.top("heart");
  const self = m.q;
  m.run(
    (function* () {
      yield* m.judge(self, "天妒");
    })(),
    skill("天妒"),
  );
  expect(m.q.hand).toEqual([c]);
  m.run(
    m.damage(m.p, m.q, 2),
    skill("遗计"),
    { key: "share", targets: [1] },
    { key: "share", targets: [2] },
    "pass",
  );
  expect(m.q.hand.length).toBe(2);
  expect(m.t.hand.length).toBe(1);
  expect(
    m.requests
      .filter((w) => w.menus[0]?.privateCards.length)
      .map((w) => w.menus[0]?.privateCards.length),
  ).toEqual([2, 1]);
  expect(m.b.processing.length).toBe(0);
});
it("H07 倾国只取黑色手牌，不把红牌或装备区算进去", () => {
  const m = new Arena("H15", "H07");
  const black = m.hand(1, "C01", "spade");
  m.hand(1, "C01", "heart");
  m.arm(1, "C23");
  expect(
    m
      .basics(m.q, ["C04"])
      .filter((o) => o.skill === "倾国")
      .map((o) => o.ids),
  ).toEqual([[black.id]]);
  m.run(m.slash(m.p, m.q), skill("倾国"));
  expect(m.q.hp).toBe(m.q.maxHp);
  expect(m.q.hand.length).toBe(1);
});
it("H10 节命逐点选择，每名受益者最多补至体力上限且不超过五", () => {
  const m = new Arena("H48", "H10", "H06");
  m.run(m.damage(m.p, m.q, 2), skill("节命", 0), skill("节命", 2));
  expect(m.p.hand).toHaveLength(5);
  expect(m.t.hand).toHaveLength(3);
  expect(m.requests.at(-1)?.menus[0]?.options[0]?.targets).not.toContain(0);
});
it("H12 断粮只允许黑色基本或装备，目标手牌足够才可忽略距离，判定区不重复", () => {
  const m = new Arena("H12");
  const c = m.hand(0, "C01", "club");
  m.hand(0, "C08", "spade");
  const choices = () => m.options().filter((o) => o.skill === "断粮");
  expect(choices().map((o) => o.ids)).toEqual([[c.id]]);
  expect(choices()[0]?.targets).not.toContain(2);
  m.hand(2, "C01");
  m.hand(2, "C01");
  m.use(skill("断粮", 2));
  expect(m.t.judgments).toEqual([c]);
  expect(m.b.converted[c.id]).toBe("C20");
  m.hand(0, "C03");
  expect(choices()[0]?.targets).not.toContain(2);
  m.top("club");
  m.run(m.judgments(m.t), "timeout");
  expect(m.skip.draw).toBeUndefined();
  expect(m.b.converted[c.id]).toBeUndefined();
  expect(m.b.discard).toContain(c);
});
it("H13 激将按蜀将座序依次询问，H14 武圣可代打，消耗主公本阶段一次杀", () => {
  const m = new Arena("H13", "H17", "H14", "H15", "H12");
  const c = m.hand(2, "C01", "heart");
  m.use(skill("激将", 4), "pass", skill("武圣"), "pass");
  expect(m.requests.map((w) => w.actor)).toEqual([0, 1, 2, 4]);
  expect(m.at(4).hp).toBe(3);
  expect(m.b.discard).toContain(c);
  expect(m.p.flags.attacks).toBe(1);
  expect(m.options().some((o) => o.skill === "激将")).toBe(false);
});
it("H15 咆哮多次出杀，H16 空城拒绝杀和决斗，获得手牌后重新授权", () => {
  const m = new Arena("H15", "H16");
  m.hand(0, "C01");
  m.hand(0, "C01");
  m.hand(0, "C10");
  expect(m.options().every((o) => !o.targets.includes(1))).toBe(true);
  m.hand(1, "C03");
  m.use(play("C01", 1), "pass");
  m.use(play("C01", 1), "pass");
  expect(m.p.flags.attacks).toBe(2);
  expect(m.options().find((o) => o.face === "C10")?.targets).toContain(1);
});
it("H17 龙胆双向转化，H38 无双需两闪，转换保持实体与应答进度", () => {
  const r = new Round(["H38", "H17", "H14", "H26", "H12"], [["C01"], ["C03", "C04"]]);
  r.play(0, "C01", [1]);
  r.act(1, (o) => o.skill === "龙胆" && o.face === "C04");
  const seen = r.view(1);
  expect(seen.prompt).toContain("还需 1 张闪");
  r.restore();
  expect(r.view(1)).toEqual(seen);
  r.act(1, (o) => o.type === "respond" && o.face === "C04");
  expect(r.b.players[1]?.hp).toBe(4);
  expect(r.b.discard.length).toBe(3);
  const m = new Arena("H17");
  m.hand(0, "C04");
  m.use(skill("龙胆", 1), "pass");
  expect(m.q.hp).toBe(m.q.maxHp - 1);
});
it("H18 马术减距，铁骑红判禁止出闪，黑判仍可闪", () => {
  for (const red of [true, false]) {
    const m = new Arena("H18");
    expect(m.distance(m.p, m.t)).toBe(1);
    m.hand(0, "C01");
    m.hand(2, "C04");
    m.top(red ? "heart" : "club");
    if (red) m.use(play("C01", 2), skill("铁骑"));
    else m.use(play("C01", 2), skill("铁骑"), respond("C04"));
    expect(m.t.hp).toBe(m.t.maxHp - Number(red));
    expect(m.t.hand).toHaveLength(Number(red));
  }
});
it("H19 奇才忽略锦囊距离，集智可摸一张，延时锦囊不触发", () => {
  const m = new Arena("H19");
  const c = m.hand(2, "C03");
  m.hand(0, "C09");
  m.hand(0, "C20");
  m.use(play("C09", 2), skill("集智"), "timeout", { key: "hand" });
  expect(m.p.hand).toContain(c);
  expect(m.p.hand).toHaveLength(3);
  m.use(play("C20", 2));
  expect(m.t.judgments).toHaveLength(1);
  expect(m.p.hand.length).toBe(2);
});
it("H20 烈弓只在两个手牌数边界发动，不能扩到中间区间", () => {
  for (const n of [1, 2, 5]) {
    const m = new Arena("H20");
    m.hand(0, "C01");
    for (let i = 0; i < n; i++) m.hand(1, "C04");
    if (n !== 2) m.use(play("C01", 1), skill("烈弓"));
    else m.use(play("C01", 1), respond("C04"));
    expect(m.q.hp).toBe(m.q.maxHp - Number(n !== 2));
  }
});
it("H21 狂骨近距逐点分别选回血与摸牌，远距没有窗口", () => {
  const m = new Arena("H21");
  m.p.hp--;
  m.run(m.damage(m.p, m.q, 2), { key: "heal" }, { key: "draw" });
  expect(m.p.hp).toBe(m.p.maxHp);
  expect(m.p.hand).toHaveLength(1);
  m.run(m.damage(m.p, m.t, 1));
  expect(m.p.hand).toHaveLength(1);
});
it("H22 连环可用可重铸，涅槃只有一次，清理全区后回复至三并复位", () => {
  const m = new Arena("H22");
  m.hand(0, "C01", "club");
  m.hand(0, "C03", "club");
  m.use({ type: "recast", skill: "连环" });
  m.use({ type: "skill", skill: "连环", targets: [0] }, "timeout");
  m.arm(0, "C23");
  m.p.judgments.push(m.extract("C21"));
  m.p.flipped = true;
  const old = need(m.p.hand[0]);
  m.run(m.loseHp(m.p, 4), skill("涅槃"));
  expect(m.p).toMatchObject({
    hp: 3,
    flipped: false,
    chained: false,
    spent: ["涅槃"],
    equipment: [],
    judgments: [],
  });
  expect(m.p.hand).not.toContain(old);
  expect(m.p.hand).toHaveLength(3);
  expect(has(m.p, "涅槃")).toBe(false);
});

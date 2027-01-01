import { describe, expect, it } from "vitest";
import { checkCards, need } from "../src/board.js";
import { cardFaces } from "../src/catalog.js";
import { deck } from "../src/deck.js";
import { fenghuoEngine as engine } from "../src/engine.js";
import { Arena, play, respond, skill } from "./arena.js";
import { eight, plain, Round } from "./round-fixture.js";

describe("基本牌与时限", () => {
  it("43 种实体按附件数量齐全，雷杀全黑，唯一牌号和各区一致", () => {
    expect(deck).toHaveLength(160);
    expect(cardFaces).toHaveLength(43);
    expect(new Set(deck.map((c) => c.id)).size).toBe(160);
    for (const f of cardFaces)
      expect(deck.filter((c) => c.artId === f.artId)).toHaveLength(f.quantity);
    expect(
      deck.every(
        (c) =>
          c.rank >= 1 && c.rank <= 13 && (c.artId !== "C03" || ["spade", "club"].includes(c.suit)),
      ),
    ).toBe(true);
  });
  it("主动杀次数、酒不叠加，插入闪与换端不重发四十秒", () => {
    const r = new Round(["H14", ...plain.slice(2), "H15"], [["C06", "C06", "C01", "C01"], ["C04"]]);
    const original = r.due;
    r.play(0, "C06");
    expect(r.menu(0).some((o) => o.face === "C06")).toBe(false);
    r.now += 15999;
    r.play(0, "C01", [1]);
    expect(r.due - r.now).toBe(10000);
    const response = r.due;
    const seen = r.view(1);
    r.state = need(engine.presence(r.state, 1, "offline", r.ctx())).state;
    r.restore();
    r.now += 4999;
    r.state = need(engine.presence(r.state, 1, "online", r.ctx())).state;
    expect(r.view(1)).toEqual(seen);
    expect(r.due).toBe(response);
    r.act(1, (o) => o.face === "C04" && o.type === "respond");
    expect(r.due).toBe(original + 5000);
    expect(r.menu(0).some((o) => o.face === "C01")).toBe(false);
    expect(r.b.players[1]?.hp).toBe(4);
    expect(r.b.players[0]?.flags.drunk).toBe(0);
  });
  it("酒只加持下一张杀，桃只用于受伤本人；杀闪拒绝错误目标和跨席实体", () => {
    const r = new Round(plain, [["C06", "C01", "C01", "C05"], ["C04"]]);
    expect(r.menu(0).some((o) => o.face === "C05")).toBe(false);
    const a = r.action(need(r.menu(0).find((o) => o.face === "C01")));
    for (const action of [
      { ...a, targets: [0] },
      { ...a, targets: [2] },
      { ...a, targets: [1, 1] },
      { ...a, cards: [need(r.b.players[1]?.hand[0]).id] },
    ]) {
      expect(engine.reduce(r.state, r.command(0, action), r.ctx())).toBeNull();
    }
    r.play(0, "C06");
    r.play(0, "C01", [1]);
    r.pass();
    expect(r.b.players[1]?.hp).toBe(2);
    r.play(0, "C01", [1]);
    r.timeout();
    expect(r.b.players[1]?.hp).toBe(1);
    const m = new Arena();
    m.p.hp--;
    m.hand(0, "C05");
    m.use(play("C05"));
    expect(m.p.hp).toBe(m.p.maxHp);
  });
});

describe("逐个目标结算锦囊", () => {
  it("无中生有 5 秒无懈窗，后位先到仍候前位，重启保私锁；反抵消继续原动作", () => {
    const r = new Round(eight, [["C07"], ["C18"], [], [], [], [], [], ["C18"]]);
    r.play(0, "C07");
    const spectators = r.view();
    expect(r.due - r.now).toBe(5000);
    const hand = r.view(7).self?.hand;
    const token = r.act(7, (o) => o.face === "C18");
    expect(r.view()).toEqual(spectators);
    expect(engine.reduce(r.state, token, r.ctx())).toBeNull();
    r.restore();
    expect(r.view(7).self?.actions).toEqual([]);
    expect(r.view(7).self?.hand).toEqual(hand);
    r.act(1, (o) => o.face === "C18");
    r.pass(0);
    expect(r.b.players[1]?.hand).toHaveLength(3);
    expect(r.b.players[7]?.hand).toHaveLength(4);
    expect(r.view().face).toBe("C18");
    r.act(7, (o) => o.face === "C18");
    r.timeout();
    expect(r.view().stage).toBe("counter");
    r.timeout();
    expect(r.view().stage).toBe("play");
    expect(r.b.players[0]?.hand).toHaveLength(7);
    expect(r.b.players[7]?.hand).toHaveLength(3);
    expect(r.b.processing).toEqual([]);
    r.restore();
    expect(r.b.discard).toHaveLength(3);
  });
  it("群体无懈只阻当前目标，即使本次没有响应牌仍由用户放弃或到点", () => {
    const r = new Round(plain, [["C15", "C18"]]);
    r.play(0, "C15");
    expect(r.view().target).toBe(1);
    r.act(0, (o) => o.face === "C18");
    r.timeout();
    expect(r.view().target).toBe(2);
    r.timeout();
    expect(r.view().actor).toBe(2);
    expect(r.view().stage).toBe("respond");
    r.pass();
    expect(r.b.players[1]?.hp).toBe(4);
    expect(r.b.players[2]?.hp).toBe(3);
  });
  it("顺手牵羊距离一，过河拆桥无视距离，随机手牌不提供暗牌号", () => {
    const r = new Round(plain, [["C08", "C09"]]);
    expect(r.menu(0).find((o) => o.face === "C09")?.targets).toEqual([1, 4]);
    expect(r.menu(0).find((o) => o.face === "C08")?.targets).toEqual([1, 2, 3, 4]);
    r.play(0, "C08", [2]);
    r.timeout();
    const ids = r.b.players[2]?.hand.map((c) => c.id) ?? [];
    expect(r.menu(0)).toHaveLength(1);
    for (const id of ids) expect(JSON.stringify(r.view(0))).not.toContain(id);
    r.act(0, (o) => o.key === "hand");
    expect(r.b.players[2]?.hand.length).toBe(3);
    r.play(0, "C09", [1]);
    r.timeout();
    r.act(0, (o) => o.key === "hand");
    expect(r.b.players[0]?.hand.length).toBe(5);
    expect(r.b.players[1]?.hand.length).toBe(3);
    const before = r.view(0);
    r.restore();
    expect(r.view(0)).toEqual(before);
  });
  it("决斗双方交替出杀，无双要求对方连续两张，未足则伤害且不扣主动次数", () => {
    const m = new Arena("H38", "H15");
    m.hand(0, "C10");
    m.hand(0, "C01");
    m.hand(1, "C01");
    m.hand(1, "C02");
    m.hand(1, "C03");
    m.use(
      play("C10", 1),
      "timeout",
      respond("C01"),
      respond("C02"),
      respond("C01"),
      respond("C03"),
      "pass",
    );
    expect(m.requests.map((w) => w.actor)).toEqual([0, null, 1, 1, 0, 1, 1]);
    expect(m.q.hp).toBe(3);
    expect(m.p.flags.attacks).toBeUndefined();
  });
  it("借刀只允许有武器且能攻击的有序对，未出杀交武器，响应出杀则继续闪", () => {
    for (const answer of [true, false]) {
      const m = new Arena();
      m.hand(0, "C11");
      expect(m.options().some((o) => o.face === "C11")).toBe(false);
      const weapon = m.arm(1, "C22");
      m.hand(1, "C01");
      expect(m.options().find((o) => o.face === "C11")?.pairs).toEqual([
        [1, 0],
        [1, 2],
      ]);
      if (answer) m.use(play("C11", 1, 2), "timeout", { face: "C01", targets: [2] }, "pass");
      else m.use(play("C11", 1, 2), "timeout", "pass");
      expect(m.t.hp).toBe(m.t.maxHp - Number(answer));
      expect(m.p.hand.includes(weapon)).toBe(!answer);
    }
  });
  it("火攻只展示目标指定的一张，同花色弃置才有火伤", () => {
    const m = new Arena();
    m.hand(0, "C12");
    const valid = m.hand(0, "C01", "heart");
    m.hand(0, "C01", "club");
    const reveal = m.hand(1, "C01", "heart");
    m.hand(1, "C01", "spade");
    m.use(play("C12", 1), "timeout", { key: "reveal" }, { key: "ignite" });
    const w = need(m.requests.at(-1));
    expect(w.table).toEqual([reveal]);
    expect(w.menus[0]?.options[0]?.ids).toEqual([valid.id]);
    expect(m.q.hand.includes(reveal)).toBe(true);
    expect(m.q.hp).toBe(m.q.maxHp - 1);
  });
  it("铁索可切换自身与另一人，重铸不发无懈窗，属性伤害沿存活圈连环一次", () => {
    const m = new Arena();
    m.hand(0, "C13");
    m.hand(0, "C13");
    m.hand(0, "C02");
    m.use(play("C13", 1, 0), "timeout", "timeout");
    expect([m.p.chained, m.q.chained]).toEqual([true, true]);
    m.use({ type: "recast" });
    expect(m.p.hand).toHaveLength(2);
    m.use(play("C02", 1), "pass");
    expect([m.p.hp, m.q.hp]).toEqual([m.p.maxHp - 1, m.q.maxHp - 1]);
    expect([m.p.chained, m.q.chained]).toEqual([false, false]);
  });
  it("桃园只处理受伤者，五谷按座次选牌，剩余牌归弃牌堆", () => {
    const m = new Arena();
    m.hand(0, "C16");
    m.hand(0, "C17");
    expect(m.options().some((o) => o.face === "C16")).toBe(false);
    m.p.hp--;
    m.t.hp--;
    m.use(play("C16"), "timeout", "timeout");
    expect([m.p.hp, m.t.hp]).toEqual([m.p.maxHp, m.t.maxHp]);
    m.hand(0, "C18");
    m.use(play("C17"), respond("C18"), "timeout", ...Array(8).fill("timeout"));
    expect(m.players.map((x) => x.hand.length)).toEqual([0, 1, 1, 1, 1]);
    expect(m.b.processing).toHaveLength(0);
    expect(m.b.discard).toHaveLength(4);
    checkCards(m.b);
  });
});

describe("判定区", () => {
  it("乐不思蜀与兵粮寸断不能重放，后入先判，鬼才、鬼道按座序改判", () => {
    const m = new Arena("H02", "H40", "H14");
    const c = m.hand(0, "C01", "heart");
    const d = m.hand(1, "C01", "spade");
    m.q.judgments.push(m.extract("C19"), m.extract("C20"));
    m.hand(0, "C19");
    m.hand(0, "C20");
    expect(
      m
        .options()
        .filter((o) => o.face === "C19" || o.face === "C20")
        .every((o) => !o.targets.includes(1)),
    ).toBe(true);
    m.b.turn = 1;
    m.top("club");
    m.run(m.judgments(m.q), "timeout", skill("鬼道"), skill("鬼才"), "timeout", "pass", "pass");
    expect(m.requests.map((w) => w.actor)).toEqual([null, 1, 0, null, 1, 0]);
    expect(m.q.hand.some((x) => x.suit === "club")).toBe(true);
    expect(m.b.discard).toContain(d);
    expect(m.b.discard).toContain(c);
    expect(m.skip.draw).toBe(true);
    expect(m.skip.play).toBe(true);
    expect(m.q.judgments).toEqual([]);
  });
  it("闪电触发涅槃后不再结算已清空的判定牌，转化标志随牌离区", () => {
    const m = new Arena("H22");
    m.p.hp = 2;
    const delay = m.extract("C01");
    const lightning = m.extract("C21");
    m.p.judgments.push(delay, lightning);
    m.b.converted[delay.id] = "C20";
    m.top("spade", 5);
    m.run(m.judgments(m.p), "timeout", skill("涅槃"));
    expect(m.p.hp).toBe(3);
    expect(m.p.hand).toHaveLength(3);
    expect(m.p.judgments).toEqual([]);
    expect(m.b.converted[delay.id]).toBeUndefined();
    expect(m.b.discard).toEqual(expect.arrayContaining([delay, lightning]));
    expect(m.skip.draw).toBeUndefined();
    expect(m.requests).toHaveLength(2);
    checkCards(m.b);
  });
  it("闪电黑桃二到九为无来源三点雷伤，未命中传递给下一位合法目标", () => {
    for (const rank of [1, 5, 9, 13]) {
      const m = new Arena();
      m.hand(0, "C21");
      m.use(play("C21"));
      m.top("spade", rank);
      m.run(m.judgments(m.p), "timeout");
      const hit = rank >= 2 && rank <= 9;
      expect(m.p.hp).toBe(m.p.maxHp - (hit ? 3 : 0));
      expect(m.q.judgments).toHaveLength(Number(!hit));
      if (hit) expect(m.b.logs.join("")).toContain("无来源");
    }
  });
});

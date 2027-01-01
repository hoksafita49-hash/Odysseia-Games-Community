import { describe, expect, it } from "vitest";
import { checkCards, need } from "../src/board.js";
import { fenghuoEngine as game, identitySpeech } from "../src/index.js";
import { Round } from "./round-fixture.js";

// 两条轨迹均从合法动作生成。除有权席位外逐席比较整个投影，包含日志、动作、时钟和版本。
function sameAudience(a: Round, b: Round, privateSeat: number) {
  for (const r of [a, b]) {
    checkCards(r.b);
    const before = structuredClone(r.state);
    r.restore();
    expect(r.state).toEqual(before);
  }
  expect(game.timer(a.state)).toEqual(game.timer(b.state));
  expect(a.view()).toEqual(b.view());
  for (const { seat } of a.b.players) {
    if (seat !== privateSeat) expect(a.view(seat)).toEqual(b.view(seat));
    expect(identitySpeech(a.state, seat)).toBe(identitySpeech(b.state, seat));
  }
}

describe.each([5, 8])("%i 席私有选择和恢复", (seats) => {
  const lineup = (lord: string) =>
    [lord, "H14", "H12", "H17", "H19", "H26", "H28", "H32"].slice(0, seats);
  const last = seats - 1;

  it("最后一席换选武将，其他人锁定前不公开，断线重连只还原自己的选择", () => {
    function choose(index: number) {
      const r = new Round(lineup("H15"), [], [], true);
      r.choose(0);
      const option = need(r.menu(last)[index]);
      r.act(last, (o) => o.key === option.key);
      const due = r.due;
      for (const status of ["offline", "online"] as const) {
        r.state = need(game.presence(r.state, last, status, r.ctx())).state;
        r.restore();
      }
      expect(r.due).toBe(due);
      expect(r.menu(last)).toEqual([]);
      expect(r.view(last).self?.selected).toBe(option.hero);
      return r;
    }
    const a = choose(0),
      b = choose(4);
    expect(a.view(last).self?.selected).not.toBe(b.view(last).self?.selected);
    sameAudience(a, b, last);
    for (const r of [a, b]) {
      const hero = r.view(last).self?.selected;
      r.timeout();
      expect(r.view().players[last]?.hero).toBe(hero);
    }
  });

  it("无懈和放弃先后到达，优先席未定前旁观者与其他席都无法区分", () => {
    function counter(pass: boolean) {
      const hands = Array.from({ length: seats }, (_, i) =>
        i === 0 ? ["C10"] : i === last ? ["C18"] : [],
      );
      const r = new Round(lineup("H15"), hands);
      r.play(0, "C10", [1]);
      const due = r.due;
      const before = r.view();
      const cmd = pass ? r.pass(last) : r.act(last, (o) => o.face === "C18");
      expect(r.menu(last)).toEqual([]);
      expect(r.view()).toEqual(before);
      expect(r.due).toBe(due);
      expect(game.reduce(r.state, cmd, r.ctx())).toBeNull();
      return r;
    }
    const a = counter(false),
      b = counter(true);
    sameAudience(a, b, last);
    a.timeout();
    b.timeout();
    if (seats === 5) {
      // 五人末席为黄月英，无懈生效后先结算集智，再进入反制窗口。
      expect(a.menu(last).some((o) => o.skill === "集智")).toBe(true);
      a.restore();
      a.pass(last);
    }
    expect(a.window.face).toBe("C18");
    expect(b.window.stage).toBe("respond");
    expect(a.view().players[last]?.count).toBe(3);
    expect(b.view().players[last]?.count).toBe(4);
  });

  it("观星的不同排序与切分只改变本人摸牌和未公开牌序", () => {
    function order(reverse: boolean) {
      const r = new Round(lineup("H16"), [], ["C01", "C02", "C03", "C04", "C05"]);
      r.act(0, (o) => o.key === "invoke");
      r.restore();
      const cards = need(r.view(0).self).privateCards.map((c) => c.id);
      expect(cards).toHaveLength(5);
      for (const { seat } of r.b.players.slice(1)) {
        expect(r.view(seat).self?.privateCards).toEqual([]);
        expect(r.menu(seat)).toEqual([]);
      }
      const choice = need(r.menu(0).find((o) => o.type === "order"));
      const action = r.action(choice, [], reverse ? cards.reverse() : cards);
      action.split = reverse ? 2 : 4;
      const cmd = r.command(0, action);
      r.state = need(game.reduce(r.state, cmd, r.ctx())).state;
      expect(game.reduce(r.state, cmd, r.ctx())).toBeNull();
      return r;
    }
    const a = order(false),
      b = order(true);
    expect(a.view(0).self?.hand).not.toEqual(b.view(0).self?.hand);
    expect(a.b.pile).not.toEqual(b.b.pile);
    sameAudience(a, b, 0);
  });

  it("蛊惑声明相同的杀，不论真伪，直到全部人放弃质疑及闪避结算都不暴露暗牌", () => {
    function play(face: string) {
      const r = new Round(lineup("H45"), [["C01", "C05"], ["C04"]]);
      const c = need(r.view(0).self?.hand.find((x) => x.artId === face));
      r.act(0, (o) => o.key === "bluff:C01", [1], [c.id]);
      return r;
    }
    const a = play("C01"),
      b = play("C05");
    expect(a.view(0).self?.hand).not.toEqual(b.view(0).self?.hand);
    for (let seat = 1; seat < seats; seat++) {
      sameAudience(a, b, 0);
      a.pass(seat);
      b.pass(seat);
    }
    expect(a.view().table).toEqual([]);
    sameAudience(a, b, 0);
    for (const r of [a, b]) r.act(1, (o) => o.face === "C04");
    sameAudience(a, b, 0);
  });
});

import { describe, expect, it } from "vitest";
import { need } from "../src/board.js";
import { fenghuoEngine as engine } from "../src/engine.js";
import { identitySpeech } from "../src/speech.js";
import { Round } from "./round-fixture.js";

function check(r: Round, allowed: boolean, except: number[] = []) {
  const before = structuredClone(r.state);
  const timer = engine.timer(r.state);
  for (const p of r.b.players)
    expect(identitySpeech(r.state, p.seat)).toBe(allowed && !except.includes(p.seat));
  expect(identitySpeech(r.state, null)).toBe(false);
  expect(engine.timer(r.state)).toEqual(timer);
  expect(r.state).toEqual(before);
}

function exhaust(r: Round) {
  const hp = need(r.b.players[0]).hp;
  for (let i = 0; i < hp; i++) r.act(0, (o) => o.skill === "苦肉");
  expect(r.window.stage).toBe("rescue");
}

describe.each([5, 8] as const)("%i 人身份局局中发言", (seats) => {
  const lineup = (lord: string, next = "H14") =>
    [lord, next, "H17", "H19", "H12", "H26", "H20", "H21"].slice(0, seats);

  it("主公和其余席选将、部分锁定及恢复均禁言，发牌完成后的准备阶段开放", () => {
    const r = new Round(lineup("H16"), [], [], true);
    check(r, false);
    for (let i = 0; i < seats - 1; i++) {
      r.choose(i);
      check(r, false);
    }
    r.restore();
    check(r, false);
    r.choose(seats - 1);
    expect(r.b.phase).toBe("prepare");
    expect(r.b.players.every((p) => p.hand.length === 4)).toBe(true);
    check(r, true);
    r.act(0, (o) => o.key === "invoke");
    expect(r.window.stage).toBe("skill");
    check(r, true);
    r.restore();
    check(r, true);
  });

  it("非行动席也可发言，杀闪和普通弃牌不暂停，非法席一律拒绝", () => {
    const r = new Round(lineup("H15"), [["C01"], ["C04"]]);
    for (const seat of [-1, seats, seats + 1, 0.5, NaN, Infinity])
      expect(identitySpeech(r.state, seat)).toBe(false);
    check(r, true);
    r.play(0, "C01", [1]);
    expect(r.window.stage).toBe("respond");
    check(r, true);
    r.act(1, (o) => o.face === "C04");
    check(r, true);
    const discard = new Round(lineup("H15"));
    discard.timeout();
    expect(discard.window.stage).toBe("discard");
    check(discard, true);
  });

  it("无懈响应部分提交仍可发言，游标缺失或与窗口不符时关闭", () => {
    const r = new Round(lineup("H15"), [["C10"]]);
    r.play(0, "C10", [1]);
    expect(r.window.stage).toBe("counter");
    r.pass(seats - 1);
    r.restore();
    check(r, true);
    expect(identitySpeech({ ...r.state, cursor: null }, 0)).toBe(false);
    const cursor = need(r.state.cursor);
    expect(identitySpeech({ ...r.state, cursor: { ...cursor, decisions: [] } }, 0)).toBe(false);
  });

  it("断线和离席只关闭对应席位，重连按当前局面恢复，全部离席异常中止", () => {
    const r = new Round(lineup("H15"));
    const last = seats - 1;
    r.state = need(engine.presence(r.state, last, "offline", r.ctx())).state;
    check(r, true, [last]);
    r.restore();
    check(r, true, [last]);
    r.state = need(engine.presence(r.state, last, "online", r.ctx())).state;
    check(r, true);
    r.leave(last);
    check(r, true, [last]);
    r.leave(...r.b.players.slice(0, last).map((p) => p.seat));
    expect(r.b.result?.winner).toBeNull();
    check(r, false);
  });

  it("逐个求桃与恢复全桌暂停，救回回到原窗即开放，计时和快照不被查询改写", () => {
    const r = new Round(lineup("H28"), [[], ["C05"]]);
    exhaust(r);
    check(r, false);
    r.timeout();
    expect(r.window.actor).toBe(1);
    r.restore();
    check(r, false);
    r.act(1, (o) => o.face === "C05");
    expect(r.window.stage).toBe("play");
    expect(need(r.b.players[0]).hp).toBe(1);
    check(r, true);
    r.restore();
    check(r, true);
  });

  it("救援中的蛊惑质疑和再次濒死都禁言，内外层结清后恢复", () => {
    const r = new Round(lineup("H28", "H45"), [["C06", "C06"], ["C05"]]);
    exhaust(r);
    r.pass();
    const peach = need(need(r.b.players[1]).hand.find((c) => c.artId === "C05"));
    r.act(1, (o) => o.key === "bluff:C05", [], [peach.id]);
    expect(r.window.stage).toBe("skill");
    check(r, false);
    r.restore();
    check(r, false);
    for (let i = 2; i < seats; i++) r.pass(i);
    r.act(0, (o) => o.key === "challenge");
    expect(need(r.b.players[0]).hp).toBe(-1);
    check(r, false);
    r.act(0, (o) => o.face === "C06");
    r.restore();
    check(r, false);
    r.act(0, (o) => o.face === "C06");
    expect(r.window.stage).toBe("play");
    check(r, true);
  });

  it("涅槃决策先于首个求桃窗口，全桌已暂停，发动救回后开放", () => {
    const r = new Round(lineup("H15", "H22"), [["C01", "C01", "C01"]]);
    for (let i = 0; i < 3; i++) {
      r.play(0, "C01", [1]);
      r.pass(1);
    }
    expect(r.window.stage).toBe("skill");
    expect(r.menu(1).some((o) => o.skill === "涅槃")).toBe(true);
    check(r, false);
    r.restore();
    check(r, false);
    r.act(1, (o) => o.skill === "涅槃");
    check(r, true);
  });

  it("误杀忠臣弃装备触发枭姬，求救栈未退出时存活者体力均为正仍禁言", () => {
    const r = new Round(lineup("H32", "H07"), [["C22", "C01", "C01", "C01"]]);
    r.play(0, "C22");
    for (let i = 0; i < 3; i++) {
      r.play(0, "C01", [1]);
      r.pass(1);
    }
    for (let i = 0; i < seats; i++) {
      expect(r.window.stage).toBe("rescue");
      r.timeout();
    }
    expect(r.window.stage).toBe("skill");
    expect(r.menu(0).some((o) => o.skill === "枭姬")).toBe(true);
    expect(need(r.b.players[1]).dead).toBe(true);
    expect(r.b.players.every((p) => p.dead || p.hp > 0)).toBe(true);
    check(r, false);
    r.restore();
    check(r, false);
    r.pass();
    check(r, true, [1]);
    r.leave(1);
    r.restore();
    check(r, true, [1]);
  });

  it("主公未救回即终局，房间赛后权限另判，引擎不再授予局中发言权", () => {
    const r = new Round(lineup("H28"));
    exhaust(r);
    for (let i = 0; i < seats; i++) r.timeout();
    expect(r.b.result?.winner).toBe("rebel");
    check(r, false);
    r.restore();
    check(r, false);
  });
});

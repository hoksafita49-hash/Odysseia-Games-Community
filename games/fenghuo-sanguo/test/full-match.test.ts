import { describe, expect, it } from "vitest";
import { checkCards, need } from "../src/board.js";
import { fenghuoVersion, fenghuoEngine as game } from "../src/index.js";
import { Round } from "./round-fixture.js";

// 仅指定 SDK 的洗牌抽值。开局后按合法动作推进，死亡、奖励、离桌与结算全部由引擎给出。
function everyonePass(r: Round) {
  const start = r.b.turn;
  for (let i = 0; i < r.b.seats; i++) {
    const seat = (start + i) % r.b.seats;
    if (need(r.b.players[seat]).dead) continue;
    expect(r.window.stage).toBe("rescue");
    expect(r.window.actor).toBe(seat);
    r.pass(seat);
  }
}

function eliminate(r: Round, seat: number) {
  const hp = need(r.view().players[seat]).hp;
  for (let i = 0; i < hp; i++) {
    r.play(r.b.turn, "C01", [seat]);
    r.pass(seat);
  }
  expect(r.view().players[seat]?.dying).toBe(true);
  expect(r.view().players[seat]?.role).toBe(seat === r.b.lord ? "R01" : null);
  everyonePass(r);
  expect(r.view().players[seat]?.dead).toBe(true);
  expect(r.view().players[seat]?.role).toBeTruthy();
  if (!r.b.result) {
    expect(r.view(seat)).toEqual(r.view());
    r.leave(seat);
    expect(r.view(seat)).toEqual(r.view());
  }
}

function verify(r: Round, winners: number[]) {
  const result = need(game.finish(r.state));
  expect(result.players.filter((p) => p.won).map((p) => p.seat)).toEqual(winners);
  expect(result.players.map((p) => p.hero)).toEqual(r.heroes);
  expect(result.players.filter((p) => p.left).map((p) => p.seat)).toEqual(
    r.b.players.filter((p) => p.left).map((p) => p.seat),
  );
  const end = game.snapshot(r.state);
  r.restore();
  checkCards(r.b);
  expect(r.b.processing).toEqual([]);
  expect(game.finish(r.state)).toEqual(result);
  expect(game.timer(r.state)).toBeNull();
  expect(game.leave(r.state, [0], r.ctx())).toBeNull();
  expect(game.timeout(r.state, { generation: r.b.version, deadline: r.now }, r.ctx())).toBeNull();
  expect(game.snapshot(r.state)).toEqual(end);
  // 新局从选将开始。即使窗口版本相同，也不能使用上一局的命令。
  const opening = game.init(
    { seats: r.b.seats, gameId: "rematch", ruleVersion: fenghuoVersion },
    r.ctx(),
  ).state;
  const seat = opening.board.lord;
  const choice = need(game.project(opening, seat).self?.actions[0]);
  const stale = {
    gameId: r.b.gameId,
    seat,
    actionId: "opening-choice",
    expectedVersion: opening.board.version,
    action: r.action(choice),
  };
  expect(game.reduce(opening, stale, r.ctx())).toBeNull();
  const current = { ...stale, gameId: opening.board.gameId };
  expect(game.reduce(opening, current, r.ctx())?.state.window?.stage).toBe("choose");
  expect(game.finish(opening)).toBeNull();
  expect(
    opening.board.players.every((p) => !p.dead && !p.left && !p.hand.length && !p.spent.length),
  ).toBe(true);
  expect(opening.board.pile).toHaveLength(160);
  expect(opening.window?.stage).toBe("lord");
}

describe.each([5, 8])("%i 席从选将到原席位结算", (seats) => {
  it("主公连续出杀，击杀反贼摸三张，最后一名敌人死亡后停止", () => {
    const heroes = ["H15", "H14", "H07", "H16", "H19", "H17", "H39", "H29"].slice(0, seats);
    const r = new Round(heroes, [["C32", "C01", "C01", "C01"]], Array(14).fill("C01"));
    r.play(0, "C32");
    for (const seat of seats === 5 ? [2, 3] : [2, 3, 6, 7]) {
      const before = need(r.view(0).self).hand.length;
      eliminate(r, seat);
      r.restore();
      expect(r.view(0).self?.hand).toHaveLength(before);
    }
    eliminate(r, 4);
    expect(r.b.result?.winner).toBe("lord");
    verify(r, seats === 5 ? [0, 1] : [0, 1, 5]);
  });

  it("主公失去最后一点体力，末席放弃救援后所有反贼同时获胜", () => {
    const r = new Round(["H28", "H14", "H07", "H16", "H19", "H17", "H39", "H29"].slice(0, seats));
    for (let i = 0; i < 5; i++) r.act(0, (o) => o.skill === "苦肉");
    r.restore();
    everyonePass(r);
    expect(r.b.result?.winner).toBe("rebel");
    verify(r, seats === 5 ? [2, 3] : [2, 3, 6, 7]);
  });

  it("群体锦囊逐席响应，内奸在其余角色先阵亡离桌后击杀主公而独胜", () => {
    const heroes = ["H28", "H07", "H16", "H19", "H15", "H32", "H39", "H29"].slice(0, seats);
    const r = new Round(
      heroes,
      [["C15"], [], [], [], ["C32", "C01", "C01", "C01"]],
      [...Array(16).fill("C04"), ...Array(14).fill("C01")],
    );
    r.play(0, "C15");
    for (let target = 1; target < seats; target++) {
      expect(r.window.stage).toBe("counter");
      r.timeout();
      r.pass(target);
    }
    for (let i = 0; i < 4; i++) r.act(0, (o) => o.skill === "苦肉");
    for (let i = 0; i < 20 && r.b.turn !== 4; i++) r.timeout();
    expect(r.b.turn).toBe(4);
    expect(r.view(4).self?.role).toBe("R04");
    r.play(4, "C32");
    for (const seat of seats === 5 ? [2, 3, 1] : [2, 3, 6, 7, 1, 5]) eliminate(r, seat);
    r.restore();
    expect(r.view().players.filter((p) => p.left)).toHaveLength(seats - 2);
    eliminate(r, 0);
    expect(r.b.result?.winner).toBe("spy");
    verify(r, [4]);
  });
});

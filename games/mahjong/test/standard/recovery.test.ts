import assert from "node:assert/strict";
import { standardEngine as engine, type Seat, type StandardState, seats } from "@odysseia/mahjong";
import { expect, it } from "vitest";
import { B, C, clock, discard, fixture, play, restore, send, tick } from "./fixture.js";

// 被副露取走的弃牌只算引用。抢杠终局的第四张脱离原手，双响仍然只有一个实体。
function checkTiles(state: StandardState) {
  const { hands, river, phase, wall } = state.table;
  const pool = [...wall];
  for (const { tile, takenBy } of river) {
    if (takenBy === null) pool.push(tile);
    else assert.ok(hands[takenBy].melds.some((m) => m.tiles.includes(tile)));
  }
  if (phase.kind === "end" && phase.robbed !== null) pool.push(phase.robbed);
  for (const seat of seats) {
    const hand = hands[seat];
    const extra =
      (phase.kind === "turn" && phase.seat === seat) ||
      (phase.kind === "response" && phase.window.kind === "rob" && phase.window.source === seat);
    // 这些场景均以弃牌、抢杠或荒牌收尾，没有自摸保留的第十四张。
    assert.equal(hand.concealed.length, 13 + Number(extra) - hand.melds.length * 3);
    pool.push(...hand.concealed, ...hand.melds.flatMap((m) => m.tiles));
  }
  assert.deepEqual(
    pool.sort((a, b) => a - b),
    Array.from({ length: 136 }, (_, i) => i),
  );
  return state;
}

function recover(state: StandardState) {
  const replay = restore(state);
  assert.deepEqual(replay, state);
  assert.deepEqual(engine.timer(replay), engine.timer(state));
  const publicView = engine.project(state, null);
  assert.equal(publicView.mine, null);
  assert.equal(publicView.wallCount, state.table.wall.length);
  assert.equal(publicView.river.length, state.table.river.length);
  assert.deepEqual(engine.project(replay, null), publicView);
  for (const seat of seats) {
    const view = engine.project(state, seat);
    assert.deepEqual(engine.project(replay, seat), view);
    assert.deepEqual({ ...view, mine: null }, publicView);
    assert.equal(publicView.players[seat].count, state.table.hands[seat].concealed.length);
    if (publicView.result) assert.equal(view.mine, null);
    else assert.deepEqual(view.mine?.hand, state.table.hands[seat]);
  }
  return checkTiles(replay);
}

// 只从本人投影取命令和公开版本。每次锁定后先恢复，再让后续席继续使用同一窗号。
function lock(
  state: StandardState,
  seat: Seat,
  kind: "chi" | "pong" | "openKong" | "win" | "pass",
) {
  const before = engine.project(state, seat);
  const action = before.mine?.actions.find((a) => a.kind === "respond" && a.choice.kind === kind);
  assert.ok(action?.kind === "respond");
  const command = {
    gameId: before.gameId,
    seat,
    action,
    expectedVersion: before.version,
    actionId: `窗${before.version}席${seat}`,
  };
  const now = state.now + 1;
  const accepted = engine.reduce(state, command, clock(now));
  assert.ok(accepted);
  const reloaded = recover(accepted.state);
  assert.deepEqual(engine.project(reloaded, null), engine.project(state, null));
  for (const other of seats) {
    if (other !== seat)
      assert.deepEqual(engine.project(reloaded, other), engine.project(state, other));
  }
  assert.deepEqual(engine.project(reloaded, seat).mine, {
    ...before.mine,
    locked: action.choice,
    actions: [],
  });
  assert.equal(engine.reduce(reloaded, command, clock(now)), null);
  assert.equal(send(reloaded, seat, { kind: "respond", choice: { kind: "pass" } }), null);
  return reloaded;
}

function close(state: StandardState) {
  const timer = engine.timer(state);
  assert.ok(timer);
  assert.equal(engine.timeout(state, timer, clock(timer.deadline - 1)), null);
  const result = recover(tick(state));
  assert.equal(engine.timeout(result, timer, clock(timer.deadline)), null);
  return result;
}

const orders = [
  [1, 2, 3],
  [1, 3, 2],
  [2, 1, 3],
  [2, 3, 1],
  [3, 1, 2],
  [3, 2, 1],
] as const;

it.each(["win", "openKong", "pong", "chi"] as const)(
  "三席全部六种抵达顺序在恢复后均裁为 %s",
  (winner) => {
    const start = fixture([[2], [0, 1], [2, 2, 2], B]);
    const window = checkTiles(discard(start, 0, 2));
    const second = winner === "chi" ? "pass" : winner === "pong" ? "pong" : "openKong";
    const choices = { 1: "chi", 2: second, 3: winner === "win" ? "win" : "pass" } as const;
    let first: StandardState["table"] | undefined;
    for (const order of orders) {
      let pending = window;
      for (const seat of order) pending = lock(pending, seat, choices[seat]);
      const done = close(pending);
      const { hands, wall, river, phase } = done.table;
      first ??= done.table;
      assert.deepEqual(done.table, first);
      const owner = winner === "win" ? null : winner === "chi" ? 1 : 2;
      for (const seat of seats)
        if (seat !== owner) assert.deepEqual(hands[seat], window.table.hands[seat]);
      expect(river[0]?.takenBy).toBe(owner);
      if (owner === null) {
        expect(engine.finish(done)?.theory.numerators).toEqual([-1, 0, 0, 1]);
      } else {
        const response = engine.project(pending, owner).mine?.locked;
        assert.ok(response && "tiles" in response);
        const offered = river[0];
        assert.ok(offered);
        expect(hands[owner].melds).toEqual([
          { kind: winner, tiles: [...response.tiles, offered.tile] },
        ]);
        const kept = window.table.hands[owner].concealed.filter((t) => !response.tiles.includes(t));
        if (winner === "openKong") {
          const tail = start.table.wall.at(-1);
          assert.ok(tail !== undefined);
          kept.push(tail);
        }
        expect(hands[owner].concealed).toEqual(kept);
        expect(phase).toMatchObject({
          kind: "turn",
          seat: owner,
          drawn: winner === "openKong" ? start.table.wall.at(-1) : null,
        });
      }
      assert.deepEqual(
        wall,
        winner === "openKong" ? start.table.wall.slice(0, -1) : start.table.wall,
      );
    }
  },
);

function advanceDraws(state: StandardState, count: number) {
  let current = state;
  for (let i = 0; i < count; i++) {
    const discarded = checkTiles(tick(current));
    current = checkTiles(tick(discarded));
  }
  return current;
}

// 第 78 次摸牌由 2 席摸到 3 万。1 席碰后另打东，四次摸牌后拿到第四张 3 万。
// 0、3 席同时听 3/6 万，墙尾只留一张 6 万。所有步骤从完整牌墙走公开引擎接口。
function lastKong() {
  let s = checkTiles(fixture([C, [2, 2, 27], [], B], { 130: 2, 134: 2, 135: 5 }));
  s = advanceDraws(s, 78);
  const offered = checkTiles(tick(s));
  const claimed = close(lock(offered, 1, "pong"));
  s = checkTiles(tick(checkTiles(discard(claimed, 1, 27))));
  s = advanceDraws(s, 3);
  assert.equal(s.table.wall.length, 1);
  const action = engine.project(s, 1).mine?.actions.find((a) => a.kind === "addedKong");
  assert.ok(action);
  const w = recover(play(s, 1, action));
  expect(engine.project(w, null).phase).toEqual({ kind: "rob", seat: 1, face: 2 });
  return w;
}

it("墙余一张时抢补杠双响，保留原碰，不摸尾、不计河底", () => {
  const w = lastKong();
  const pending = lock(lock(lock(w, 3, "win"), 2, "pass"), 0, "win");
  const done = close(pending);
  const { phase, hands, wall } = done.table;
  assert.deepEqual(wall, w.table.wall);
  assert.deepEqual(hands[1].melds, w.table.hands[1].melds);
  expect(phase).toMatchObject({ kind: "end", robbed: w.log.seed.wall[134] });
  expect(engine.finish(done)?.theory).toMatchObject({
    numerators: [8, -10, 0, 2],
    wins: [
      { seat: 0, source: "rob", last: false, total: 3 },
      { seat: 3, source: "rob", last: false, total: 1 },
    ],
  });
});

it("放过抢杠后补尽牌墙，末弃仍可双响叠杠上炮与河底，全过才荒牌", () => {
  const w = lastKong();
  const supplemented = close(lock(lock(lock(w, 0, "pass"), 3, "pass"), 2, "pass"));
  expect(supplemented.table.wall).toEqual([]);
  expect(supplemented.table.hands[1].melds[0]?.kind).toBe("addedKong");
  expect(engine.project(supplemented, 1).mine?.drawn).toBe(w.table.wall[0]);
  const last = recover(tick(supplemented));
  expect(last.table.river.at(-1)?.tile).toBe(w.table.wall[0]);
  const timer = engine.timer(w);
  assert.ok(timer);
  expect(engine.timeout(last, timer, clock(last.now))).toBeNull();
  for (const seat of [0, 2, 3] as const) {
    const actions = engine.project(last, seat).mine?.actions;
    assert.ok(actions?.length);
    assert.ok(
      actions.every((a) => a.kind === "respond" && ["win", "pass"].includes(a.choice.kind)),
    );
  }
  const win = close(lock(lock(last, 3, "win"), 0, "win"));
  expect(engine.finish(win)?.theory).toMatchObject({
    numerators: [16, -20, 0, 4],
    wins: [
      { seat: 0, source: "kongDiscard", last: true, fan: { 杠上炮: 1, 河底: 1, 清一色: 2 } },
      { seat: 3, source: "kongDiscard", last: true, fan: { 杠上炮: 1, 河底: 1 } },
    ],
  });
  const draw = close(lock(lock(lock(last, 2, "pass"), 0, "pass"), 3, "pass"));
  expect(engine.finish(draw)).toMatchObject({
    reason: "draw",
    winners: [],
    theory: { numerators: [0, 0, 0, 0], transfers: [] },
  });
  assert.deepEqual(win.table.hands, draw.table.hands);
  assert.deepEqual(win.table.river, draw.table.river);
});

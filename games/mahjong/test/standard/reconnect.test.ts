import assert from "node:assert/strict";
import { standardEngine as engine, type StandardState } from "@odysseia/mahjong";
import { it } from "vitest";
import { B, C, clock, discard, fixture, play, respond, restore, send, tick } from "./fixture.js";

function reconnect(state: StandardState) {
  const resumed = restore(state);
  assert.deepEqual(engine.timer(resumed), engine.timer(state));
  for (const viewer of [null, 0, 1, 2, 3] as const) {
    assert.deepEqual(engine.project(resumed, viewer), engine.project(state, viewer));
  }
  return resumed;
}

it("碰牌回执丢失后保留所选实体，补杠到双抢只公开相同牌面", () => {
  // 庄弃 8，席 1 已有 9、10、11。两条路径只改变碰牌组合，第四张不靠后续摸入。
  const open = discard(fixture([[2], [2, 2, 2, 27], B, C]), 0, 2);
  const before = engine.project(open, 1);
  function branch(pair: readonly number[], kept: number, other: readonly number[]) {
    const trace: StandardState[] = [];
    function record(state: StandardState) {
      trace.push(state);
      return state;
    }
    const choice = { kind: "pong", tiles: pair } as const;
    const command = {
      gameId: before.gameId,
      expectedVersion: before.version,
      seat: 1 as const,
      actionId: "首次碰牌",
      action: { kind: "respond", choice } as const,
    };
    assert.ok(
      before.mine?.actions.some(
        (a) =>
          a.kind === "respond" &&
          a.choice.kind === "pong" &&
          a.choice.tiles[0] === pair[0] &&
          a.choice.tiles[1] === pair[1],
      ),
    );
    const accepted = engine.reduce(open, command, clock(2));
    assert.ok(accepted);
    // 已受理但未收到回执。短断线不调用 leave，也不能凭同一窗号换组。
    const locked = record(reconnect(accepted.state));
    const owner = engine.project(locked, 1);
    assert.equal(owner.version, before.version);
    assert.deepEqual(owner.mine, { ...before.mine, locked: choice, actions: [] });
    assert.equal(engine.reduce(locked, command, clock(3)), null);
    assert.equal(
      send(locked, 1, { kind: "respond", choice: { kind: "pong", tiles: other } }),
      null,
    );
    for (const viewer of [null, 0, 2, 3] as const)
      assert.deepEqual(engine.project(locked, viewer), engine.project(open, viewer));

    const claimed = record(tick(locked));
    const hand = engine.project(claimed, 1).mine?.hand;
    assert.deepEqual(hand?.melds, [{ kind: "pong", tiles: [...pair, 8] }]);
    assert.deepEqual(
      hand?.concealed,
      before.mine?.hand.concealed.filter((t) => !pair.includes(t)),
    );

    let s = record(discard(claimed, 1, 27));
    s = record(tick(s));
    for (let i = 0; i < 3; i++) {
      s = record(tick(s));
      s = record(tick(s));
    }
    const turn = reconnect(s);
    const add = { kind: "addedKong", tile: kept } as const;
    const actions = engine.project(turn, 1).mine?.actions;
    assert.deepEqual(
      actions?.filter((a) => a.kind === "addedKong"),
      [add],
    );
    for (const tile of pair) assert.equal(send(turn, 1, { kind: "addedKong", tile }), null);

    const rob = record(play(turn, 1, add));
    const spectator = engine.project(rob, null);
    assert.equal(spectator.mine, null);
    assert.deepEqual(spectator.phase, { kind: "rob", seat: 1, face: 2 });
    assert.deepEqual(spectator.players[1].melds, [{ kind: "pong", faces: [2, 2, 2] }]);
    assert.ok(engine.project(rob, 1).mine?.hand.concealed.includes(kept));
    const first = record(reconnect(respond(rob, 3, "win")));
    assert.deepEqual(engine.project(first, 3).mine?.locked, { kind: "win" });
    assert.deepEqual(engine.project(first, 2), engine.project(rob, 2));
    const both = record(respond(first, 2, "win"));
    for (const pending of [first, both]) assert.deepEqual(engine.project(pending, null), spectator);

    const done = record(reconnect(tick(both)));
    const end = engine.project(done, null);
    assert.ok(done.table.phase.kind === "end");
    assert.equal(done.table.phase.robbed, kept);
    assert.deepEqual(done.table.hands[1].melds, hand?.melds);
    assert.equal(end.mine, null);
    assert.deepEqual(end.result?.winners, [2, 3]);
    const theory = end.result?.theory;
    assert.ok(theory && "sourceSeat" in theory);
    assert.equal(theory.sourceSeat, 1);
    assert.equal(theory.face, 2);
    assert.deepEqual(
      theory.wins.map((w) => w.source),
      ["rob", "rob"],
    );
    assert.equal(end.wallCount, spectator.wallCount);
    assert.deepEqual(end.players[1].melds, spectator.players[1].melds);
    assert.deepEqual(engine.project(done, 1), end);
    return trace;
  }

  const left = [9, 10];
  const right = [10, 11];
  const a = branch(left, 11, right);
  const b = branch(right, 9, left);
  assert.equal(a.length, b.length);
  for (const [i, state] of a.entries()) {
    const alternate = b[i];
    assert.ok(alternate);
    for (const viewer of [null, 0, 2, 3] as const) {
      assert.deepEqual(engine.project(state, viewer), engine.project(alternate, viewer));
    }
  }
});

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { d1Fixture } from "./check-entries.mjs";
import { d1, harness } from "./check-support.mjs";

const D = d1Fixture();
const e = d1.doudizhuEngine;
const x = await import("@odysseia/xiangqi");
for (const first of [1, 0])
  test("象棋同刻认输先受理席 " + first, async () => {
    const h = harness({ game: "x1", count: 2 }, x),
      gameId = randomUUID();
    const s = x.xiangqi.init(
      { gameId, ruleVersion: "X1", clock: "standard" },
      { now: 0, random: () => 1 },
    ).state;
    const r = h.seed(s, 0),
      api = await h.open();
    for (const p of r.members) await api.presence(p.id, true);
    let last;
    const save = h.db.save;
    h.db.save = async (change) => {
      last = change;
      await save(change);
    };
    const replies = await Promise.all(
      [first, 1 - first].map((seat) =>
        api.command(
          r.members[seat],
          { type: "leave", roomId: r.id, gameId, actionId: randomUUID() },
          () => true,
        ),
      ),
    );
    assert(replies.every((reply) => reply.ok && reply.room === null));
    assert.equal(last.receipts.length, 2);
    const result = x.xiangqi.finish(x.xiangqi.restore(last.record.snapshot.snapshot));
    assert.equal(result.winner, 1 - first);
    await api.pause();
  });
for (const reverse of [false, true])
  for (const mode of ["主动", "到期", "行动截止", "末手"]) {
    test("地主农民同刻离席 " + mode + " 反序=" + reverse, async () => {
      const gameId = randomUUID();
      let s = D.fixture("345678899TTJJJQQQKKK", "", "", 0, {
        gameId,
        mode: "free",
        ruleVersion: "D1-R0.3",
        clock: "standard",
      });
      s = D.tick(D.act(D.doubleWindow(s, true), 1, { type: "double", yes: true }));
      for (const cards of ["34567", "8899TT", "JJJQQQ"]) s = D.leadAgain(s, cards);
      const h = harness({ game: "d1", count: 3 }, d1);
      const r = h.seed(s, 8000),
        [lord, farmer, other] = r.members;
      const at = mode === "行动截止" ? e.timer(s).deadline : 8001;
      if (mode === "到期") farmer.until = at;
      const api = await h.open();
      for (const p of r.members)
        if (mode !== "到期" || p !== farmer) await api.presence(p.id, true);
      h.set(at);
      const exit = () => ({ type: "leave", gameId, roomId: r.id, actionId: randomUUID() });
      const a =
        mode === "末手"
          ? {
              ...exit(),
              type: "act",
              expectedVersion: s.board.version,
              action: { type: "play", cards: s.board.hands[0] },
            }
          : exit();
      const b = exit();
      const run = [
        () => api.command(lord, a, () => true),
        () => (mode === "到期" ? api.pulse() : api.command(farmer, b, () => true)),
      ];
      const replies = await Promise.all((reverse ? run.reverse() : run).map((f) => f()));
      for (const reply of replies) if (reply) assert(reply.ok);
      const snapshot = h.rows.get(r.id).snapshot.snapshot;
      const result = e.finish(e.restore(snapshot));
      assert.equal(snapshot.stateVersion, e.snapshot(s).stateVersion + 1);
      if (mode === "末手") {
        assert.equal(result.spring, "spring");
        assert.deepEqual(snapshot.data.steps.at(-1).leaving, [1]);
      } else {
        assert.deepEqual(result.leaving, [0, 1]);
        assert.equal(api.view(lord.id), null);
      }
      assert.equal(api.view(farmer.id), null);
      assert.equal(api.view(other.id).phase, "finished");
      assert((await api.command(lord, a, () => true)).ok);
      if (mode !== "到期") assert((await api.command(farmer, b, () => true)).ok);
      assert.deepEqual(h.rows.get(r.id).snapshot.snapshot, snapshot);
      await api.pause();
    });
  }

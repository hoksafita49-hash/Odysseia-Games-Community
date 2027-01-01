import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { d1Fixture, m1Fixture } from "./check-entries.mjs";
import { d1, harness, mj } from "./check-support.mjs";

const D = d1Fixture();
const M = m1Fixture();
for (const game of ["d1", "m1"])
  test(game + " 暗窗房主退出不改变他席整帧", async () => {
    const gameId = randomUUID(),
      d = game === "d1";
    const state = d
      ? D.doubleWindow(
          D.fixture("345678899TTJJJQQQKKK", "", "", 0, {
            gameId,
            mode: "free",
            ruleVersion: "D1-R0.3",
            clock: "standard",
          }),
        )
      : M.discard(M.fixture([[2], M.B, M.C, [2, 2]], {}, { gameId, mode: "free" }), 0, 2);
    const h = harness({ game, count: d ? 3 : 4 }, d ? d1 : mj);
    const e = d ? d1.doudizhuEngine : mj.standardEngine;
    const deadline = e.timer(state).deadline;
    const r = h.seed(state, deadline - 2),
      api = await h.open();
    for (const p of r.members) await api.presence(p.id, true);
    const [owner, ...rest] = r.members;
    const frames = () => rest.map((p) => api.view(p.id));
    const before = frames(),
      notified = [];
    api.onChange = (ids) => notified.push(...ids);
    const reply = await api.command(
      owner,
      { type: "leave", roomId: r.id, gameId, actionId: randomUUID() },
      () => true,
    );
    assert(reply.ok && reply.room === null);
    assert.deepEqual(notified, [owner.id]);
    assert.deepEqual(frames(), before);
    h.set(deadline);
    await api.pulse();
    for (const p of rest) {
      assert(notified.includes(p.id));
      assert(api.view(p.id).version > before[0].version);
      assert.equal(api.view(p.id).members.length, rest.length);
    }
    await api.pause();
  });

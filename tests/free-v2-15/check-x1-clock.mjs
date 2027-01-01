import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { harness } from "./check-support.mjs";

const x = await import("@odysseia/xiangqi");
const plan = { game: "x1", count: 2 };
for (const mode of ["black", "both", "restart", "resign"]) {
  const h = harness(plan, x);
  const gameId = randomUUID();
  // 红在 1 号，保证胜负不依赖名单次序。
  const s = x.xiangqi.init(
    { gameId, ruleVersion: "X1", clock: "standard" },
    { now: 0, random: () => 1 },
  ).state;
  const deadline = x.xiangqi.timer(s).deadline;
  const room = h.seed(s, 0);
  const [black, red] = room.members;
  let service = await h.open();
  for (const p of [red, black]) await service.presence(p.id, true);
  let shift = 0;
  if (mode === "restart") {
    await service.pause();
    shift = 130000;
    h.set(shift);
    service = await h.open();
  } else {
    await service.presence(black.id, false);
    if (mode === "both") await service.presence(red.id, false);
  }
  h.set(shift + 60001);
  await service.pulse();
  const v = service.view(red.id);
  assert.equal(v?.phase, "playing", "象棋不因掉线 60 秒弃权");
  assert.equal(v.members[0].online, false);
  assert.equal(v.members[0].reconnectUntil, null);
  assert.equal(v.frame.view.clocks.red, deadline - 60001);
  if (mode === "black" || mode === "resign") {
    await service.presence(black.id, true);
    assert.equal(service.view(black.id).self, 0);
  }
  if (mode === "resign") {
    const reply = await service.command(
      black,
      { type: "leave", roomId: room.id, gameId, actionId: randomUUID() },
      () => true,
    );
    assert(reply.ok && !reply.room);
  } else {
    h.set(shift + deadline - 1);
    await service.pulse();
    assert.equal(service.view(red.id).phase, "playing");
    h.set(shift + deadline);
    await service.pulse();
  }
  const end = x.xiangqi.finish(x.xiangqi.restore(h.rows.get(room.id).snapshot.snapshot));
  assert.equal(end.reason, mode === "resign" ? "resign" : "timeout");
  assert.equal(end.winner, mode === "resign" ? 1 : 0);
  console.log(mode, "象棋原席、棋钟和胜负通过");
}

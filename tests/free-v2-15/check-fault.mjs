import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { d1, harness, slots } from "./check-support.mjs";

for (const mode of ["receipt", "before", "after", "pause-before", "pause-after"]) {
  const h = harness({ game: "d1", count: 3 }, d1);
  const service = await h.open();
  const [a, b] = slots(2);
  const create = () => ({
    type: "create",
    game: "d1",
    mode: "free",
    preset: "standard",
    actionId: randomUUID(),
  });
  const send = (player, input) => service.command(player, input, () => true);
  const ra = (await send(a, create())).room;
  const rb = (await send(b, create())).room;
  const save = h.db.save,
    receipt = h.db.receipt;
  let thrown = false;
  function fault() {
    thrown = true;
    throw Error("合成原始异常");
  }
  h.db.receipt = async (id, ...args) => {
    if (!thrown && mode === "receipt" && id === a.id) fault();
    return receipt(id, ...args);
  };
  h.db.save = async (change) => {
    const fire =
      !thrown &&
      change.record.id === ra.roomId &&
      (mode.startsWith("pause") ? change.event.kind === "pause" : mode !== "receipt");
    if (fire && mode.endsWith("before")) fault();
    await save(change);
    if (fire) fault();
  };
  if (!mode.startsWith("pause")) {
    const c = {
      type: "ready",
      roomId: ra.roomId,
      gameId: null,
      readyEpoch: ra.readyEpoch,
      actionId: randomUUID(),
      ready: true,
    };
    const result = await send(a, c).catch(() => ({ ok: false }));
    assert(!result.ok);
    assert.equal(service.publishableView(a.id), undefined);
    assert((await send(b, { type: "sync" })).ok);
    assert((await send(b, { ...c, roomId: rb.roomId, readyEpoch: rb.readyEpoch })).ok);
    assert.equal(service.view(b.id).members[0].ready, true);
    assert(!(await send(a, create()).catch(() => ({ ok: false }))).ok);
  }
  await assert.rejects(service.pause(), (err) => !err.message.includes("合成原始异常"));
  assert(thrown);
  assert.notEqual(h.rows.get(rb.roomId).snapshot.pause, null);
  const resumed = await h.open();
  await resumed.presence(b.id, true);
  assert.equal(resumed.view(b.id).roomId, rb.roomId);
  if (mode !== "pause-after") assert.equal(resumed.publishableView(a.id), undefined);
  else assert.equal(resumed.view(a.id).roomId, ra.roomId);
  console.log(mode, "健康房独立恢复通过");
}

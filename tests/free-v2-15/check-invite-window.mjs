import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { harness, mj, slots } from "./check-support.mjs";

const game = "m2",
  count = 4;
async function setup() {
  const h = harness(
    {
      game,
      count,
      input: (gameId) => ({ gameId, mode: "free", ruleVersion: "M2-R0.3", timing: "standard" }),
    },
    mj,
  );
  const service = await h.open();
  const players = slots(4);
  const send = (p, c) => service.command(p, { ...c, actionId: randomUUID() }, () => true);
  const open = async (p) => {
    const { room } = await send(p, { type: "create", game, mode: "free", preset: "standard" });
    return createHash("sha256").update(room.locator).digest("hex");
  };
  return { h, service, players, send, open };
}
for (const delta of [-1, 0, 1]) {
  const {
    h,
    service,
    players: [a, b],
    open,
  } = await setup();
  await open(a);
  const digest = await open(b);
  await service.presence(a.id, false);
  h.set(120000 + delta);
  const accepted = await service.joinDigest(a, digest);
  assert.equal(accepted, delta >= 0, "旧等待房过期后才能接受新邀请");
  assert.equal(service.view(a.id).roomId === service.view(b.id).roomId, delta >= 0);
  const owners = [...h.rows.values()].flatMap((r) => r.snapshot.members.map((p) => p.id));
  assert.equal(owners.filter((id) => id === a.id).length, 1);
}
{
  const { h, service, players, send, open } = await setup();
  const digest = await open(players[0]);
  for (const p of players.slice(1)) {
    assert(await service.joinDigest(p, digest));
    await service.presence(p.id, true);
  }
  const view = (i) => service.view(players[i].id);
  for (const p of players)
    assert(
      (
        await send(p, {
          type: "ready",
          roomId: view(0).roomId,
          gameId: null,
          ready: true,
          readyEpoch: view(0).readyEpoch,
        })
      ).ok,
    );
  const before = view(1);
  assert.equal(before.frame.view.stage, "exchange");
  const notified = [];
  service.onChange = (ids) => notified.push(...ids);
  const { gameId, roomId } = before;
  assert((await send(players[0], { type: "leave", gameId, roomId })).ok);
  assert.equal(view(0), null);
  assert.deepEqual(view(1), before, "固定换牌窗不能从房间层得知他席退出");
  assert.deepEqual(notified, [players[0].id]);
  h.set(20000);
  await service.pulse();
  assert.equal(view(1).members.length, 3);
  assert.equal(view(1).host, 1);
  assert.equal(view(1).frame.view.stage, "declare");
  assert(notified.includes(players[1].id));
}
console.log("旧房占席边界和 M2 固定窗离席隔离通过");

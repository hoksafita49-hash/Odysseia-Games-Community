import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { d1, harness, slots, web } from "./check-support.mjs";

const game = "d1";
const h = harness({ game, count: 3 }, d1);
let service = await h.open();
const players = slots(3);
const send = (p, cmd) => service.command(p, cmd, () => true);
const create = await send(players[0], {
  type: "create",
  game,
  mode: "free",
  preset: "standard",
  actionId: randomUUID(),
});
const digest = createHash("sha256").update(create.room.locator).digest("hex");
const roomId = create.room.roomId;
for (const player of players.slice(1)) {
  assert(await service.joinDigest(player, digest));
  await service.presence(player.id, true);
}
const view = (p) => service.view(p.id);
for (const p of players) {
  assert(
    (
      await send(p, {
        type: "ready",
        ready: true,
        roomId,
        gameId: null,
        actionId: randomUUID(),
        readyEpoch: view(p).readyEpoch,
      })
    ).ok,
  );
}
await h.peer(service);
const { gameId } = view(players[0]);
const first = view(players[0]).frame.view.actor;
const owner = players[first];
const action = (p, action) =>
  send(p, {
    type: "act",
    roomId,
    gameId,
    action,
    actionId: randomUUID(),
    expectedVersion: view(p).stateVersion,
  });
for (let i = 0; i < 3; ++i) {
  h.set((i + 1) * 1000);
  assert((await action(players[(first + i) % 3], { type: i ? "rob" : "call", yes: !i })).ok);
}
h.set(4000);
assert((await action(owner, { type: "double", yes: true })).ok);
for (const [i, at] of [
  [1, 5000],
  [2, 8000],
]) {
  h.set(at);
  assert(
    (
      await send(players[(first + i) % 3], {
        type: "leave",
        roomId,
        gameId,
        actionId: randomUUID(),
      })
    ).ok,
  );
}
h.set(11000);
await service.pulse();
const frozen = view(owner);
assert.equal(frozen.frame.view.phase, "review");
assert.equal(frozen.frame.view.self, null);
assert.equal(frozen.frame.view.viewerSeat, undefined);
assert(web.matchesRoom(frozen, frozen.epoch), "待裁原席应可显示公开投影");
assert.equal(
  web.playFree(frozen, frozen.epoch, {
    game,
    gameId,
    expectedVersion: frozen.stateVersion,
    action: { type: "pass" },
  }),
  null,
);
assert.equal((await action(owner, { type: "pass" })).ok, false);
assert.equal(
  web.matchesRoom(
    {
      ...frozen,
      frame: {
        ...frozen.frame,
        view: {
          ...frozen.frame.view,
          self: { seat: first, hand: [2], choice: null },
        },
      },
    },
    frozen.epoch,
  ),
  false,
);
await service.presence(owner.id, false);
h.set(71001);
await service.pulse();
await h.sync(service);
await service.pause();
h.set(180000);
service = await h.open();
await service.presence(h.other.id, true);
await service.presence(owner.id, true);
await h.sync(service);
assert(web.matchesRoom(view(owner), view(owner).epoch));
assert.equal(view(owner).stateVersion, frozen.stateVersion);
assert.equal(view(owner).phase, "playing");
console.log("真实 D1 分时离席、待裁公开原席、掉线到期、另一房同步和停启通过");

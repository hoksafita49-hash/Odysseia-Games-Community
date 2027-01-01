import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import * as d1 from "@odysseia/doudizhu";
import * as mj from "@odysseia/mahjong";
import * as x1 from "@odysseia/xiangqi";
import { launchPort } from "../four/launch-port.mjs";
import { launchCollection } from "../four/launch-rooms.mjs";
import { partyRoutes } from "../four/party.mjs";

const routes = partyRoutes();
for (const [game, api, count, ruleVersion, options] of [
  ["x1", x1, 2, "X1", { clock: "standard" }],
  ["d1", d1, 3, "D1-R0.3", { mode: "free", clock: "standard" }],
  ["m1", mj, 4, "M1-R0.3", { mode: "free", timing: "standard" }],
  ["m2", mj, 4, "M2-R0.3", { mode: "free", timing: "standard" }],
]) {
  const plan = { game, count, input: (gameId) => ({ gameId, ruleVersion, ...options }) };
  routes.push({ plan, port: launchPort(plan, api) });
}

async function open(game, random = (n) => (game === "fog" ? 0 : Math.floor(n / 2))) {
  const { port, plan } = routes.find((r) => r.plan.game === game);
  const n = game === "fuse" ? 3 : plan.count;
  const players = Array.from({ length: n }, () => ({ id: randomUUID(), displayName: "合成私名" }));
  let writes = 0;
  const adapter = { ...port, init: (id, ctx, size) => port.init(id, { ...ctx, random }, size) };
  const host = launchCollection([{ plan, port: adapter }])(
    { load: async () => [], receipt: async () => null, save: async () => void writes++ },
    () => 0,
    async () => true,
  );
  await host.start();
  const send = async (i, input) => {
    const result = await host.command(players[i], { actionId: randomUUID(), ...input }, () => true);
    assert.equal(result.ok, true, result.code);
    return result.room;
  };
  const { roomId, locator } = await send(0, {
    type: "create",
    game,
    mode: "free",
    preset: "standard",
  });
  const watch = (seatActions = true) => host.spectatorView(roomId, seatActions);
  assert.equal(watch(), null);
  assert.equal(host.spectatorView(locator), null);
  for (const p of players.slice(1)) {
    assert(await host.joinDigest(p, createHash("sha256").update(locator).digest("hex")));
    await host.presence(p.id, true);
  }
  const room = (i) => host.view(players[i].id);
  for (let i = 0; i < n; i++)
    await send(i, {
      type: "ready",
      roomId,
      gameId: null,
      readyEpoch: room(i).readyEpoch,
      ready: true,
    });
  const { gameId } = room(0);
  const player = (i) => room(i).frame.view;
  const act = (i, action) =>
    send(i, { type: "act", roomId, gameId, expectedVersion: room(i).stateVersion, action });
  function read(seatActions = true) {
    const before = writes;
    const publicRoom = watch(seatActions);
    assert.equal(writes, before);
    assert.equal(publicRoom.self, null);
    assert.equal(publicRoom.game, game);
    const text = JSON.stringify(publicRoom);
    for (const secret of [roomId, gameId, locator, "合成私名", ...players.map((p) => p.id)])
      assert(!text.includes(secret));
    assert.doesNotMatch(
      text,
      /"(?:roomId|gameId|id|locator|readyEpoch|host|offers|actionId|epoch|avatar|members|reconnectUntil)":/,
    );
    assert.doesNotMatch(
      text,
      /"(?:allowed|pending|legal|ownFuses|hand|journal|snapshot|locked|actions|peek|prediction|request|viewerSeat|stateVersion)":/,
    );
    return publicRoom;
  }
  const before = players.map((_, i) => room(i));
  const observed = read();
  assert.equal(observed.phase, "playing");
  assert.deepEqual(
    players.map((_, i) => room(i)),
    before,
  );
  // 错席、错局、缺件和投影异常一律不可用，不影响原席读取。
  const saved = room(0);
  for (const project of [
    (s, audience, now) => port.project(s, { ...audience, seat: 0 }, now),
    () => ({ frame: { game, epoch: saved.epoch, view: { gameId: "wrong" } } }),
    () => ({ frame: { game, epoch: saved.epoch, view: { gameId, self: null, mine: null } } }),
    () => null,
    () => {
      throw Error("合成异常");
    },
  ]) {
    adapter.project = project;
    assert.equal(watch(), null);
  }
  adapter.project = port.project;
  assert.deepEqual(room(0), saved);
  const close = async () => {
    const stopping = host.pause();
    assert.equal(watch(), null);
    await stopping;
    assert.equal(watch(), null);
  };
  return { read, player, act, close };
}

{
  const { read, player, act, close } = await open("x1");
  const red = player(0).red;
  await act(red, { type: "move", from: "h2", to: "e2" });
  const before = read();
  await act(red, { type: "requestUndo" });
  assert(player(red).pending);
  assert.deepEqual(read(), before);
  before.frame.view.board.fill(null);
  assert(read().frame.view.board.some(Boolean));
  await act(red, { type: "resign" });
  assert.equal(read().phase, "finished");
  await close();
}
{
  const { read, player, act, close } = await open("d1");
  assert.equal(read().frame.view.bottom, null);
  await act(player(0).actor, { type: "call", yes: true });
  for (let i = 0; i < 2; i++) await act(player(0).actor, { type: "rob", yes: false });
  const before = read();
  assert.equal(before.frame.view.bottom.length, 3);
  const older = read(false);
  assert.equal("seatActions" in older.frame.view, false);
  assert(before.frame.view.seatActions.includes("call"));
  assert.deepEqual(read(), before);
  await act(0, { type: "double", yes: true });
  assert.equal(player(0).self.choice, true);
  assert.deepEqual(read(), before);
  await close();
}
{
  const { read, player, act, close } = await open("m1");
  const seat = player(0).actor;
  await act(
    seat,
    player(seat).mine.actions.find((a) => a.kind === "discard"),
  );
  const before = read();
  assert.equal(before.frame.view.stage, "response");
  const other = (seat + 1) % 4;
  await act(other, { kind: "respond", choice: { kind: "pass" } });
  assert(player(other).mine.locked);
  assert.deepEqual(read(), before);
  await close();
}
{
  const { read, player, act, close } = await open("m2");
  const before = read();
  const hand = player(0).mine.hand.concealed;
  const tiles = [0, 1, 2]
    .map((s) => hand.filter((t) => Math.floor(t / 36) === s))
    .find((a) => a.length >= 3);
  await act(0, { kind: "swap", tiles: tiles.slice(0, 3) });
  assert(player(0).mine.locked);
  assert.deepEqual(read(), before);
  await close();
}
{
  const { read, player, act, close } = await open("fuse");
  const before = read();
  const action = (type) =>
    player(1).self.actions.find((a) => a.type === type && (a.target ?? 2) === 2);
  await act(1, action("request"));
  assert.deepEqual(read(), before);
  await act(1, action("request-target"));
  assert.equal(player(2).deadline, 15000);
  assert.equal(read().frame.clock.deadline, 30000);
  assert.deepEqual(read(), before);
  await close();
}
{
  const { read, player, act, close } = await open("fog");
  const other = await open("fog", (n) => (n === 20 ? 19 : 0));
  assert.notDeepEqual(player(0).game.hand, other.player(0).game.hand);
  assert.deepEqual(read(), other.read());
  for (const desk of [{ player, act }, other])
    await desk.act(0, { type: "play", cardIds: [desk.player(0).game.hand[0].id] });
  assert.deepEqual(read(), other.read());
  await act(3, { type: "challenge" });
  assert.equal(read().frame.view.game.reveal.cards.length, 1);
  assert.equal(player(read().frame.view.game.actor).game.ownFuses.length, 3);
  await close();
  await other.close();
}
console.log("六桌公开投影与私窗隔离通过");

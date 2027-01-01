import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { webPaths as path } from "@odysseia/core";
import { roomEvents } from "@odysseia/core/room";
import { io } from "socket.io-client";
import { site } from "../phase1/loopback.mjs";
import { checkFreeRoom } from "./funds.mjs";
import { compareTable, replyView, roomView } from "./projection.mjs";

const id = () => randomUUID();
const sync = { type: "sync" };
const all = [0, 1, 2, 3];

async function peer(player, target, seat, errors) {
  const init = await player.post(path.bootstrap);
  assert.equal(init.status(), 200);
  const { csrfToken } = await init.json();
  const cookies = await player.ctx.cookies(site);
  const socket = io(target, {
    transports: ["websocket"],
    forceNew: true,
    autoConnect: false,
    reconnection: false,
    auth: { csrfToken },
    extraHeaders: { Origin: site, Cookie: cookies.map((c) => `${c.name}=${c.value}`).join("; ") },
  });
  const updates = [];
  socket.onAny((name, view, ...extra) => {
    try {
      assert.equal(name, roomEvents.state);
      assert.equal(extra.length, 0);
      roomView(view, seat);
      updates.push(view);
    } catch {
      errors.push("推送投影不合规");
    }
  });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error("连接超时")), 8000);
      socket.once("connect", () => {
        clearTimeout(timer);
        resolve();
      });
      socket.once("connect_error", () => {
        clearTimeout(timer);
        reject(Error("连接失败"));
      });
      socket.connect();
    });
  } catch (error) {
    socket.disconnect();
    throw error;
  }
  async function send(command) {
    const response = await socket.timeout(5000).emitWithAck(roomEvents.command, command);
    replyView(response, seat);
    assert.equal(errors.length, 0);
    return response;
  }
  async function accept(command) {
    const result = await send(command);
    assert.equal(result.ok, true);
    return result.room;
  }
  return { send, accept, updates, close: () => socket.disconnect() };
}

async function redeem(player, locator) {
  const ref = await player.locate(locator);
  const result = await player.restore(ref);
  assert.equal(result.status(), 200);
  const body = await result.json();
  assert.ok(body.ok === true && body.version === 1 && typeof body.requestId === "string");
  const replay = await player.restore(ref);
  assert.equal(replay.status(), 403);
  assert.equal((await replay.json()).error.code, "ROOM_UNAVAILABLE");
}
const act = (view, action) => ({
  type: "act",
  actionId: id(),
  roomId: view.roomId,
  gameId: view.gameId,
  expectedVersion: view.stateVersion,
  action,
});
const playOne = (view) => ({ type: "play", cardIds: [view.game.hand[0].id] });
function stable(a, b) {
  assert.equal(a.gameId, b.gameId);
  assert.equal(a.stateVersion, b.stateVersion);
  assert.equal(a.deadline, b.deadline);
  assert.equal(a.eventSeq, b.eventSeq);
  assert.ok(isDeepStrictEqual(a.game, b.game));
}

export async function runRoom(players, target, db) {
  const peers = [],
    errors = [];
  const read = async () => {
    const views = await Promise.all(peers.map((p) => p.accept(sync)));
    const first = views[0];
    for (const v of views) {
      assert.ok(
        v.roomId === first.roomId &&
          v.gameId === first.gameId &&
          v.stateVersion === first.stateVersion,
      );
      assert.equal(v.eventSeq, first.eventSeq);
      assert.equal(v.deadline, first.deadline);
      assert.equal(v.phase, first.phase);
    }
    if (first.game)
      compareTable(
        views.map((v) => v.game),
        first.phase === "finished",
      );
    return views;
  };
  const funds = () => checkFreeRoom(db);
  try {
    await funds();
    await Promise.all(players.map((p) => p.authorizeHome()));
    players[3].role(false);
    await assert.rejects(() => peer(players[3], target, 3, errors), /连接失败/);
    players[3].role(true);
    for (const i of all) peers.push(await peer(players[i], target, i, errors));
    for (const p of peers) assert.equal(await p.accept(sync), null);
    const create = { type: "create", turnMs: 20000, actionId: id() };
    const waiting = await peers[0].accept(create);
    assert.equal(waiting.host, 0);
    assert.equal(waiting.phase, "waiting");
    const { locator, roomId } = waiting;
    assert.ok((await peers[0].accept(create)).roomId === roomId);
    for (const i of [1, 2, 3]) {
      await redeem(players[i], locator);
      const joined = await peers[i].accept(sync);
      assert.ok(joined.roomId === roomId && joined.members.length === i + 1);
    }
    const { readyEpoch } = await peers[0].accept(sync);
    const ready = () => ({
      type: "ready",
      roomId,
      readyEpoch,
      ready: true,
      gameId: null,
      actionId: id(),
    });
    const joined = await db.query("SELECT seat FROM private_seat WHERE room_id=$1 ORDER BY seat", [
      roomId,
    ]);
    assert.deepEqual(
      joined.rows.map((r) => r.seat),
      all,
    );
    const recorded = async (choice) => {
      const stored = await db.query(
        `SELECT e.event->>'kind' AS kind FROM private_receipt r JOIN private_event e USING(room_id,revision) WHERE r.action_id=$1 AND r.room_id=$2`,
        [choice.actionId, roomId],
      );
      assert.deepEqual(stored.rows, [{ kind: choice.type === "act" ? "turn" : choice.type }]);
    };
    await recorded(create);
    for (const i of [0, 1, 2]) assert.equal((await peers[i].accept(ready())).phase, "waiting");
    const fourth = ready();
    const started = await peers[3].accept(fourth);
    assert.equal(started.phase, "playing");
    const gameId = started.gameId;
    assert.equal((await peers[3].accept(fourth)).gameId, gameId);
    await recorded(fourth);
    let views = await read();
    assert.ok(views.every((v) => v.gameId === gameId && v.game.hand.length === 5));
    console.log("Y03 邀请入座 3 准备 4 各发 5");
    await delay(1050);
    const first = views[0].game.actor,
      other = (first + 1) % 4;
    const view = views[first],
      rejected = [
        [first, { type: "play", cardIds: [] }],
        [first, { type: "play", cardIds: view.game.hand.slice(0, 4).map((c) => c.id) }],
        [first, { type: "play", cardIds: [view.game.hand[0].id, view.game.hand[0].id] }],
        [first, playOne(views[other])],
        [first, { type: "challenge" }],
        [other, playOne(views[other])],
      ];
    for (const [seat, action] of rejected)
      assert.equal((await peers[seat].send(act(view, action))).code, "BAD_COMMAND");
    stable(view, await peers[first].accept(sync));
    const opening = act(view, playOne(view));
    await peers[first].accept(opening);
    views = await read();
    const replay = await peers[first].send(opening);
    assert.ok(replay.ok);
    await recorded(opening);
    assert.equal(
      (await peers[first].send({ ...opening, action: { type: "challenge" } })).code,
      "STALE",
    );
    stable(views[first], await peers[first].accept(sync));
    const next = views[0].game.actor;
    assert.equal(next, other);
    const before = views[next];
    peers[next].close();
    await delay(3000);
    const offline = (await peers[first].accept(sync)).members.find((p) => p.seat === next);
    assert.ok(!offline.online && offline.reconnectUntil > before.deadline);
    peers[next] = await peer(players[next], target, next, errors);
    stable(before, await peers[next].accept(sync));
    assert.equal(
      (await peers[first].send(act(views[first], { type: "challenge" }))).code,
      "BAD_COMMAND",
    );
    const oldHand = before.game.hand;
    const until = Date.now() + 26000;
    do {
      await delay(Math.max(400, Math.min(18000, before.deadline - Date.now() + 100)));
      views = await read();
    } while (views[0].stateVersion === before.stateVersion && Date.now() < until);
    assert.equal(views[0].stateVersion, before.stateVersion + 1);
    assert.deepEqual(views[next].game.hand, oldHand.slice(1));
    assert.equal((await peers[next].send(act(before, { type: "challenge" }))).code, "STALE");
    console.log("Y03 非法动作/同号去重/恢复/默认出牌通过");
    let decisions = 0;
    while (views[0].phase === "playing") {
      assert.ok(++decisions <= 48, "超过试玩风险上限");
      const seat = views[0].game.actor,
        current = views[seat];
      const action = current.game.legal.includes("challenge")
        ? { type: "challenge" }
        : playOne(current);
      const choice = act(current, action);
      const responses = await Promise.all([peers[seat].send(choice), peers[seat].send(choice)]);
      assert.ok(responses.every((r) => r.ok));
      const applied = await peers[seat].accept(choice);
      assert.equal(applied.stateVersion, current.stateVersion + 1);
      await recorded(choice);
      await delay(250);
      views = await read();
      assert.equal(views[0].stateVersion, current.stateVersion + 1);
    }
    assert.ok(
      views.every(
        (v) =>
          v.phase === "finished" &&
          v.result.winner !== null &&
          isDeepStrictEqual(v.result, views[0].result),
      ),
    );
    const winner = views[0].result.winner;
    assert.ok(views[0].game.players.filter((p) => p.active).length === 1);
    assert.equal(views[0].game.players.find((p) => p.active).seat, winner);
    await funds();
    for (const i of all) {
      const v = await peers[i].accept({
        type: "again",
        actionId: id(),
        roomId,
        gameId,
        readyEpoch: views[i].readyEpoch,
      });
      if (i < 3) assert.equal(v.phase, "finished");
    }
    const restarted = await read();
    assert.ok(
      restarted.every(
        (v) =>
          v.phase === "playing" &&
          v.gameId !== gameId &&
          v.game.hand.length === 5 &&
          v.game.players.every((p) => p.active && p.risk === 10) &&
          v.game.last === null &&
          v.game.reveal === null,
      ),
    );
    const old = act(view, playOne(view));
    assert.equal((await peers[first].send(old)).code, "STALE");
    stable(restarted[first], await peers[first].accept(sync));
    assert.ok(
      peers.every((p) => p.updates.some((v) => v?.gameId === gameId && v.phase === "finished")),
    );
    // 再开后本局撤组，恢复原席只能完成本局，结束后不可再开。
    const limited = players[0];
    limited.role(false);
    assert.equal((await (await limited.session()).json()).error.code, "ROLE_REQUIRED");
    peers[0].close();
    await delay(350);
    peers[0] = await peer(limited, target, 0, errors);
    const original = await peers[0].accept(sync);
    stable(restarted[0], original);
    const blocked = async (view) => {
      for (const cmd of [
        { type: "create", turnMs: 20000, actionId: id() },
        { type: "again", readyEpoch: view.readyEpoch, actionId: id(), roomId, gameId: view.gameId },
      ]) {
        assert.deepEqual(await peers[0].send(cmd), { ok: false, code: "UNAUTHORIZED" });
      }
    };
    await blocked(original);
    for (const i of [3, 2, 1]) {
      assert.ok(
        (await peers[i].send({ type: "leave", roomId, gameId: original.gameId, actionId: id() }))
          .ok,
      );
      const count = (await db.query("SELECT seat FROM private_seat WHERE room_id=$1", [roomId]))
        .rowCount;
      assert.equal(count, i === 1 ? 1 : 4);
      if (i > 1)
        assert.equal(
          (await peers[i].send({ type: "create", actionId: id(), turnMs: 20000 })).code,
          "ROOM_UNAVAILABLE",
        );
    }
    const end = await peers[0].accept(sync);
    assert.equal(end.phase, "finished");
    assert.equal(end.result.winner, 0);
    await blocked(end);
    peers[3].close();
    await delay(350);
    peers[3] = await peer(players[3], target, 0, errors);
    assert.equal(
      (await peers[3].accept({ type: "create", actionId: id(), turnMs: 20000 })).phase,
      "waiting",
    );
    console.log("Y03 非原席/在局撤组/终局限制/数据库占席释放通过");
    assert.equal(errors.length, 0);
    await funds();
    console.log("Y03 终局/再开/旧局拒绝通过 决策数", decisions);
  } finally {
    for (const p of peers) p.close();
  }
}

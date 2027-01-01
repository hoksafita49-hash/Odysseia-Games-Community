import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { bluffEngine } from "@odysseia/bluff-deck";
import type { RoomCommand } from "@odysseia/core/room";
import type { RoomChange, RoomJournal } from "@odysseia/database/rooms";
import type { Action, GameEngine } from "@odysseia/game-sdk";
import { it } from "vitest";
import { type Player, PrivateRooms } from "../src/rooms.js";
import { engine } from "./room-fixture.js";

async function table(game: GameEngine<unknown> = engine) {
  let now = 100000;
  let writes = 0;
  const results: unknown[] = [];
  const occupancy: RoomChange["members"][] = [];
  const receipts = new Map<string, string>();
  const journal: RoomJournal = {
    async load() {
      return [];
    },
    async receipt(owner, id) {
      return receipts.get(owner + id) ?? null;
    },
    async save(change) {
      writes++;
      occupancy.push(change.members);
      const { event } = change;
      if (event && typeof event === "object" && "result" in event) results.push(event.result);
      for (const { owner, actionId, digest } of change.receipts) {
        assert.equal(receipts.has(owner + actionId), false);
        receipts.set(owner + actionId, digest);
      }
    },
  };
  let check = async () => true;
  const rooms = new PrivateRooms(
    game,
    journal,
    () => now,
    () => check(),
  );
  await rooms.start();
  const users = Array.from({ length: 5 }, (_, i) => ({
    id: randomUUID(),
    displayName: `测试席${i}`,
  }));
  function player(i: number): Player {
    const user = users[i];
    assert.ok(user);
    return user;
  }
  function view(i = 0) {
    const room = rooms.view(player(i).id);
    assert.ok(room);
    return room;
  }
  function send(i: number, command: RoomCommand<Action>, current = () => true) {
    return rooms.command(player(i), command, current);
  }

  const made = await send(0, { type: "create", actionId: randomUUID(), turnMs: 20000 });
  assert.ok(made.ok && made.room?.locator);
  const { locator, roomId } = made.room;
  for (const i of [1, 2, 3]) {
    assert.ok(await rooms.join(player(i), locator));
    await rooms.presence(player(i).id, true);
  }

  function confirm(i = 0) {
    const { gameId, readyEpoch } = view(i);
    const base = { roomId, gameId, readyEpoch, actionId: randomUUID() };
    return gameId
      ? ({ ...base, type: "again" } as const)
      : ({ ...base, type: "ready", ready: true } as const);
  }
  async function firstThree() {
    for (const i of [0, 1, 2]) assert.ok((await send(i, confirm())).ok);
    assert.deepEqual(
      view().members.map((m) => m.ready),
      [true, true, true, false],
    );
  }
  async function finish() {
    await firstThree();
    assert.ok((await send(3, confirm())).ok);
    const { gameId, stateVersion } = view();
    assert.ok(gameId);
    const opening = {
      type: "act",
      roomId,
      gameId,
      expectedVersion: stateVersion,
      actionId: randomUUID(),
      action: { type: "challenge" },
    } as const;
    now += 1000;
    assert.ok((await send(0, opening)).ok);
    const { deadline, stateVersion: version } = view(1);
    assert.ok(deadline !== null);
    now += 1000;
    const last = { ...opening, expectedVersion: version, actionId: randomUUID() };
    assert.ok((await send(1, last)).ok);
    assert.equal(view().phase, "finished");
    now += 1000;
    return { opening, deadline };
  }
  return {
    rooms,
    results,
    occupancy,
    player,
    send,
    view,
    confirm,
    firstThree,
    finish,
    writes: () => writes,
    receipt: (i: number, id: string) => journal.receipt(player(i).id, id),
    onCheck(fn: () => Promise<boolean>) {
      check = fn;
    },
    async pulseAt(time: number) {
      assert.ok(time >= now);
      now = time;
      await Promise.all([rooms.pulse(), rooms.pulse()]);
    },
  };
}

for (const phase of ["waiting", "finished"]) {
  it(`Y-R4 ${phase} 最后一席在全桌复核期间失效，不得写入或消耗确认`, async () => {
    const f = await table();
    if (phase === "finished") await f.finish();
    await f.firstThree();
    const before = f.view(3);
    assert.equal(before.phase, phase);
    const count = f.writes();
    const old = f.confirm();

    // 本人已通过，另一席尚未返回。用确定性屏障使发起端在等待期间失效。
    let current = true;
    let entered!: () => void;
    let release!: () => void;
    const checking = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    f.onCheck(async () => {
      entered();
      await gate;
      return true;
    });
    const pending = f.send(3, old, () => current);
    await checking;
    current = false;
    release();
    assert.deepEqual(await pending, { ok: false, code: "UNAUTHORIZED" });
    assert.equal(f.writes(), count, "旧连接已被拒绝，仍发生了持久化");
    assert.equal(await f.receipt(3, old.actionId), null);
    assert.deepEqual(f.view(3), before);

    f.onCheck(async () => true);
    const fresh = f.confirm();
    const started = await f.send(3, fresh);
    assert.ok(started.ok && started.room?.gameId);
    assert.equal(started.room.phase, "playing");
    assert.notEqual(started.room.gameId, before.gameId);
    assert.equal(started.room.deadline, started.room.serverTime + 20000);
    assert.ok(await f.receipt(3, fresh.actionId));
    assert.deepEqual(await f.send(3, fresh), started);
    assert.equal(f.writes(), count + 1);
  });
}

it("Y-R4 换局同版本首手隔离旧回执、旧动作与旧截止，新请求及有效超时各一次", async () => {
  const f = await table();
  const { opening, deadline } = await f.finish();
  await f.firstThree();
  const again = f.confirm();
  assert.ok((await f.send(3, again)).ok);
  const next = f.view();
  assert.ok(next.gameId && next.deadline !== null && next.deadline > deadline);
  assert.notEqual(next.gameId, opening.gameId);
  assert.equal(next.stateVersion, opening.expectedVersion);
  const count = f.writes();
  const fresh = { ...opening, gameId: next.gameId, actionId: randomUUID() };

  assert.deepEqual(await f.send(0, opening), { ok: true, room: next });
  assert.deepEqual(await f.send(3, again), { ok: true, room: f.view(3) });
  const stale = { ok: false, code: "STALE" };
  assert.deepEqual(await f.send(0, { ...opening, gameId: next.gameId }), stale);
  assert.deepEqual(await f.send(0, { ...opening, actionId: randomUUID() }), stale);
  assert.deepEqual(await f.send(0, fresh, () => false), { ok: false, code: "UNAUTHORIZED" });
  assert.equal(await f.receipt(0, fresh.actionId), null);

  // pulse 只读取当前局有效截止。先越过上一局的末手截止，再替换本局首手截止。
  await f.pulseAt(deadline);
  assert.deepEqual(f.view(), { ...next, serverTime: deadline });
  assert.equal(f.writes(), count);
  assert.ok((await f.send(0, fresh)).ok);
  const moved = f.view();
  assert.equal(moved.stateVersion, next.stateVersion + 1);
  assert.equal(moved.eventSeq, next.eventSeq + 1);
  assert.ok(moved.deadline !== null && moved.deadline > next.deadline);
  assert.deepEqual(await f.send(0, fresh), { ok: true, room: moved });
  await f.pulseAt(next.deadline);
  assert.deepEqual(f.view(), { ...moved, serverTime: next.deadline });
  assert.equal(f.writes(), count + 1);
  await f.pulseAt(moved.deadline);
  const ended = f.view();
  assert.equal(ended.phase, "finished");
  assert.equal(ended.gameId, next.gameId);
  assert.equal(ended.stateVersion, moved.stateVersion + 1);
  assert.equal(ended.eventSeq, moved.eventSeq + 1);
  assert.equal(ended.deadline, null);
  assert.equal(f.writes(), count + 2);
});

async function twoConfirmed() {
  const f = await table();
  await f.finish();
  const finished = f.view();
  assert.equal(finished.phase, "finished");
  assert.equal(finished.host, 0);
  assert.ok(finished.gameId);

  const a = f.confirm(0);
  const b = f.confirm(1);
  assert.equal(a.type, "again");
  assert.equal(b.type, "again");
  assert.ok((await f.send(0, a)).ok);
  assert.ok((await f.send(1, b)).ok);

  const before = f.view();
  assert.equal(before.phase, "finished");
  assert.equal(before.gameId, finished.gameId);
  assert.equal(before.readyEpoch, finished.readyEpoch);
  assert.deepEqual(
    before.members.map((m) => m.ready),
    [true, true, false, false],
  );
  return { f, before, b };
}

it("Y-R4 终局两人确认后 B 短时掉线仅清本人，恢复不自动确认或换轮", async () => {
  const { f, before, b } = await twoConfirmed();
  const owner = f.player(1).id;

  await f.rooms.presence(owner, false);
  const offline = f.view();
  assert.equal(offline.phase, "finished");
  assert.equal(offline.gameId, before.gameId);
  assert.equal(offline.readyEpoch, before.readyEpoch);
  assert.equal(offline.host, 0);
  assert.deepEqual(
    offline.members,
    before.members.map((m) =>
      m.seat === 1
        ? {
            ...m,
            ready: false,
            online: false,
            reconnectUntil: before.serverTime + 60000,
          }
        : m,
    ),
  );

  await f.pulseAt(before.serverTime + 9999);
  await f.rooms.presence(owner, true);
  const restored = f.view(1);
  assert.equal(restored.phase, "finished");
  assert.equal(restored.self, 1);
  assert.equal(restored.gameId, before.gameId);
  assert.equal(restored.readyEpoch, before.readyEpoch);
  assert.deepEqual(
    restored.members,
    before.members.map((m) => (m.seat === 1 ? { ...m, ready: false } : m)),
  );

  // 掉线前已成功的确认只能重读当前状态，不能重新勾选。
  const count = f.writes();
  assert.deepEqual(await f.send(1, b), { ok: true, room: restored });
  assert.equal(f.writes(), count);
  assert.deepEqual(f.view(1), restored);

  const fresh = f.confirm(1);
  assert.notEqual(fresh.actionId, b.actionId);
  assert.ok((await f.send(1, fresh)).ok);
  assert.equal(f.writes(), count + 1);
  assert.equal(f.view().readyEpoch, before.readyEpoch);
  assert.equal(f.view().phase, "finished");
  assert.deepEqual(
    f.view().members.map((m) => m.ready),
    [true, true, false, false],
  );
});

it("Y-R4 终局房主离席后移交 B，C 再开并补席，四人必须按新名单重新确认", async () => {
  const { f, before } = await twoConfirmed();
  const staleAgain = f.confirm(2);

  const left = await f.send(0, {
    type: "leave",
    roomId: before.roomId,
    gameId: before.gameId,
    actionId: randomUUID(),
  });
  assert.deepEqual(left, { ok: true, room: null });
  assert.equal(f.rooms.view(f.player(0).id), null);

  const inherited = f.view(1);
  assert.equal(inherited.phase, "finished");
  assert.equal(inherited.gameId, before.gameId);
  assert.equal(inherited.host, 1);
  assert.equal(inherited.self, 1);
  assert.ok(inherited.readyEpoch > before.readyEpoch);
  assert.deepEqual(
    inherited.members.map((m) => [m.seat, m.ready]),
    [
      [1, false],
      [2, false],
      [3, false],
    ],
  );

  const afterLeave = f.writes();
  assert.deepEqual(await f.send(2, staleAgain), { ok: false, code: "STALE" });
  assert.equal(await f.receipt(2, staleAgain.actionId), null);
  assert.equal(f.writes(), afterLeave);
  assert.deepEqual(f.view(1), inherited);

  // 非房主 C 主动再开。只有 C 准备，邀请仍由新房主 B 持有。
  const reopen = f.confirm(2);
  assert.equal(reopen.type, "again");
  assert.ok((await f.send(2, reopen)).ok);
  const waiting = f.view(1);
  assert.equal(waiting.phase, "waiting");
  assert.equal(waiting.roomId, before.roomId);
  assert.equal(waiting.gameId, null);
  assert.equal(waiting.result, null);
  assert.equal(waiting.host, 1);
  assert.equal(f.view(2).locator, null);
  assert.deepEqual(
    waiting.members.map((m) => [m.seat, m.ready]),
    [
      [1, false],
      [2, true],
      [3, false],
    ],
  );

  const staleReady = f.confirm(1);
  assert.equal(staleReady.type, "ready");
  const locator = waiting.locator;
  assert.ok(locator);
  assert.ok(await f.rooms.join(f.player(4), locator));
  await f.rooms.presence(f.player(4).id, true);

  const filled = f.view(1);
  assert.equal(filled.host, 1);
  assert.equal(filled.phase, "waiting");
  assert.equal(f.view(4).self, 0);
  assert.equal(f.view(4).locator, null);
  assert.ok(filled.readyEpoch > waiting.readyEpoch);
  assert.equal(filled.members.length, 4);
  assert.ok(filled.members.every((m) => m.online && !m.ready));

  const afterJoin = f.writes();
  assert.deepEqual(await f.send(1, staleReady), { ok: false, code: "STALE" });
  assert.equal(await f.receipt(1, staleReady.actionId), null);
  assert.equal(f.writes(), afterJoin);
  assert.deepEqual(f.view(1), filled);

  // 让原先已确认的 C 最后操作，防止继承旧确认导致三人提前开局。
  for (const i of [1, 3, 4]) {
    const command = f.confirm(i);
    assert.equal(command.type, "ready");
    assert.equal(command.readyEpoch, filled.readyEpoch);
    assert.ok((await f.send(i, command)).ok);
    assert.equal(f.view(1).phase, "waiting");
    assert.equal(f.view(1).gameId, null);
  }
  const pending = f.view(2);
  assert.equal(pending.members.filter((m) => m.ready).length, 3);
  assert.equal(pending.members.find((m) => m.seat === 2)?.ready, false);

  const last = f.confirm(2);
  assert.equal(last.readyEpoch, filled.readyEpoch);
  const started = await f.send(2, last);
  assert.ok(started.ok && started.room?.gameId);
  assert.equal(started.room.phase, "playing");
  assert.notEqual(started.room.gameId, before.gameId);
  assert.equal(started.room.host, 1);
  assert.equal(started.room.deadline, started.room.serverTime + 20000);
  assert.equal(f.writes(), afterJoin + 4);

  assert.deepEqual(await f.send(2, last), started);
  assert.equal(f.writes(), afterJoin + 4);
  for (const i of [1, 2, 3, 4]) {
    assert.equal(f.view(i).gameId, started.room.gameId);
  }
});

async function afterBEliminated() {
  // 仅替换测试上下文的抽值。A 首发，目标 7，顺序发牌，受罚抽 1。
  const fixed: typeof bluffEngine = {
    ...bluffEngine,
    init: (input, ctx) => bluffEngine.init(input, { ...ctx, random: () => 0 }),
    reduce: (s, cmd, ctx) => bluffEngine.reduce(s, cmd, { ...ctx, random: () => 0 }),
  };
  const f = await table(fixed);
  await f.firstThree();
  assert.ok((await f.send(3, f.confirm(3))).ok);
  const { roomId, gameId } = f.view();
  assert.ok(gameId);

  async function act(i: number, type: Action["type"]) {
    const { game, stateVersion, serverTime } = f.view(i);
    assert.ok(gameId && game && game.actor === i && game.legal.includes(type));
    let action: Action = { type: "challenge" };
    if (type === "play") {
      const card = game.hand.find((c) => c.rank === game.target);
      assert.ok(card);
      action = { type, cardIds: [card.id] };
    }
    await f.pulseAt(serverTime + 100);
    const command = {
      type: "act",
      actionId: randomUUID(),
      roomId,
      gameId,
      expectedVersion: stateVersion,
      action,
    } as const;
    const reply = await f.send(i, command);
    assert.ok(reply.ok && reply.room);
    assert.equal(reply.room.stateVersion, stateVersion + 1);
    return command;
  }

  function checkB(v: ReturnType<typeof f.view>) {
    assert.equal(v.self, 1);
    assert.equal(v.roomId, roomId);
    assert.equal(v.gameId, gameId);
    assert.equal(v.members.length, 4);
    assert.ok(v.members.some((m) => m.seat === 1 && m.online && m.reconnectUntil === null));
    assert.ok(v.game);
    assert.ok(v.game.players.some((p) => p.seat === 1 && !p.active && p.count === 0));
    assert.equal(v.game.hand.length, 0);
    assert.equal(v.game.legal.length, 0);
  }

  await act(0, "play");
  await act(1, "challenge");
  const before = f.view(1);
  checkB(before);
  assert.equal(before.phase, "playing");
  assert.ok(before.game?.reveal?.eliminated && before.game.reveal.penalized === 1);
  return { f, act, checkB, before, roomId, gameId };
}

it("Y-R4 真实引擎淘汰席在局掉线，原席只读恢复并手动确认再开", async () => {
  const { f, act, checkB, before, roomId, gameId } = await afterBEliminated();
  assert.ok(before.deadline !== null);

  // B 离线期间 C 正常出牌。恢复应看到 D 的行动窗，不能退回掉线前的画面。
  const owner = f.player(1).id;
  await f.rooms.presence(owner, false);
  const offline = f.view().members.find((m) => m.seat === 1);
  assert.ok(offline && !offline.online && offline.reconnectUntil !== null);
  await act(2, "play");
  const live = f.view(3);
  assert.ok(live.game && live.game.actor === 3 && live.game.legal.includes("challenge"));
  assert.ok(live.deadline !== null && live.game.hand.length === 5);
  const at = before.serverTime + 3000;
  assert.ok(at < Math.min(before.deadline, live.deadline, offline.reconnectUntil));
  await f.pulseAt(at);
  await f.rooms.presence(owner, true);
  const sync = await f.send(1, { type: "sync" });
  assert.ok(sync.ok && sync.room);
  checkB(sync.room);
  assert.equal(sync.room.phase, "playing");
  assert.equal(sync.room.serverTime, at);
  assert.equal(sync.room.deadline, live.deadline);
  assert.equal(sync.room.stateVersion, before.stateVersion + 1);
  assert.equal(sync.room.eventSeq, live.eventSeq);
  assert.deepEqual(sync.room.game, { ...live.game, hand: [], legal: [] });

  // D 的质疑窗仍在，B 恢复后只有旁观资格，不能产生动作回执。
  const actionId = randomUUID();
  const priorWrites = f.writes();
  const rejected = await f.send(1, {
    type: "act",
    roomId,
    gameId,
    expectedVersion: sync.room.stateVersion,
    actionId,
    action: { type: "challenge" },
  });
  assert.ok(!rejected.ok && rejected.code === "BAD_COMMAND");
  assert.equal(f.writes(), priorWrites);
  assert.equal(await f.receipt(1, actionId), null);
  assert.deepEqual(f.view(1), sync.room);

  await act(3, "challenge");
  checkB(f.view(1));
  await act(0, "play");
  assert.equal(f.results.length, 0);
  await act(2, "challenge");
  const end = f.view(1);
  checkB(end);
  assert.ok(end.result?.reason === "last" && end.result.winner === 0);
  assert.equal(end.game?.players.filter((p) => p.active).length, 1);
  assert.deepEqual(f.results, [end.result]);
  for (const i of [0, 1, 2, 3]) {
    const v = f.view(i);
    assert.equal(v.phase, "finished");
    assert.equal(v.deadline, null);
    assert.deepEqual(v.result, end.result);
  }

  // B 最后手动确认。其余三人确认不能自动带入 B。
  for (const i of [0, 2, 3, 1]) {
    const again = f.confirm(i);
    assert.equal(again.type, "again");
    assert.equal(again.gameId, gameId);
    if (i === 1) assert.ok(f.view(1).members.some((m) => m.seat === 1 && !m.ready));
    assert.ok((await f.send(i, again)).ok);
    if (i !== 1) assert.equal(f.view(1).phase, "finished");
  }
  const next = f.view(1);
  assert.ok(next.gameId && next.gameId !== gameId);
  for (const i of [0, 1, 2, 3]) {
    const v = f.view(i);
    assert.equal(v.roomId, roomId);
    assert.equal(v.self, i);
    assert.equal(v.gameId, next.gameId);
    assert.equal(v.phase, "playing");
    assert.equal(v.result, null);
    assert.equal(v.game?.hand.length, 5);
    assert.ok(v.game?.players.some((p) => p.seat === i && p.active && p.risk === 10));
  }
  assert.deepEqual(f.results, [end.result]);
});

it("Y-R4 真实淘汰席退出观战，终局前保留占席且终局仅释放一次", async () => {
  const { f, act, roomId, gameId } = await afterBEliminated();
  const owner = f.player(1).id;
  const c = f.view(2);
  assert.ok(c.game && c.game.actor === 2 && c.game.hand.length === 5);
  assert.ok(c.deadline !== null && c.game.legal.includes("play"));

  // 留出可观察的时间差，避免离席时错误重置计时仍通过。
  await f.pulseAt(c.serverTime + 1000);
  const leave = {
    type: "leave",
    actionId: randomUUID(),
    roomId,
    gameId,
  } as const;
  const create = {
    type: "create",
    actionId: randomUUID(),
    turnMs: 20000,
  } as const;
  const empty = { ok: true, room: null };
  const notices: boolean[] = [];
  f.rooms.onChange = (ids) => {
    if (ids.includes(owner)) notices.push(f.rooms.publishableView(owner) === null);
  };

  const start = f.writes();
  assert.deepEqual(await f.send(1, leave), empty);
  const digest = await f.receipt(1, leave.actionId);
  assert.ok(digest);
  assert.equal(f.writes(), start + 1);
  assert.equal(f.rooms.view(owner), null);
  assert.equal(f.rooms.publishableView(owner), null);
  assert.deepEqual(notices, [true]);

  // B 已不在房间成员中，C 的手牌、行动权和原截止保持。
  const after = f.view(2);
  assert.equal(after.phase, "playing");
  assert.equal(after.gameId, gameId);
  assert.equal(after.serverTime, c.serverTime + 1000);
  assert.equal(after.deadline, c.deadline);
  assert.deepEqual(after.game, c.game);
  assert.equal(after.stateVersion, c.stateVersion + 1);
  assert.equal(after.eventSeq, c.eventSeq + 1);
  assert.deepEqual(
    after.members.map((m) => m.seat),
    [0, 2, 3],
  );

  // 离席回执可重读，原局尚未结束，不能再占另一桌。
  assert.deepEqual(await f.send(1, leave), empty);
  assert.deepEqual(await f.send(1, { type: "sync" }), empty);
  assert.equal(await f.receipt(1, leave.actionId), digest);
  assert.deepEqual(await f.send(1, create), {
    ok: false,
    code: "ROOM_UNAVAILABLE",
  });
  assert.equal(await f.receipt(1, create.actionId), null);
  assert.equal(f.writes(), start + 1);
  assert.deepEqual(f.view(2), after);

  await act(2, "play");
  await act(3, "challenge");
  await act(0, "play");
  assert.equal(f.results.length, 0);
  assert.deepEqual(await f.send(1, { type: "sync" }), empty);
  assert.deepEqual(notices, [true]);

  const last = await act(2, "challenge");
  const end = f.view(2);
  assert.equal(end.phase, "finished");
  assert.ok(end.result?.reason === "last" && end.result.winner === 0);
  assert.deepEqual(f.results, [end.result]);

  // 离席及随后三步仍持有 B 的唯一占席，终局那一笔才释放。
  const trail = f.occupancy.slice(start);
  assert.equal(trail.length, 5);
  assert.deepEqual(
    trail.map((members) => members.filter((m) => m.id === owner).map((m) => m.seat)),
    [[1], [1], [1], [1], []],
  );
  assert.deepEqual(
    trail.at(-1)?.map((m) => m.seat),
    [0, 2, 3],
  );
  assert.deepEqual(notices, [true]);
  assert.equal(f.rooms.publishableView(owner), null);

  // 终局后仍可重读离席回执。终局命令重放不得再写结果。
  const committed = f.writes();
  assert.deepEqual(await f.send(1, leave), empty);
  assert.deepEqual(await f.send(1, { type: "sync" }), empty);
  assert.deepEqual(await f.send(2, last), { ok: true, room: end });
  assert.equal(f.writes(), committed);
  assert.deepEqual(f.results, [end.result]);

  // 复用终局前被拒且没有回执的建房命令，证明占席已经释放。
  const made = await f.send(1, create);
  assert.ok(made.ok && made.room && made.room.phase === "waiting");
  assert.notEqual(made.room.roomId, roomId);
  assert.ok(await f.receipt(1, create.actionId));
  assert.equal(f.writes(), committed + 1);

  // 旧局回执只返回本人当前视图，不得撤销新房或重复释放。
  assert.deepEqual(await f.send(1, leave), made);
  assert.deepEqual(await f.send(2, last), { ok: true, room: end });
  assert.deepEqual(await f.send(1, create), made);
  assert.equal(await f.receipt(1, leave.actionId), digest);
  assert.deepEqual(f.view(1), made.room);
  assert.equal(f.writes(), committed + 1);
  assert.deepEqual(f.results, [end.result]);
});

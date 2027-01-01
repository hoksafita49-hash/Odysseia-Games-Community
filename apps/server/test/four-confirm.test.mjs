import { createHash, randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { launchCollection } from "../four/launch-rooms.mjs";

const online = () => true;
const sizes = { x1: 2, d1: 3, m1: 4, m2: 4 };
const createRequest = (game) => ({
  type: "create",
  game,
  mode: "free",
  preset: "standard",
  actionId: randomUUID(),
});

// 仅替代对局内核。时钟走一格自然终局，首局和再开均走同一房间的真实命令及回执。
function table([game, count]) {
  const port = {
    game,
    init: (gameId, { now }) => ({ state: { gameId, stateVersion: 1, deadline: now + 1 } }),
    id: (s) => s.gameId,
    snapshot: (s) => s,
    restore: (s) => s,
    timer: (s) => (s.deadline === null ? null : { deadline: s.deadline }),
    mainDeadline: (s) => s.deadline,
    leave: (s) => ({ state: { ...s, stateVersion: s.stateVersion + 1 } }),
    timeout: (s) => ({ state: { ...s, stateVersion: s.stateVersion + 1, deadline: null } }),
    finish: (s) => (s.deadline === null ? { reason: "timeout" } : null),
    summary: () => "已结束",
    project: (s) => ({ frame: { view: {} }, stateVersion: s.stateVersion }),
  };
  return { plan: { game, count }, port };
}

const create = launchCollection(Object.entries(sizes).map(table));

it("建房核验限流不写入，失效优先，放行后原号只写一次且重读仍须授权", async () => {
  const writes = [];
  const journal = {
    load: async () => [],
    receipt: async () => writes[0]?.receipts[0]?.digest ?? null,
    save: async (w) => writes.push(structuredClone(w)),
  };
  const host = { id: randomUUID(), displayName: "房主" };
  const action = createRequest("x1");
  const eligible = vi.fn();
  const rooms = create(journal, () => 0, eligible);
  await rooms.start();
  let active = true;
  const submit = () => rooms.command(host, action, () => active);
  const denied = { ok: false, code: "UNAUTHORIZED" };
  eligible.mockImplementationOnce(async (ids, limited) => {
    expect(ids).toEqual([host.id]);
    limited(290);
    return false;
  });
  expect(await submit()).toEqual({ ok: false, code: "RATE_LIMITED", retryAfterSeconds: 290 });
  eligible.mockImplementationOnce(async (_, limited) => {
    limited(25);
    active = false;
    return false;
  });
  expect(await submit()).toEqual(denied);
  active = true;
  eligible.mockResolvedValueOnce({ ok: false });
  expect(await submit()).toEqual(denied);
  eligible.mockRejectedValueOnce(new Error("核验不可用"));
  expect(await submit()).toEqual({ ok: false, code: "UNAVAILABLE" });
  expect(writes).toHaveLength(0);
  expect(rooms.view(host.id)).toBeNull();
  eligible.mockResolvedValueOnce(true);
  const made = await submit();
  expect(made).toMatchObject({ ok: true, room: { phase: "waiting" } });
  eligible.mockResolvedValueOnce(false);
  expect(await submit()).toEqual(denied);
  eligible.mockResolvedValueOnce(true);
  expect(await submit()).toEqual(made);
  expect(await rooms.command(host, { ...action, game: "m1" }, online)).toEqual({
    ok: false,
    code: "BAD_COMMAND",
  });
  expect(eligible).toHaveBeenCalledTimes(7);
  expect(writes).toHaveLength(1);
});

it("离席和建房同批排队时，原房的在席请求不能变成未保护的新房写入", async () => {
  const writes = [];
  const journal = {
    load: async () => [],
    receipt: async () => null,
    save: async (w) => writes.push(structuredClone(w)),
  };
  const eligible = vi.fn(online);
  const rooms = create(journal, () => 0, eligible);
  await rooms.start();
  const host = { id: randomUUID(), displayName: "房主" };
  const open = () => rooms.command(host, createRequest("x1"), online);
  const first = await open();
  expect(await open()).toEqual({ ok: false, code: "ROOM_UNAVAILABLE" });
  const leaving = rooms.command(
    host,
    { type: "leave", roomId: first.room.roomId, gameId: null, actionId: randomUUID() },
    online,
  );
  const raced = open();
  expect(await leaving).toMatchObject({ ok: true, room: null });
  expect(await raced).toEqual({ ok: false, code: "ROOM_UNAVAILABLE" });
  expect(writes).toHaveLength(2);
  expect(rooms.view(host.id)).toBeNull();
  expect(eligible).toHaveBeenCalledTimes(1);
  const next = await open();
  expect(next.ok).toBe(true);
  expect(next.room.roomId).not.toBe(first.room.roomId);
  expect(writes).toHaveLength(3);
});

async function full(game, type, lastSeat = 0, source) {
  const writes = [];
  const journal = {
    load: async () => [],
    receipt: async (owner, id) =>
      writes.flatMap((w) => w.receipts).find((r) => r.owner === owner && r.actionId === id)
        ?.digest ?? null,
    save: async (w) => writes.push(structuredClone(w)),
  };
  let now = 0;
  const eligible = vi.fn(async () => true);
  const rooms = create(journal, () => now, eligible, !!source);
  await rooms.start();
  const players = Array.from({ length: sizes[game] }, (_, i) => ({
    id: randomUUID(),
    displayName: `测试席${i}`,
  }));
  const [host, ...others] = players;
  const made = await rooms.command(
    host,
    createRequest(game),
    Object.assign(() => true, { source }),
  );
  const digest = source
    ? rooms.directory(() => 0).seat(host.id).digest
    : createHash("sha256").update(made.room.locator).digest("hex");
  if (source) expect(made.room.locator).toBeNull();
  for (const guest of others) {
    expect(await rooms.joinDigest(guest, digest)).toBe(true);
    await rooms.presence(guest.id, true);
  }
  function confirmation(kind) {
    const { roomId, gameId, readyEpoch } = rooms.view(host.id);
    const ids = { roomId, gameId, readyEpoch, actionId: randomUUID() };
    return kind === "ready" ? { ...ids, type: kind, ready: true } : { ...ids, type: kind };
  }
  if (type === "again") {
    for (const p of players) {
      expect((await rooms.command(p, confirmation("ready"), online)).ok).toBe(true);
    }
    now++;
    await rooms.pulse();
  }
  for (const p of players) {
    if (p === players[lastSeat]) continue;
    expect((await rooms.command(p, confirmation(type), online)).ok).toBe(true);
  }
  const advance = (ms) => {
    now += ms;
  };
  return {
    rooms,
    players,
    host,
    writes,
    journal,
    eligible,
    request: confirmation(type),
    advance,
    confirmation,
  };
}

it("Discord 原帖随原房再开、停启和房主移交保留，只在服务内部可查", async () => {
  const source = { guildId: "101", channelId: "102", parentId: "103" };
  const {
    rooms,
    players: [host, guest],
    request,
    writes,
    journal,
    advance,
  } = await full("x1", "again", 0, source);
  const second = await rooms.command(host, request, online);
  expect(second.room.phase).toBe("playing");
  expect(second.room).not.toHaveProperty("source");
  advance(1);
  await rooms.pulse();
  await rooms.pause();
  const resumed = create(
    { ...journal, load: async () => [writes.at(-1).record] },
    () => 10,
    online,
    true,
  );
  await resumed.start();
  for (const player of [host, guest]) await resumed.presence(player.id, true);
  const { roomId, gameId } = resumed.view(host.id);
  expect(
    (await resumed.command(host, { type: "leave", roomId, gameId, actionId: randomUUID() }, online))
      .ok,
  ).toBe(true);
  const { readyEpoch } = resumed.view(guest.id);
  const next = await resumed.command(
    guest,
    { type: "again", roomId, gameId, readyEpoch, actionId: randomUUID() },
    online,
  );
  expect(next.room).toMatchObject({ roomId, phase: "waiting", locator: null });
  expect(next.room).not.toHaveProperty("source");
  expect(resumed.directory(() => 1).seat(guest.id)).toMatchObject({
    roomId,
    host: true,
    source,
    digest: expect.any(String),
  });
  await resumed.pause();
});

it("异常停机只保留原席和在局保座，正常房仍可续接，停机不补写隔离桌", async () => {
  const source = { guildId: "101", channelId: "102", parentId: "103" };
  const table = await full("d1", "ready", 0, source);
  const { room } = await table.rooms.command(table.host, table.request, online);
  await table.rooms.command(
    table.host,
    {
      type: "leave",
      actionId: randomUUID(),
      roomId: room.roomId,
      gameId: room.gameId,
    },
    online,
  );
  const lost = table.writes.at(-1).record;
  expect(lost.snapshot.pause).toBeNull();
  expect(lost.snapshot.held).toEqual([{ id: table.host.id, seat: 0 }]);
  const healthy = await full("x1", "ready", 0, source);
  await healthy.rooms.pause();
  const stopped = healthy.writes.at(-1).record;
  const writes = [];
  const next = create(
    {
      ...healthy.journal,
      load: async () => [stopped, lost],
      save: async (w) => writes.push(structuredClone(w)),
    },
    () => 99999,
    online,
    true,
  );
  await next.start();
  expect(next.assertRestored()).toBe(1);
  const directory = next.directory(() => 0);
  expect(directory.summary()).toEqual({ waiting: 1, playing: 0, online: 0 });
  for (const player of table.players) {
    await next.presence(player.id, true);
    expect(next.publishableView(player.id)).toBeUndefined();
    expect(directory.seat(player.id)).toBeNull();
    expect(await directory.reserve(player.id, "x1", source, online, { teamId: randomUUID() })).toBe(
      false,
    );
  }
  await next.pulse();
  await next.presence(healthy.host.id, true);
  expect(next.view(healthy.host.id).roomId).toBe(stopped.id);
  await next.pause();
  expect(writes.map((w) => w.event.kind)).toEqual(["resume", "presence", "pause"]);
  expect(writes.every((w) => w.record.id === stopped.id)).toBe(true);
});

it("先核完全部存档，保座期限损坏、重复占席或坏快照均不能降为缺停点", async () => {
  const healthy = await full("x1", "ready");
  await healthy.rooms.pause();
  const stopped = healthy.writes.at(-1).record;
  const table = await full("d1", "ready");
  await table.rooms.command(table.host, table.request, online);
  const save = vi.fn();
  for (const damage of [
    (r) => {
      r.members[0].until = "75";
    },
    (r) => {
      r.members[0].id = healthy.host.id;
    },
    (r) => {
      r.snapshot.gameId = randomUUID();
    },
    (r) => {
      r.at = undefined;
    },
    (r) => {
      r.pause = r.at;
      r.members[0].until = "75";
    },
  ]) {
    const broken = structuredClone(table.writes.at(-1).record);
    damage(broken.snapshot);
    const next = create(
      { ...table.journal, load: async () => [stopped, broken], save },
      () => 75,
      online,
    );
    await expect(next.start()).rejects.toThrow();
    expect(() => next.assertRestored()).toThrow();
    expect(save).not.toHaveBeenCalled();
  }
});

for (const game of Object.keys(sizes)) {
  for (const type of ["ready", "again"]) {
    it.each([
      ["旁席失效", false, true, "ROOM_UNAVAILABLE"],
      ["本人失效", true, false, "UNAUTHORIZED"],
      ["两者同时失效", false, false, "UNAUTHORIZED"],
    ])(`${game} 满桌 ${type} 全员核验中%s，不消耗最后确认`, async (_, allowed, active, code) => {
      const { rooms, players, host, writes, journal, eligible, request } = await full(game, type);
      const before = rooms.view(host.id);
      expect(before.phase).toBe(type === "ready" ? "waiting" : "finished");
      expect(before.members.map((m) => m.ready)).toEqual(players.map((p) => p !== host));
      const count = writes.length;
      rooms.onChange = vi.fn();
      const outsider = { id: randomUUID(), displayName: "未入席" };
      expect(await rooms.command(outsider, request, online)).toEqual({ ok: false, code: "STALE" });
      expect(rooms.view(outsider.id)).toBeNull();

      const entered = Promise.withResolvers();
      const release = Promise.withResolvers();
      eligible.mockImplementationOnce((ids) => {
        entered.resolve(ids);
        return release.promise;
      });
      let current = true;
      const pending = rooms.command(host, request, () => current);
      const checked = await Promise.race([entered.promise, pending]);
      current = active;
      release.resolve(allowed);
      const denied = await pending;

      expect(checked).toEqual(players.map((p) => p.id));
      expect(writes).toHaveLength(count);
      expect(rooms.onChange).not.toHaveBeenCalled();
      expect(await journal.receipt(host.id, request.actionId)).toBeNull();
      expect(await rooms.command(host, { type: "sync" }, online)).toEqual({
        ok: true,
        room: before,
      });
      expect(denied).toEqual({ ok: false, code });

      // 恢复后显式再确认。原号尚未消费，随后重复同号也只能开一局。
      const started = await rooms.command(host, request, online);
      expect(started).toMatchObject({
        ok: true,
        room: { phase: "playing", roomId: before.roomId },
      });
      expect(started.room.gameId).not.toBe(before.gameId);
      expect(await rooms.command(host, request, online)).toEqual(started);
      expect(writes).toHaveLength(count + 1);
      expect(writes.at(-1).receipts).toEqual([
        { owner: host.id, actionId: request.actionId, digest: expect.any(String) },
      ]);
    });
  }
}

it("象棋房主单席准备只写本席，新成员入座后旧代确认失效", async () => {
  const { rooms, host, eligible, players, writes, request } = await full("x1", "ready");
  const guest = players[1];
  const { roomId, gameId } = request;
  await rooms.command(guest, { type: "leave", roomId, gameId, actionId: randomUUID() }, online);
  const before = rooms.view(host.id);
  const action = { ...request, readyEpoch: before.readyEpoch };
  eligible.mockClear();
  const n = writes.length;
  expect(await rooms.command(host, action, () => false)).toEqual({
    ok: false,
    code: "UNAUTHORIZED",
  });
  expect(writes).toHaveLength(n);
  const first = await rooms.command(host, action, online);
  expect(first).toMatchObject({
    ok: true,
    room: { phase: "waiting", gameId: null, members: [{ ready: true }] },
  });
  expect(await rooms.command(host, action, online)).toEqual(first);
  expect(writes).toHaveLength(n + 1);
  const digest = createHash("sha256").update(before.locator).digest("hex");
  expect(await rooms.joinDigest(guest, digest)).toBe(true);
  await rooms.presence(guest.id, true);
  const joined = rooms.view(host.id);
  expect(joined.members.map((m) => m.ready)).toEqual([false, false]);
  expect(await rooms.command(host, { ...action, actionId: randomUUID() }, online)).toEqual({
    ok: false,
    code: "STALE",
  });
  expect(rooms.view(host.id)).toEqual(joined);
  expect(eligible).not.toHaveBeenCalled();
});

for (const game of Object.keys(sizes)) {
  it.each(["ready", "again"])(`${game} %s 末席限流后手动重试，同号只开一局`, async (type) => {
    const { rooms, players, writes, journal, eligible, request } = await full(game, type, 1);
    const last = players[1];
    const before = rooms.view(last.id);
    const n = writes.length;
    rooms.onChange = vi.fn();
    // 建房一次、首局全桌一次，再开前几席每人单查一次。准备意向无需单查。
    const checks = type === "ready" ? 1 : players.length + 1;
    expect(eligible).toHaveBeenCalledTimes(checks);
    eligible.mockImplementationOnce(async (_, limited) => {
      limited(37);
      return false;
    });
    const submit = () => rooms.command(last, request, online);
    const reply = await submit();
    expect(reply).toEqual({ ok: false, code: "RATE_LIMITED", retryAfterSeconds: 37 });
    expect(eligible).toHaveBeenLastCalledWith(
      players.map((p) => p.id),
      expect.any(Function),
      {
        id: last.id,
        denied: expect.any(Function),
      },
    );
    expect(await rooms.command(last, { type: "sync" }, online)).toEqual({
      ok: true,
      room: before,
    });
    expect(eligible).toHaveBeenCalledTimes(checks + 1);
    expect(writes).toHaveLength(n);
    expect(await journal.receipt(last.id, request.actionId)).toBeNull();
    expect(rooms.onChange).not.toHaveBeenCalled();
    const started = await submit();
    expect(started).toMatchObject({ ok: true, room: { phase: "playing" } });
    expect(await submit()).toEqual(started);
    expect(eligible).toHaveBeenCalledTimes(checks + 2);
    expect(writes).toHaveLength(n + 1);
  });
}

it.each([
  ["x1", "ready"],
  ["d1", "ready"],
  ["d1", "again"],
])("%s %s 本人拒绝、换端或临时失败均不写入，保留旁席准备", async (game, type) => {
  const { rooms, host, eligible, writes, request } = await full(game, type);
  const n = writes.length;
  const before = rooms.view(host.id);
  let active = true;
  const submit = () => rooms.command(host, request, () => active);
  const unauthorized = { ok: false, code: "UNAUTHORIZED" };
  eligible.mockImplementationOnce(async (_, __, { denied }) => {
    denied(host.id);
    return false;
  });
  expect(await submit()).toEqual(unauthorized);
  eligible.mockImplementationOnce(async (_, limited) => {
    limited(20);
    active = false;
    return false;
  });
  expect(await submit()).toEqual(unauthorized);
  active = true;
  eligible.mockImplementationOnce(async () => {
    active = false;
    throw Error("确认中换端");
  });
  expect(await submit()).toEqual(unauthorized);
  active = true;
  eligible.mockImplementationOnce(async (_, limited) => {
    limited(-1);
    return false;
  });
  expect(await submit()).toEqual({ ok: false, code: "ROOM_UNAVAILABLE" });
  eligible.mockResolvedValueOnce(false);
  expect(await submit()).toEqual({ ok: false, code: "ROOM_UNAVAILABLE" });
  expect(writes).toHaveLength(n);
  expect(rooms.view(host.id)).toEqual(before);
  expect((await submit()).ok).toBe(true);
});

for (const type of ["ready", "again"]) {
  it(`${type} 终检异常和非布尔放行不隔离房间，准备和再开均传确认人`, async () => {
    const { rooms, host, players, eligible, writes, request } = await full("x1", type);
    const n = writes.length;
    const submit = () => rooms.command(host, request, online);
    eligible.mockResolvedValueOnce({ ok: true });
    eligible.mockRejectedValueOnce(Error("旁席核验失败"));
    for (let i = 0; i < 2; i++) {
      expect(await submit()).toEqual({ ok: false, code: "ROOM_UNAVAILABLE" });
      expect(writes).toHaveLength(n);
      rooms.assertRestored();
    }
    expect((await submit()).ok).toBe(true);
    expect(eligible).toHaveBeenLastCalledWith(
      players.map((p) => p.id),
      expect.any(Function),
      { id: host.id, denied: expect.any(Function) },
    );
    expect(writes).toHaveLength(n + 1);
  });

  it(`${type} 全桌终检中关服只写停点`, async () => {
    const { rooms, host, eligible, writes, request } = await full("x1", type);
    const n = writes.length;
    const entered = Promise.withResolvers();
    const gate = Promise.withResolvers();
    eligible.mockImplementationOnce(() => {
      entered.resolve();
      return gate.promise;
    });
    const pending = rooms.command(host, request, online);
    await entered.promise;
    const pause = rooms.pause();
    gate.resolve(true);
    const outcome = await pending;
    await pause;
    expect(outcome).toEqual({ ok: false, code: "UNAVAILABLE" });
    expect(writes.slice(n).map((w) => w.event.kind)).toEqual(["pause"]);
    expect(writes.at(-1).record.snapshot.gameId).toBe(request.gameId);
  });
}

it("取消准备查回执期间关服，不追加准备事件", async () => {
  const { rooms, players, eligible, writes, journal, request } = await full("x1", "ready");
  const n = writes.length;
  eligible.mockClear();
  const entered = Promise.withResolvers();
  const gate = Promise.withResolvers();
  journal.receipt = () => {
    entered.resolve();
    return gate.promise;
  };
  const pending = rooms.command(players[1], { ...request, ready: false }, online);
  await entered.promise;
  const pause = rooms.pause();
  gate.resolve(null);
  const outcome = await pending;
  await pause;
  expect(outcome).toEqual({ ok: false, code: "UNAVAILABLE" });
  expect(eligible).not.toHaveBeenCalled();
  expect(writes.slice(n).map((w) => w.event.kind)).toEqual(["pause"]);
  expect(writes.at(-1).record.snapshot.members[1].ready).toBe(true);
});

it("终检通过后提交时换端，已提交回执只供当前合法连接重读", async () => {
  const { rooms, host, eligible, writes, journal, request } = await full("x1", "ready");
  const n = writes.length;
  const save = journal.save;
  let active = true;
  journal.save = async (write) => {
    await save(write);
    active = false;
  };
  const send = () => rooms.command(host, request, () => active);
  eligible.mockClear();
  await send();
  expect(await send()).toEqual({ ok: false, code: "UNAUTHORIZED" });
  active = true;
  expect(await send()).toMatchObject({ ok: true, room: { phase: "playing" } });
  expect(await rooms.command(host, { ...request, ready: false }, online)).toEqual({
    ok: false,
    code: "BAD_COMMAND",
  });
  expect(writes).toHaveLength(n + 1);
  expect(eligible).toHaveBeenCalledTimes(1);
});

for (const type of ["ready", "again"]) {
  it(`${type} 确认撤权只撤对应旧准备，单笔持久化并通知，恢复资格后仍要本人重选`, async () => {
    const { rooms, players, host, writes, journal, eligible, request } = await full("m2", type);
    const [, revoked, , other] = players;
    const before = rooms.view(host.id);
    const n = writes.length;
    rooms.onChange = vi.fn();
    eligible.mockClear().mockImplementationOnce(async (_, __, { denied }) => {
      denied(revoked.id);
      denied(revoked.id);
      denied(other.id);
      return false;
    });
    expect(await rooms.command(host, request, online)).toEqual({
      ok: false,
      code: "ROOM_UNAVAILABLE",
    });
    const after = rooms.view(host.id);
    expect(after).toEqual({
      ...before,
      version: before.version + 1,
      readyEpoch: before.readyEpoch + 1,
      members: before.members.map((m) => ({ ...m, ready: m.seat === 2 })),
    });
    expect(writes).toHaveLength(n + 1);
    expect(writes.at(-1)).toMatchObject({
      event: { kind: "ready", gameId: request.gameId },
      record: { snapshot: { readyEpoch: after.readyEpoch } },
      receipts: [],
    });
    expect(writes.at(-1).record.snapshot.members.map((m) => m.ready)).toEqual([
      false,
      false,
      true,
      false,
    ]);
    expect(rooms.onChange).toHaveBeenCalledExactlyOnceWith(players.map((p) => p.id));
    expect(await journal.receipt(host.id, request.actionId)).toBeNull();
    expect(await rooms.command(host, request, online)).toEqual({ ok: false, code: "STALE" });
    // 旧准备已经成功过，重读同号只能返回撤销后的当前投影，不能恢复以前的勾选。
    const prior = writes.findLast(
      (w) => w.event.kind === type && w.receipts[0]?.owner === revoked.id,
    );
    const replay = await rooms.command(
      revoked,
      { ...request, actionId: prior.receipts[0].actionId },
      online,
    );
    expect(replay).toEqual({ ok: true, room: { ...after, self: 1 } });
    expect(writes).toHaveLength(n + 1);
    const confirm = (p) =>
      rooms.command(
        p,
        { ...request, readyEpoch: after.readyEpoch, actionId: randomUUID() },
        online,
      );
    expect((await confirm(host)).room.phase).toBe(before.phase);
    expect((await confirm(other)).room.phase).toBe(before.phase);
    const checks = type === "again" ? 3 : 1;
    expect(eligible).toHaveBeenCalledTimes(checks);
    expect((await confirm(revoked)).room.phase).toBe("playing");
    expect(eligible).toHaveBeenCalledTimes(checks + 1);
  });

  it(`${type} 终检耗时六秒不扣首手时间，排队轮询不抢先结算`, async () => {
    const { rooms, host, writes, eligible, request, advance } = await full("x1", type);
    const at = writes.at(-1).event.at + 6000;
    const entered = Promise.withResolvers();
    const gate = Promise.withResolvers();
    eligible.mockImplementationOnce(() => {
      entered.resolve();
      return gate.promise;
    });
    const pending = rooms.command(host, request, online);
    await entered.promise;
    advance(3000);
    const pulse = rooms.pulse();
    advance(3000);
    gate.resolve(true);
    const started = await pending;
    await pulse;
    expect(started.room.frame.clock).toEqual({ now: at, deadline: at + 1, version: 1 });
    expect(writes.at(-1)).toMatchObject({
      event: { at, kind: type },
      record: { snapshot: { at } },
    });
    await rooms.pulse();
    expect(rooms.view(host.id).phase).toBe("playing");
    advance(1);
    await rooms.pulse();
    expect(rooms.view(host.id).phase).toBe("finished");
  });

  it(`${type} 旧端超时断开，迟到放行不得再开局或写成功回执`, async () => {
    const { rooms, host, writes, eligible, journal, request, advance } = await full("x1", type);
    const n = writes.length;
    let current = true;
    const entered = Promise.withResolvers();
    const gate = Promise.withResolvers();
    eligible.mockImplementationOnce(() => {
      entered.resolve();
      return gate.promise;
    });
    const pending = rooms.command(host, request, () => current);
    await entered.promise;
    advance(8001);
    current = false;
    const offline = rooms.presence(host.id, false);
    gate.resolve(true);
    expect(await pending).toEqual({ ok: false, code: "UNAUTHORIZED" });
    await offline;
    expect(writes.slice(n).map((w) => w.event.kind)).toEqual(["presence"]);
    expect(rooms.view(host.id).gameId).toBe(request.gameId);
    expect(await journal.receipt(host.id, request.actionId)).toBeNull();
  });
}

it("开局写入期间墙钟回拨，排在其后的在线变更不得写回较早时刻", async () => {
  const { rooms, host, writes, eligible, journal, request, advance } = await full("x1", "ready");
  eligible.mockImplementationOnce(async () => {
    advance(6000);
    return true;
  });
  const save = journal.save;
  let offline;
  journal.save = async (w) => {
    if (w.event.kind === "ready") {
      advance(-50);
      offline = rooms.presence(host.id, false);
    }
    await save(w);
  };
  expect((await rooms.command(host, request, online)).ok).toBe(true);
  await offline;
  expect(writes.slice(-2).map(({ event }) => [event.kind, event.at])).toEqual([
    ["ready", 6000],
    ["presence", 6000],
  ]);
  expect(rooms.view(host.id).frame.clock).toEqual({ now: 6000, deadline: 6001, version: 1 });
});

it("离桌仍有在局保座时建房本地拒绝，终局释放后同号可建", async () => {
  const { rooms, host, eligible, request, advance, writes } = await full("d1", "ready");
  const { room } = await rooms.command(host, request, online);
  const left = await rooms.command(
    host,
    { type: "leave", actionId: randomUUID(), roomId: room.roomId, gameId: room.gameId },
    online,
  );
  expect(left).toEqual({ ok: true, room: null });
  expect(writes.at(-1).record.snapshot.held).toEqual([{ id: host.id, seat: 0 }]);
  const n = writes.length;
  const action = createRequest("x1");
  eligible.mockClear();
  expect(await rooms.command(host, action, online)).toEqual({
    ok: false,
    code: "ROOM_UNAVAILABLE",
  });
  expect(writes).toHaveLength(n);
  expect(eligible).not.toHaveBeenCalled();
  advance(1);
  await rooms.pulse();
  expect((await rooms.command(host, action, online)).room.game).toBe("x1");
  expect(eligible).toHaveBeenCalledTimes(1);
});

it.each(["ready", "again"])(
  "%s 短断只留同会话确认，等人期间不扣最后一票，恢复后仍由在线席确认",
  async (type) => {
    const { rooms, players, eligible, request, advance } = await full("d1", type, 2);
    const [first, second, last] = players;
    const confirmed = () => rooms.view(first.id).members.map((m) => m.ready);
    eligible.mockClear();
    await rooms.presence(first.id, false, "第一席会话");
    expect(confirmed()).toEqual([true, true, false]);
    expect(await rooms.command(last, request, online)).toEqual({
      ok: false,
      code: "ROOM_UNAVAILABLE",
    });
    advance(25000);
    await rooms.presence(first.id, true, "第一席会话");
    expect(confirmed()).toEqual([true, true, false]);
    expect(rooms.view(second.id).readyEpoch).toBe(request.readyEpoch);
    expect(eligible).not.toHaveBeenCalled();
    expect((await rooms.command(last, request, online)).room.phase).toBe("playing");
    expect(eligible).toHaveBeenCalledTimes(1);
  },
);

it("断线后重新登录不继承另一会话的意向，不影响旁席已确认", async () => {
  const { rooms, players, request } = await full("d1", "ready", 2);
  const [first, second] = players;
  await rooms.presence(first.id, false, "原会话");
  await rooms.presence(first.id, true, "新会话");
  expect(rooms.view(second.id).members.map((m) => m.ready)).toEqual([false, true, false]);
  expect(rooms.view(second.id).readyEpoch).toBe(request.readyEpoch + 1);
});

it("未准备席短断不清他人确认，离线不能开局，回来仍需本人准备", async () => {
  const { rooms, players, eligible, request, advance } = await full("d1", "ready", 2);
  const last = players[2];
  eligible.mockClear();
  for (const ms of [100, 5000, 30000]) {
    await rooms.presence(last.id, false);
    advance(ms);
    const view = rooms.view(last.id);
    expect(view.members.map((m) => m.ready)).toEqual([true, true, false]);
    expect(view.readyEpoch).toBe(request.readyEpoch);
    expect(view.members[2].online).toBe(false);
    expect(await rooms.command(last, request, online)).toEqual({ ok: false, code: "UNAUTHORIZED" });
    await rooms.presence(last.id, true);
    expect(rooms.view(last.id).phase).toBe("waiting");
  }
  expect(eligible).not.toHaveBeenCalled();
  expect((await rooms.command(last, request, online)).room.phase).toBe("playing");
  expect(eligible).toHaveBeenCalledTimes(1);
});

it.each(Object.keys(sizes))(
  "%s 连续三次再开，非末位只查本人，末位仅查全桌，重读不重查",
  async (game) => {
    const { rooms, players, eligible, request, host, advance, confirmation } = await full(
      game,
      "ready",
    );
    const ids = players.map((p) => p.id);
    const games = new Set([(await rooms.command(host, request, online)).room.gameId]);
    for (let round = 0; round < 3; round++) {
      advance(1);
      await rooms.pulse();
      expect(rooms.view(host.id).phase).toBe("finished");
      for (const [index, p] of players.entries()) {
        const last = index === players.length - 1;
        eligible.mockClear();
        const c = confirmation("again");
        const submit = () => rooms.command(p, c, online);
        const reply = await submit();
        expect(reply.room.phase).toBe(last ? "playing" : "finished");
        expect(await submit()).toEqual(reply);
        expect(eligible).toHaveBeenCalledTimes(1);
        expect(eligible.mock.calls[0][0]).toEqual(last ? ids : [p.id]);
        if (last) {
          expect(eligible.mock.calls[0][2].id).toBe(p.id);
          games.add(reply.room.gameId);
        }
      }
    }
    expect(games.size).toBe(4);
  },
);

it("再开先拒本地过期，非末位限流或换端不占确认，少人回等待也只查一次", async () => {
  const { rooms, players, eligible, writes, request, host, advance, confirmation } = await full(
    "x1",
    "ready",
  );
  await rooms.command(host, request, online);
  eligible.mockClear();
  expect(await rooms.command(host, confirmation("again"), online)).toEqual({
    ok: false,
    code: "STALE",
  });
  advance(1);
  await rooms.pulse();
  const c = confirmation("again");
  let active = true;
  const submit = () => rooms.command(host, c, () => active);
  expect(await rooms.command(host, { ...c, readyEpoch: c.readyEpoch + 1 }, online)).toEqual({
    ok: false,
    code: "STALE",
  });
  expect(eligible).not.toHaveBeenCalled();
  const n = writes.length;
  eligible.mockImplementationOnce(async (_, limited) => {
    limited(37);
    return false;
  });
  expect(await submit()).toEqual({ ok: false, code: "RATE_LIMITED", retryAfterSeconds: 37 });
  eligible.mockImplementationOnce(async () => {
    active = false;
    return true;
  });
  expect(await submit()).toEqual({ ok: false, code: "UNAUTHORIZED" });
  expect(writes).toHaveLength(n);
  expect(eligible.mock.calls.map(([ids]) => ids)).toEqual([[host.id], [host.id]]);
  active = true;
  await rooms.command(
    players[1],
    { type: "leave", roomId: c.roomId, gameId: c.gameId, actionId: randomUUID() },
    online,
  );
  eligible.mockClear();
  expect(await submit()).toEqual({ ok: false, code: "STALE" });
  expect(eligible).not.toHaveBeenCalled();
  const back = await rooms.command(host, confirmation("again"), online);
  expect(back.room.phase).toBe("waiting");
  expect(eligible.mock.calls.map(([ids]) => ids)).toEqual([[host.id]]);
});

// 一份结算状态中的提议。准备、同意换桌各自独立，只有最后一个有效答复才换玩法。
async function settled(game) {
  const area = { guildId: "101", channelId: "102", parentId: "103" };
  const t = await full(game, "ready", 0, area);
  const { rooms, host, request, advance, players, confirmation } = t;
  expect((await rooms.command(host, request, online)).room.phase).toBe("playing");
  advance(1);
  await rooms.pulse();
  expect(rooms.view(host.id).phase).toBe("finished");
  const choose = (game, accept = true) => ({ ...confirmation("change"), game, accept });
  const vote = (seat, game, accept, authority = online) =>
    rooms.command(players[seat], choose(game, accept), authority);
  return { ...t, area, choose, vote };
}
it("结算换游戏由房主发起，全员确认才回原房等候，旧局号及旧答复不能重选", async () => {
  const { rooms, players, host, area, choose, vote, confirmation, eligible, writes } =
    await settled("m2");
  eligible.mockClear();
  const before = rooms.view(host.id);
  expect((await vote(1, "m1")).ok).toBe(false);
  expect((await vote(0, "m2")).ok).toBe(false);
  expect((await vote(0, "x1")).ok).toBe(false);
  expect((await vote(0, "fog")).ok).toBe(false);
  expect(rooms.view(host.id)).toEqual(before);
  const request = choose("m1");
  const offered = await rooms.command(host, request, online);
  expect(offered.room).toMatchObject({
    phase: "finished",
    game: "m2",
    change: { game: "m1", approved: [0] },
  });
  expect(await rooms.command(host, request, online)).toEqual(offered);
  expect((await vote(1, "d1")).ok).toBe(false);
  const intents = players.slice(1).map(() => choose("m1"));
  const chosen = await Promise.all(
    intents.map((input, i) => rooms.command(players[i + 1], input, online)),
  );
  expect(chosen.every((r) => r.ok)).toBe(true);
  const now = rooms.view(host.id);
  expect(now).toMatchObject({
    phase: "waiting",
    game: "m1",
    roomId: before.roomId,
    gameId: null,
    host: before.host,
    locator: null,
  });
  expect(now.epoch).toBeGreaterThan(before.epoch);
  expect(now.change).toBeUndefined();
  expect(now.members.every((p) => p.online && !p.ready)).toBe(true);
  expect(rooms.directory(() => 4).seat(host.id).source).toEqual(area);
  const count = writes.length;
  const replay = await rooms.command(players[3], intents[2], online);
  expect(replay.room).toEqual(rooms.view(players[3].id));
  expect(writes).toHaveLength(count);
  expect(eligible).not.toHaveBeenCalled();
  for (const p of players)
    expect((await rooms.command(p, confirmation("ready"), online)).ok).toBe(true);
  expect(rooms.view(host.id)).toMatchObject({
    phase: "playing",
    game: "m1",
    roomId: before.roomId,
  });
  expect(rooms.view(host.id).gameId).not.toBe(before.gameId);
  expect(eligible).toHaveBeenCalledTimes(1);
  await rooms.pause();
});
it("房主撤回、成员拒绝及再开先于旧提议，保持原桌人员和结算", async () => {
  const { rooms, players, host, confirmation, choose, vote } = await settled("x1");
  const before = rooms.view(host.id);
  for (const seat of [0, 1]) {
    expect((await vote(0, "m2")).ok).toBe(true);
    const old = choose("m2");
    expect((await vote(seat, "m2", false)).ok).toBe(true);
    expect((await vote(0, "m2")).ok).toBe(true);
    expect((await rooms.command(players[1], old, online)).ok).toBe(false);
    const again = await rooms.command(players[1], confirmation("again"), online);
    expect(again.room.change).toBeUndefined();
    expect(again.room).toMatchObject({
      phase: "finished",
      game: "x1",
      roomId: before.roomId,
      gameId: before.gameId,
    });
    expect(again.room.members).toHaveLength(2);
  }
  expect((await rooms.command(host, confirmation("again"), online)).room.phase).toBe("playing");
  await rooms.pause();
});
it("拒绝超额或失效提议，断线不代投，离席取消；人数不足换完只在原处补位", async () => {
  const { rooms, players, host, choose, vote } = await settled("m1");
  const { roomId, gameId } = rooms.view(host.id);
  const closed = Object.assign(() => true, { mayStart: () => false });
  expect((await vote(0, "m2", true, closed)).ok).toBe(false);
  expect((await vote(0, "m2")).ok).toBe(true);
  const stale = choose("m2");
  const exit = async (i) =>
    rooms.command(players[i], { type: "leave", roomId, gameId, actionId: randomUUID() }, online);
  expect((await exit(1)).ok).toBe(true);
  expect(rooms.view(host.id).change).toBeUndefined();
  expect((await rooms.command(players[2], stale, online)).ok).toBe(false);
  expect((await vote(0, "x1")).ok).toBe(false);
  expect((await vote(0, "m2")).ok).toBe(true);
  expect((await vote(2, "m2")).ok).toBe(true);
  await rooms.presence(players[2].id, false, "same");
  expect((await vote(3, "m2")).ok).toBe(false);
  expect(rooms.view(host.id).change.approved).toEqual([0, 2]);
  await rooms.presence(players[2].id, true, "same");
  expect((await vote(3, "m2", true, closed)).ok).toBe(false);
  expect(rooms.view(host.id).gameId).toBe(gameId);
  const changed = await vote(3, "m2");
  expect(changed.room).toMatchObject({ roomId, game: "m2", phase: "waiting", gameId: null });
  expect(changed.room.members.map((m) => m.seat)).toEqual([0, 1, 2]);
  expect(rooms.directory(() => 3).seat(host.id).digest).toEqual(expect.any(String));
  await rooms.pause();
});

it("换游戏末席回执丢失，停机恢复只对本人确认，原帖、原队和新房型可继续使用", async () => {
  const { rooms, players, host, area, choose, vote, journal, writes } = await settled("x1");
  const room = rooms.view(host.id);
  await vote(0, "d1");
  const final = choose("d1");
  const player = players[1];
  const stale = Object.assign(() => true, { confirmMember: () => undefined });
  expect((await rooms.command(player, final, stale)).ok).toBe(false);
  expect(rooms.view(host.id).gameId).toBe(room.gameId);
  expect(await journal.receipt(player.id, final.actionId)).toBeNull();
  const authorized = Object.assign(() => true, {
    confirmMember: (id) => players.find((p) => p.id === id),
  });
  const ok = await rooms.command(player, final, authorized);
  expect(ok.room).toMatchObject({
    phase: "waiting",
    roomId: room.roomId,
    game: "d1",
    gameId: null,
  });
  await rooms.pause();
  const saved = writes.at(-1).record;
  const restored = create({ ...journal, load: async () => [saved] }, () => 100, online, true);
  await restored.start();
  restored.assertRestored();
  for (const p of players) await restored.presence(p.id, true);
  const n = writes.length;
  const sync = (p) =>
    restored.command(
      p,
      { type: "sync" },
      Object.assign(() => true, { receipt: final.actionId }),
    );
  expect(await sync(player)).toMatchObject({
    ok: true,
    receipt: "confirmed",
    room: { roomId: room.roomId, phase: "waiting", game: "d1", self: 1 },
  });
  expect(await sync(host)).toMatchObject({
    ok: true,
    receipt: "missing",
    room: { roomId: room.roomId, self: 0 },
  });
  expect((await restored.command(player, final, online)).room).toEqual(restored.view(player.id));
  expect(writes.length).toBe(n);
  expect(restored.view(player.id).change).toBeUndefined();
  expect(restored.directory(() => 2).seat(host.id)).toMatchObject({
    roomId: room.roomId,
    game: "d1",
    capacity: 3,
    source: area,
    members: 2,
    host: true,
  });
  await restored.pause();
});

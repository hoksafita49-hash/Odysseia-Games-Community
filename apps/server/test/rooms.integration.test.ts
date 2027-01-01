import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { Writable } from "node:stream";
import { bluffEngine } from "@odysseia/bluff-deck";
import { webPaths } from "@odysseia/core";
import { type RoomReply, roomEvents } from "@odysseia/core/room";
import type { WebAuthBridge } from "@odysseia/core/server";
import { ensureAccount, migrate, openPool } from "@odysseia/database";
import { roomJournal } from "@odysseia/database/rooms";
import type { Action, Seat } from "@odysseia/game-sdk";
import { io, type Socket } from "socket.io-client";
import { expect, it, vi } from "vitest";
import { connectServices } from "../src/index.js";
import { hash, PrivateRooms } from "../src/rooms.js";
import { isolatedConfig, setupBoth } from "./isolated-config.js";
import { engine } from "./room-fixture.js";

it("四个独立连接由可信会话落座，错源、跨房、旧连接与过期会话不能控制新席位", async ({
  onTestFinished,
}) => {
  // 走已构建的服务端包和数据库包，避免源码检查掩盖缺件或两包版本不一致。
  const load = createRequire(import.meta.url);
  const built: typeof import("@odysseia/server") = load("@odysseia/server");
  const config = await isolatedConfig(onTestFinished);
  const pool = openPool(config.database);
  const services = built.connectServices(config);
  if (!services.auth) throw Error("缺少存储");
  const auth = services.auth;
  const unused = async (): Promise<never> => {
    throw Error("不允许外部授权");
  };
  let roles = true;
  const bridge: WebAuthBridge & {
    profile(cookie: string | undefined): ReturnType<WebAuthBridge["session"]>;
  } = {
    kind: "fixture",
    begin: unused,
    complete: unused,
    finish: unused,
    logout: unused,
    async session(input) {
      if (!roles) return { ok: false, code: "ROLE_REQUIRED" };
      return this.profile(input.cookie);
    },
    async originalSeat({ cookie }) {
      return { decision: await this.profile(cookie) };
    },
    async profile(cookie: string | undefined) {
      const current = cookie && (await auth.read(hash(cookie)));
      return current
        ? {
            ok: true,
            target: "home",
            identity: {
              displayName: "合成身份",
              avatarUrl: null,
              discordId: current.discordId,
              guildId: "111",
              roleIds: ["222"],
              policyVersion: 1,
            },
          }
        : { ok: false, code: "SESSION_EXPIRED" };
    },
    async inspect(input) {
      return { decision: await this.session(input) };
    },
  };
  const sockets: Socket[] = [];
  const app = built.buildServer(
    config,
    services,
    bridge,
    new Writable({
      write(_c, _e, done) {
        done();
      },
    }),
    {
      ...engine,
      leave: (s) => ({ state: { ...s, count: s.count + 1 }, events: [{ type: "test" }] }),
    },
  );
  try {
    const checks = services.sessionChecks;
    if (!checks) throw Error("服务端产物缺少会话终检通知");
    const { watch } = checks;
    let checkedTables = 0;
    checks.watch = (keys) => {
      if (new Set(keys).size === 4) checkedTables++;
      return watch(keys);
    };
    await migrate(pool);
    const endpoint = await app.listen({ host: "127.0.0.1", port: 0 });
    const make = async () => {
      const value = randomBytes(32).toString("base64url");
      const discordId = randomBytes(8).readBigUInt64LE().toString();
      await auth.issue({
        discordId,
        expected: null,
        session: {
          sessionHash: hash(value),
          idleUntil: Date.now() + 60000,
          expiresAt: Date.now() + 90000,
          payloadBox: "test",
        },
      });
      const origin = config.origin;
      const boot = await app.inject({
        method: "POST",
        url: webPaths.bootstrap,
        headers: { origin },
      });
      const pre = boot.cookies.find((c) => c.name === "od_pre")?.value;
      const cookie = `od_pre=${pre}; od_session=${value}`;
      const csrfToken = boot.json().csrfToken;
      const connect = (source = origin, token = csrfToken, takeover = false) =>
        new Promise<Socket>((resolve, reject) => {
          const s = io(endpoint, {
            transports: ["websocket"],
            forceNew: true,
            reconnection: false,
            timeout: 2500,
            auth: { csrfToken: token, takeover },
            extraHeaders: { origin: source, cookie },
          });
          sockets.push(s);
          s.once("connect", () => resolve(s));
          s.once("connect_error", () => reject(Error("连接拒绝")));
        });
      const join = async (locator: string) => {
        const headers = { origin, cookie, "x-csrf-token": csrfToken };
        const located = await app.inject({
          method: "POST",
          url: webPaths.locate,
          headers,
          payload: { version: 1, locator },
        });
        const ref = located.json().invitationRef;
        const restore = () =>
          app.inject({
            method: "POST",
            url: webPaths.restore,
            headers: { ...headers, "x-invitation-ref": ref },
          });
        const result = await restore();
        expect((await restore()).statusCode).toBe(403);
        return result.statusCode;
      };
      return {
        connect,
        join,
        session: () => app.inject({ url: webPaths.session, headers: { cookie } }),
        ban: () =>
          pool.query(
            "UPDATE account SET banned_until=now()+interval '1 minute' WHERE discord_id=$1",
            [discordId],
          ),
        watch: () => watch([hash(value)]),
        revoke: () => auth.revoke(hash(value)),
      };
    };
    const send = async (s: Socket, input: unknown): Promise<RoomReply> =>
      s.timeout(3000).emitWithAck(roomEvents.command, input);
    const host = await make();
    await expect(host.connect("http://invalid.example")).rejects.toThrow("连接拒绝");
    await expect(host.connect(config.origin, "bad")).rejects.toThrow("连接拒绝");
    const first = await host.connect();
    const create = { type: "create", actionId: randomUUID(), turnMs: 20000 };
    const made = await send(first, create);
    if (!made.ok || !made.room?.locator) throw Error("未能创建私人房");
    const { locator, roomId } = made.room;
    const peers = [first];
    const guests: (typeof host)[] = [];
    for (let i = 1; i <= 3; i++) {
      const guest = await make();
      guests.push(guest);
      expect(await guest.join(locator)).toBe(200);
      const socket = await guest.connect();
      peers.push(socket);
      expect(await send(socket, { type: "sync" })).toMatchObject({
        ok: true,
        room: { self: i, locator: null },
      });
    }
    expect(await (await make()).join(locator)).toBe(403);
    await expect(host.connect()).rejects.toThrow("连接拒绝");
    expect(first.connected).toBe(true);
    const next = await host.connect(config.origin, undefined, true);
    await vi.waitFor(() => expect(first.connected).toBe(false));
    peers[0] = next;
    const waiting = await send(next, { type: "sync" });
    if (!waiting.ok || !waiting.room) throw Error("未能读取准备轮次");
    for (const s of peers)
      expect(
        (
          await send(s, {
            type: "ready",
            readyEpoch: waiting.room.readyEpoch,
            roomId,
            gameId: null,
            ready: true,
            actionId: randomUUID(),
          })
        ).ok,
      ).toBe(true);
    const game = await send(next, { type: "sync" });
    if (!game.ok || !game.room) throw Error("缺少对局");
    expect(game.room.phase).toBe("playing");
    expect(checkedTables).toBe(1);
    expect(JSON.stringify(game.room.game)).not.toContain("only-1");
    expect(
      (await pool.query("SELECT 1 FROM private_seat WHERE room_id=$1", [roomId])).rowCount,
    ).toBe(4);
    const departing = peers[3];
    if (!departing) throw Error("缺少离席对照");
    const leave = { type: "leave", actionId: randomUUID(), roomId, gameId: game.room.gameId };
    expect(await send(departing, leave)).toEqual({ ok: true, room: null });
    expect(await send(departing, leave)).toEqual({ ok: true, room: null });
    expect(await send(departing, { ...create, actionId: randomUUID() })).toEqual({
      ok: false,
      code: "ROOM_UNAVAILABLE",
    });
    const seats = async () =>
      (
        await pool.query<{ seat: number }>(
          "SELECT seat FROM private_seat WHERE room_id=$1 ORDER BY seat",
          [roomId],
        )
      ).rows.map((row: { seat: number }) => row.seat);
    expect(await seats()).toEqual([0, 1, 2, 3]);
    roles = false;
    const refused = await host.session();
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error.code).toBe("ROLE_REQUIRED");
    expect(refused.headers["set-cookie"]).toBeUndefined();
    const outsider = await make();
    await expect(outsider.connect()).rejects.toThrow("连接拒绝");
    const banned = guests[0];
    if (!banned) throw Error("缺少在局对照");
    await banned.ban();
    await expect(banned.connect(config.origin, undefined, true)).rejects.toThrow("连接拒绝");
    // 撤组后只能恢复已离线的本人原局。即使显式请求接管，也不能挤走仍在线的玩家。
    await expect(host.connect(config.origin, undefined, true)).rejects.toThrow("连接拒绝");
    expect(await send(next, { type: "sync" })).toMatchObject({
      ok: true,
      room: { roomId, gameId: game.room.gameId, phase: "playing", self: 0 },
    });
    const observer = peers[2];
    if (!observer) throw Error("缺少留桌旁席");
    next.disconnect();
    await vi.waitFor(async () => {
      const view = await send(observer, { type: "sync" });
      if (!view.ok || view.room?.gameId !== game.room?.gameId) throw Error("旁席未同步原局");
      expect(view.room?.members.find((m) => m.seat === 0)?.online).toBe(false);
    });
    const restored = await host.connect();
    expect(await send(restored, { type: "create", actionId: randomUUID(), turnMs: 20000 })).toEqual(
      { ok: false, code: "UNAUTHORIZED" },
    );
    expect(
      await send(restored, {
        type: "again",
        readyEpoch: game.room.readyEpoch,
        roomId,
        gameId: game.room.gameId,
        actionId: randomUUID(),
      }),
    ).toEqual({ ok: false, code: "UNAUTHORIZED" });
    expect(await send(restored, { type: "sync" })).toMatchObject({
      ok: true,
      room: { roomId, gameId: game.room.gameId, phase: "playing", self: 0 },
    });
    const finished = await send(restored, {
      type: "act",
      roomId,
      gameId: game.room.gameId,
      actionId: randomUUID(),
      expectedVersion: game.room.stateVersion + 1,
      action: { type: "challenge" },
    });
    if (!finished.ok || !finished.room) throw Error("未能完成本局");
    expect(finished).toMatchObject({
      ok: true,
      room: { phase: "finished", stateVersion: game.room.stateVersion + 2 },
    });
    expect(await seats()).toEqual([0, 1, 2]);
    expect(
      await send(restored, {
        type: "again",
        roomId,
        gameId: game.room.gameId,
        readyEpoch: finished.room.readyEpoch,
        actionId: randomUUID(),
      }),
    ).toEqual({ ok: false, code: "UNAUTHORIZED" });
    roles = true;
    expect(await send(departing, { ...create, actionId: randomUUID() })).toMatchObject({
      ok: true,
      room: { phase: "waiting" },
    });
    roles = false;
    expect(first.connected || next.connected).toBe(false);
    // 留两份正在核验的读取，实库注销提交后只应通知命中的那份。
    const current = host.watch();
    const separate = outsider.watch();
    try {
      expect(current.current()).toBe(true);
      await host.revoke();
      expect(current.current()).toBe(false);
      expect(separate.current()).toBe(true);
    } finally {
      current.close();
      separate.close();
    }
    expect(await send(restored, { type: "sync" })).toEqual({ ok: false, code: "UNAUTHORIZED" });
    await expect(host.connect(config.origin, undefined, true)).rejects.toThrow("连接拒绝");
  } finally {
    for (const s of sockets) s.disconnect();
    await app.close();
    await pool.end();
  }
}, 25000);

it("两个并发服务在同一测试库各自只恢复自己的房间", async ({ onTestFinished }) => {
  const setup = async () => {
    const config = await isolatedConfig(onTestFinished);
    const pool = openPool(config.database);
    onTestFinished(() => pool.end());
    await migrate(pool);
    const services = connectServices(config);
    onTestFinished(() => services.close());
    const journal = services.rooms;
    if (!journal) throw Error("缺少房间存储");
    const id = await ensureAccount(pool, { discordId: "123456789123456789", guildId: "111" });
    const rooms = new PrivateRooms(engine, journal);
    await rooms.start();
    const made = await rooms.command(
      { id, displayName: "隔离席位" },
      { type: "create", turnMs: 20000, actionId: randomUUID() },
    );
    if (!made.ok || !made.room) throw Error("独立房间创建失败");
    await rooms.pause();
    return { journal, id, roomId: made.room.roomId };
  };
  const [a, b] = await setupBoth(setup);
  expect(a.id).not.toBe(b.id);
  expect(a.roomId).not.toBe(b.roomId);
  await Promise.all(
    [a, b].map(async (self) => {
      const other = self === a ? b : a;
      expect((await self.journal.load()).map((row) => row.id)).toEqual([self.roomId]);
      const restored = new PrivateRooms(engine, self.journal);
      await restored.start();
      expect(restored.view(self.id)?.roomId).toBe(self.roomId);
      expect(restored.view(other.id)).toBeNull();
    }),
  );
}, 20000);

it("初次建房保存返回异常，按原事务查证，已回收的历史回执不能复活", async ({ onTestFinished }) => {
  const config = await isolatedConfig(onTestFinished);
  const pool = openPool(config.database);
  onTestFinished(() => pool.end());
  await migrate(pool);
  const services = connectServices(config);
  onTestFinished(() => services.close());
  const journal = services.rooms;
  if (!journal) throw Error("缺少房间存储");
  const player = {
    id: await ensureAccount(pool, { discordId: "23123456789", guildId: "111" }),
    displayName: "合成席位",
  };
  const save = journal.save;
  const input = { type: "create", turnMs: 20000, actionId: randomUUID() } as const;
  const rooms = new PrivateRooms(engine, journal);
  await rooms.start();
  journal.save = async () => {
    throw Error("提交前中止");
  };
  await expect(rooms.command(player, input)).rejects.toThrow("提交前中止");
  journal.save = async (change) => {
    await save(change);
    throw Error("提交后返回异常");
  };
  const result = await rooms.command(player, input);
  journal.save = save;
  if (!result.ok || !result.room) throw Error("未恢复原房");
  const record = (await journal.load())[0];
  if (!record) throw Error("缺少原房");
  expect(await rooms.command(player, input)).toMatchObject({
    ok: true,
    room: { roomId: result.room.roomId, version: 1 },
  });
  expect((await pool.query("SELECT count(*)::int AS n FROM private_receipt")).rows).toEqual([
    { n: 1 },
  ]);
  expect(
    (
      await rooms.command(player, {
        type: "leave",
        roomId: record.id,
        gameId: null,
        actionId: randomUUID(),
      })
    ).ok,
  ).toBe(true);
  await expect(journal.receipt(player.id, input.actionId, record)).rejects.toThrow(
    "建房记录待核对",
  );
  expect(await rooms.command(player, input)).toEqual({ ok: true, room: null });
  expect(await journal.load()).toEqual([]);
}, 20000);

it("Y-R4 真实淘汰席退出后跨日恢复暗牌窗，保留占席至唯一终局", async ({ onTestFinished }) => {
  const config = await isolatedConfig(onTestFinished);
  const pool = openPool(config.database);
  onTestFinished(() => pool.end());
  await migrate(pool);

  const fixed: typeof bluffEngine = {
    ...bluffEngine,
    init: (input, ctx) => bluffEngine.init(input, { ...ctx, random: () => 0 }),
    reduce: (s, cmd, ctx) => bluffEngine.reduce(s, cmd, { ...ctx, random: () => 0 }),
  };
  const makePlayer = async (i: Seat) => ({
    id: await ensureAccount(pool, {
      discordId: `23123456789000000${i}`,
      guildId: "111",
    }),
    displayName: `合成席${i}`,
  });
  const players = await Promise.all([makePlayer(0), makePlayer(1), makePlayer(2), makePlayer(3)]);
  const [a, b, c, d] = players;
  let now = 100000;
  const build = () => new PrivateRooms(fixed, roomJournal(pool), () => now);
  let rooms = build();
  await rooms.start();

  function view(i: Seat) {
    const v = rooms.view(players[i].id);
    assert.ok(v);
    return v;
  }

  const create = () => ({ type: "create", turnMs: 20000, actionId: randomUUID() }) as const;
  const made = await rooms.command(a, create());
  assert.ok(made.ok && made.room?.locator);
  const { roomId, locator } = made.room;
  for (const p of [b, c, d]) {
    assert.ok(await rooms.join(p, locator));
    await rooms.presence(p.id, true);
  }
  for (const p of players) {
    const ready = await rooms.command(p, {
      type: "ready",
      roomId,
      gameId: null,
      readyEpoch: view(0).readyEpoch,
      actionId: randomUUID(),
      ready: true,
    });
    assert.ok(ready.ok);
  }
  const gameId = view(0).gameId;
  assert.ok(gameId);

  async function act(i: Seat, type: Action["type"]) {
    const { game, stateVersion } = view(i);
    assert.ok(game && game.actor === i && game.legal.includes(type));
    let action: Action = { type: "challenge" };
    if (type === "play") {
      const card = game.hand.find((item) => item.rank === game.target);
      assert.ok(card);
      action = { type, cardIds: [card.id] };
    }
    now++;
    const command = {
      type: "act",
      actionId: randomUUID(),
      roomId,
      gameId,
      expectedVersion: stateVersion,
      action,
    } as const;
    const reply = await rooms.command(players[i], command);
    assert.ok(reply.ok && reply.room);
    assert.equal(reply.room.stateVersion, stateVersion + 1);
    return command;
  }

  const seats = async () =>
    (
      await pool.query<{ account_id: string; seat: number }>(
        "SELECT account_id,seat FROM private_seat WHERE room_id=$1 ORDER BY seat",
        [roomId],
      )
    ).rows;
  const receipt = async (owner: string, id: string) =>
    (
      await pool.query<{ room_id: string; revision: number; digest: string }>(
        `SELECT room_id,revision::int AS revision,digest
         FROM private_receipt WHERE account_id=$1 AND action_id=$2`,
        [owner, id],
      )
    ).rows;
  const occupied = players.map((p, seat) => ({ account_id: p.id, seat }));

  // A 出真牌，B 质疑后淘汰并主动停止观战。
  await act(0, "play");
  await act(1, "challenge");
  const eliminated = view(1);
  assert.ok(eliminated.game?.reveal?.eliminated);
  assert.equal(eliminated.game.reveal.penalized, 1);
  assert.deepEqual(eliminated.game.hand, []);
  const leave = { type: "leave", actionId: randomUUID(), roomId, gameId } as const;
  const empty = { ok: true, room: null };
  assert.deepEqual(await rooms.command(b, leave), empty);
  assert.deepEqual(await seats(), occupied);

  // C 合法出一张，D 处在尚未揭牌的质疑窗口。
  const played = await act(2, "play");
  const before = view(3);
  const cBefore = view(2);
  assert.ok(before.game && before.deadline !== null && cBefore.game);
  assert.equal(before.game.actor, 3);
  assert.deepEqual(before.game.last, { seat: 2, count: 1 });
  assert.equal(before.game.reveal, null);
  assert.ok(before.game.legal.includes("challenge"));
  assert.equal(before.game.hand.length, 5);
  assert.equal(cBefore.game.hand.length, 4);
  assert.equal(before.deadline - before.serverTime, 20000);
  assert.equal(before.stateVersion, 5);
  assert.equal(before.eventSeq, 5);
  const original = await receipt(c.id, played.actionId);
  assert.equal(original.length, 1);
  assert.equal(original[0]?.room_id, roomId);
  assert.equal(original[0]?.revision, before.version);

  // 已经过七秒且没有其他业务写入，停点必须保留剩余十三秒。
  now += 7000;
  const pausedAt = now;
  await rooms.pause();
  const saved = (
    await pool.query<{ data: unknown; pause_id: string; logical_at: number }>(
      `SELECT snapshot->'data' AS data,
              snapshot#>>'{stop,pauseId}' AS pause_id,
              (snapshot#>>'{stop,logicalAt}')::int AS logical_at
       FROM private_room WHERE id=$1 AND revision=$2`,
      [roomId, before.version + 1],
    )
  ).rows[0];
  assert.ok(saved?.pause_id);
  assert.equal(saved.logical_at, pausedAt);
  assert.deepEqual(await seats(), occupied);

  // 从 PostgreSQL 中实际保存的引擎快照独立生成公开投影。
  const pub = fixed.project(fixed.restore(saved.data), null);
  assert.deepEqual(pub, {
    round: 2,
    target: 7,
    actor: 3,
    players: [5, 0, 4, 5].map((count, seat) => ({
      seat,
      active: seat !== 1,
      count,
      risk: 10,
    })),
    last: { seat: 2, count: 1 },
    reveal: null,
    hand: [],
    legal: [],
  });

  // 更换运行时及 journal，唯一恢复来源是同一隔离模式的持久记录。
  now += 86400000;
  const resumeAt = now;
  rooms = build();
  await rooms.start();
  assert.deepEqual(await seats(), occupied);
  for (const p of [a, c, d]) await rooms.presence(p.id, true);
  await rooms.pulse();

  const restored = view(3);
  assert.equal(restored.roomId, roomId);
  assert.equal(restored.gameId, gameId);
  assert.equal(restored.phase, "playing");
  assert.equal(restored.self, 3);
  assert.equal(restored.serverTime, resumeAt);
  assert.equal(restored.deadline, resumeAt + 13000);
  assert.equal(restored.stateVersion, before.stateVersion);
  assert.equal(restored.eventSeq, before.eventSeq);
  assert.deepEqual(restored.game, before.game);
  assert.deepEqual(view(2).game, cBefore.game);
  assert.deepEqual(
    restored.members.map((m) => m.seat),
    [0, 2, 3],
  );

  // 三个本人视图共享公开内容，私牌互斥，只有 D 可行动。
  const expectedHands = {
    0: [0, 1, 2, 3, 4],
    2: [6, 7, 8, 9],
    3: [10, 11, 12, 13, 14],
  };
  for (const i of [0, 2, 3] as const) {
    const game = view(i).game;
    assert.ok(game);
    assert.equal(game.hand.length, i === 2 ? 4 : 5);
    assert.deepEqual(game, {
      ...pub,
      hand: expectedHands[i].map((index) => ({
        id: `2-${index}`,
        rank: index < 8 ? 7 : 8,
      })),
      legal: i === 3 ? ["play", "challenge"] : [],
    });
  }

  const clocks = (
    await pool.query(
      `SELECT event->>'kind' AS kind,event->'clock' AS clock,
              (event->>'clockGen')::int AS generation
       FROM private_event
       WHERE room_id=$1 AND event->>'kind' IN ('pause','restart')
       ORDER BY revision`,
      [roomId],
    )
  ).rows;
  const stop = { pauseId: saved.pause_id, pausedAt, logicalAt: pausedAt };
  assert.deepEqual(clocks, [
    { kind: "pause", clock: stop, generation: 0 },
    { kind: "restart", clock: { ...stop, resumeAt }, generation: 1 },
  ]);

  // B 已停止接收投影，但终局提交之前仍占用原席。
  const retry = create();
  assert.equal(rooms.publishableView(b.id), null);
  assert.deepEqual(await rooms.command(b, { type: "sync" }), empty);
  assert.deepEqual(await rooms.command(b, leave), empty);
  assert.deepEqual(await rooms.command(b, retry), {
    ok: false,
    code: "ROOM_UNAVAILABLE",
  });
  assert.deepEqual(await receipt(b.id, retry.actionId), []);
  assert.deepEqual(await seats(), occupied);

  // 同号重放跨越暂停和新实例，只读回执，D 的窗口保持不变。
  const currentC = view(2);
  assert.deepEqual(await rooms.command(c, played), { ok: true, room: currentC });
  assert.deepEqual(await receipt(c.id, played.actionId), original);
  assert.deepEqual(view(3), restored);

  // 推进到原剩余窗口的最后一毫秒，D 仍可合法质疑。
  now += 12998;
  await rooms.pulse();
  await act(3, "challenge");
  assert.equal(now, resumeAt + 12999);
  assert.deepEqual(view(0).game?.reveal, {
    seat: 2,
    cards: [7],
    challenger: 3,
    penalized: 3,
    roll: 1,
    eliminated: true,
  });
  await act(0, "play");
  assert.deepEqual(await seats(), occupied);
  const last = await act(2, "challenge");
  const end = view(2);
  assert.equal(end.phase, "finished");
  assert.ok(end.result?.reason === "last" && end.result.winner === 0);
  const remaining = occupied.filter((p) => p.account_id !== b.id);
  assert.deepEqual(await seats(), remaining);

  const history = async () =>
    (
      await pool.query<{ step: string; terminal: boolean; seq: number; game: string }>(
        `SELECT COALESCE(event#>>'{events,0,type}',event->>'kind') AS step,
                (event->>'eventSeq')::int AS seq, event->>'gameId' AS game,
                event ? 'result' AS terminal
         FROM private_event WHERE room_id=$1 AND revision >= $2 ORDER BY revision`,
        [roomId, before.version],
      )
    ).rows;
  const events = await history();
  assert.deepEqual(
    events.map((e) => e.step),
    ["play", "pause", "restart", "connect", "connect", "connect", "challenge", "play", "challenge"],
  );
  assert.deepEqual(
    events.map((e) => e.seq),
    [5, 5, 5, 5, 5, 5, 6, 7, 8],
  );
  assert.ok(events.every((e) => e.game === gameId));
  assert.deepEqual(
    events.filter((e) => e.terminal),
    [{ step: "challenge", terminal: true, seq: 8, game: gameId }],
  );
  const terminalReceipt = await receipt(c.id, last.actionId);
  assert.equal(terminalReceipt.length, 1);
  assert.equal(terminalReceipt[0]?.revision, end.version);

  // B 复用先前被拒的建房号。旧局终局和离席回执均不能释放新房。
  const next = await rooms.command(b, retry);
  assert.ok(next.ok && next.room && next.room.phase === "waiting");
  assert.notEqual(next.room.roomId, roomId);
  assert.deepEqual(await rooms.command(c, last), { ok: true, room: end });
  assert.deepEqual(await rooms.command(b, leave), next);
  assert.deepEqual(await rooms.command(b, retry), next);
  assert.deepEqual(await receipt(c.id, last.actionId), terminalReceipt);
  assert.deepEqual(await history(), events);
  assert.deepEqual(await seats(), remaining);
  assert.deepEqual(
    (await pool.query("SELECT room_id,seat FROM private_seat WHERE account_id=$1", [b.id])).rows,
    [{ room_id: next.room.roomId, seat: 0 }],
  );
}, 20000);

it("Y-R6 等待房断线已提交但尚未发布，正点前准备生效、正点旧轮取消被拒", async ({
  onTestFinished,
}) => {
  const config = await isolatedConfig(onTestFinished);
  const pool = openPool(config.database);
  onTestFinished(() => pool.end());
  await migrate(pool);

  const journal = roomJournal(pool);
  let now = 100000;
  const rooms = new PrivateRooms(engine, journal, () => now);
  await rooms.start();

  const player = async (i: number) => ({
    id: await ensureAccount(pool, {
      discordId: `23123456789000000${i}`,
      guildId: "111",
    }),
    displayName: `合成席${i}`,
  });
  const [a, b, c] = await Promise.all([player(0), player(1), player(2)]);
  const made = await rooms.command(a, {
    type: "create",
    turnMs: 20000,
    actionId: randomUUID(),
  });
  assert.ok(made.ok && made.room?.locator);
  const { roomId, locator } = made.room;
  for (const p of [b, c]) {
    assert.ok(await rooms.join(p, locator));
    await rooms.presence(p.id, true);
  }

  const waiting = rooms.view(a.id);
  assert.ok(waiting && waiting.phase === "waiting");
  const confirm = () =>
    ({
      type: "ready",
      roomId,
      gameId: null,
      readyEpoch: waiting.readyEpoch,
      actionId: randomUUID(),
      ready: true,
    }) as const;
  for (const p of [a, b]) assert.ok((await rooms.command(p, confirm())).ok);

  const before = rooms.view(a.id);
  assert.ok(before);
  assert.deepEqual(
    before.members.map((m) => m.ready),
    [true, true, false],
  );
  const early = confirm();
  const stale = { ...confirm(), ready: false };
  const disconnectedAt = now;
  const until = disconnectedAt + 60000;

  const stored = async () => {
    const { rows } = await pool.query<{
      revision: number;
      epoch: number;
      members: { id: string; seat: number; ready: boolean; until: number | null }[];
    }>(
      `SELECT revision::int AS revision,
              (snapshot->>'readyEpoch')::int AS epoch,
              snapshot->'members' AS members
       FROM private_room WHERE id=$1`,
      [roomId],
    );
    const row = rows[0];
    assert.ok(row);
    return {
      revision: row.revision,
      epoch: row.epoch,
      members: row.members.map((m) => [m.id, m.seat, m.ready, m.until]),
    };
  };
  const seats = async () =>
    (
      await pool.query("SELECT account_id,seat FROM private_seat WHERE room_id=$1 ORDER BY seat", [
        roomId,
      ])
    ).rows;

  function latch() {
    let open = () => {};
    const waiting = new Promise<void>((resolve) => {
      open = resolve;
    });
    return { open, waiting };
  }

  const committed = latch();
  const release = latch();
  const save = journal.save;
  journal.save = async (change) => {
    const event = change.event;
    if (
      change.record.id !== roomId ||
      change.record.revision !== before.version + 1 ||
      !event ||
      typeof event !== "object" ||
      !("kind" in event) ||
      event.kind !== "disconnect"
    )
      return save(change);

    // 真事务已经提交并归还连接，只延迟这一笔调用返回。
    await save(change);
    committed.open();
    await release.waiting;
  };

  onTestFinished(() => release.open());
  const off = rooms.presence(b.id, false);
  try {
    await Promise.race([
      committed.waiting,
      off.then(() => {
        throw Error("断线保存未经过预期屏障");
      }),
    ]);

    // 独立 SQL 读取已能看到截止，进程内仍是断线前的旧名单。
    assert.deepEqual(await stored(), {
      revision: before.version + 1,
      epoch: before.readyEpoch,
      members: [
        [a.id, 0, true, null],
        [b.id, 1, false, until],
        [c.id, 2, false, null],
      ],
    });
    assert.deepEqual(await seats(), [
      { account_id: a.id, seat: 0 },
      { account_id: b.id, seat: 1 },
      { account_id: c.id, seat: 2 },
    ]);
    assert.deepEqual(rooms.view(a.id)?.members, before.members);
    assert.equal(rooms.view(a.id)?.version, before.version);

    // 在同一条断线写入尚未返回时，C 于到期前 1 毫秒准备，正点用另一动作号取消。
    now = until - 1;
    const inTime = rooms.command(c, early);
    now = until;
    const pending = rooms.command(c, stale);
    // 推迟返回不能改变已受理请求的逻辑时点。
    now += 10000;
    release.open();
    const [, accepted, reply] = await Promise.all([off, inTime, pending]);
    assert.ok(accepted.ok && accepted.room);
    assert.equal(accepted.room.version, before.version + 2);
    assert.equal(accepted.room.readyEpoch, before.readyEpoch);
    assert.deepEqual(
      accepted.room.members.map((m) => m.ready),
      [true, false, true],
    );
    assert.deepEqual(reply, { ok: false, code: "STALE" });
  } finally {
    release.open();
    journal.save = save;
    await off;
  }

  const after = rooms.view(a.id);
  assert.ok(after);
  assert.equal(after.phase, "waiting");
  assert.equal(after.gameId, null);
  assert.equal(after.version, before.version + 3);
  assert.equal(after.readyEpoch, before.readyEpoch + 1);
  assert.equal(after.eventSeq, before.eventSeq);
  assert.equal(after.stateVersion, before.stateVersion);
  assert.deepEqual(
    after.members.map((m) => [m.seat, m.ready, m.online]),
    [
      [0, false, true],
      [2, false, true],
    ],
  );
  assert.equal(rooms.view(b.id), null);
  assert.equal(await journal.receipt(c.id, stale.actionId), null);

  // 后续重复推进和读取不能补写第二次释放。
  await Promise.all([rooms.pulse(), rooms.pulse()]);
  assert.deepEqual(await rooms.command(b, { type: "sync" }), { ok: true, room: null });
  assert.deepEqual(rooms.view(a.id), after);
  assert.deepEqual(await stored(), {
    revision: after.version,
    epoch: after.readyEpoch,
    members: [
      [a.id, 0, false, null],
      [c.id, 2, false, null],
    ],
  });
  assert.deepEqual(await seats(), [
    { account_id: a.id, seat: 0 },
    { account_id: c.id, seat: 2 },
  ]);

  const events = await pool.query(
    `SELECT revision::int AS revision,event->>'kind' AS kind,
            (event->>'at')::int AS at,event ? 'result' AS terminal
     FROM private_event
     WHERE room_id=$1 AND revision>$2 ORDER BY revision`,
    [roomId, before.version],
  );
  assert.deepEqual(events.rows, [
    { revision: before.version + 1, kind: "disconnect", at: disconnectedAt, terminal: false },
    { revision: before.version + 2, kind: "ready", at: until - 1, terminal: false },
    { revision: before.version + 3, kind: "deadline", at: until, terminal: false },
  ]);
  const receipts = await pool.query(
    `SELECT revision::int AS revision,account_id=$3 AND action_id=$4 AS matched
     FROM private_receipt WHERE room_id=$1 AND revision>$2`,
    [roomId, before.version, c.id, early.actionId],
  );
  assert.deepEqual(receipts.rows, [{ revision: before.version + 2, matched: true }]);

  // 拒绝旧轮次不能妨碍同一席手动确认新轮次。同号重读只返回当前房间。
  const fresh = { ...confirm(), readyEpoch: after.readyEpoch };
  const accepted = await rooms.command(c, fresh);
  assert.ok(accepted.ok && accepted.room);
  assert.equal(accepted.room.version, after.version + 1);
  assert.equal(accepted.room.readyEpoch, after.readyEpoch);
  assert.deepEqual(
    accepted.room.members.filter((m) => m.ready).map((m) => m.seat),
    [2],
  );
  const other = { ...confirm(), readyEpoch: after.readyEpoch };
  assert.ok((await rooms.command(a, other)).ok);
  const reread = await rooms.command(c, fresh);
  assert.ok(reread.ok && reread.room);
  assert.equal(reread.room.version, after.version + 2);
  assert.deepEqual(reread.room, rooms.view(c.id));
  assert.deepEqual(
    reread.room.members.filter((m) => m.ready).map((m) => m.seat),
    [0, 2],
  );
  assert.equal((await stored()).revision, after.version + 2);
  const rows = await pool.query(
    `SELECT e.event->>'kind' AS kind,
            r.account_id = $3 AND r.action_id = $4 AS first,
            r.account_id = $5 AND r.action_id = $6 AS second
     FROM private_event e
     LEFT JOIN private_receipt r USING (room_id, revision)
     WHERE e.room_id=$1 AND e.revision>$2 ORDER BY e.revision`,
    [roomId, after.version, c.id, fresh.actionId, a.id, other.actionId],
  );
  assert.deepEqual(rows.rows, [
    { kind: "ready", first: true, second: false },
    { kind: "ready", first: false, second: true },
  ]);
  assert.equal(await journal.receipt(c.id, stale.actionId), null);
}, 20000);

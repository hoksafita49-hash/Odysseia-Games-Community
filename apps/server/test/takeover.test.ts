import { randomBytes, randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import { webPaths } from "@odysseia/core";
import { type RoomReply, roomEvents } from "@odysseia/core/room";
import type { AuthAdapter, AuthStore } from "@odysseia/core/server";
import type { RoomJournal } from "@odysseia/database/rooms";
import { io, type Socket } from "socket.io-client";
import { expect, it, vi } from "vitest";
import { buildServer, readConfig } from "../src/index.js";
import { hash } from "../src/rooms.js";
import { engine } from "./room-fixture.js";

async function withClients(
  run: (
    connect: (takeover?: boolean, states?: unknown[]) => Promise<Socket>,
    authorize: (allowed: boolean) => void,
  ) => Promise<void>,
  journal?: RoomJournal,
) {
  const config = readConfig({
    NODE_ENV: "test",
    LOCAL_PG_PASSWORD: "a".repeat(48),
    LOCAL_REDIS_PASSWORD: "b".repeat(48),
  });
  const value = randomBytes(32).toString("base64url");
  const unused = async (): Promise<never> => {
    throw Error("不应调用");
  };
  const accountId = randomUUID();
  let authorized = true;
  const auth: AuthStore = {
    insertTransaction: unused,
    consumeTransaction: unused,
    account: unused,
    issue: unused,
    rotate: unused,
    revoke: unused,
    async read(key) {
      return key === hash(value) && authorized
        ? {
            discordId: "1001",
            accountId,
            authVersion: 1,
            sessionId: key,
            sessionHash: key,
            payloadBox: "isolated",
            idleUntil: Date.now() + 30000,
            expiresAt: Date.now() + 60000,
          }
        : null;
    },
  };
  const adapter: AuthAdapter = {
    kind: "fixture",
    async session(input) {
      return input.cookie === value && authorized
        ? {
            ok: true,
            target: "home",
            identity: {
              discordId: "1001",
              displayName: "测试",
              avatarUrl: null,
              policyVersion: 1,
              guildId: "111",
              roleIds: ["222"],
            },
          }
        : { ok: false, code: "SESSION_EXPIRED" };
    },
  };
  const events: unknown[] = [];
  const app = buildServer(
    config,
    {
      auth,
      rooms: journal ?? {
        async load() {
          return [];
        },
        async save(change) {
          events.push(change.event);
        },
        async receipt() {
          return null;
        },
      },
      async check() {},
      async close() {},
    },
    adapter,
    new Writable({
      write(_c, _e, d) {
        d();
      },
    }),
    engine,
  );
  const clients: Socket[] = [];
  try {
    const base = await app.listen({ host: "127.0.0.1", port: 0 });
    const origin = config.origin;
    async function connect(takeover = false, states?: unknown[]) {
      const bootstrap = await app.inject({
        method: "POST",
        url: webPaths.bootstrap,
        headers: { origin },
      });
      const cookie = `od_pre=${bootstrap.cookies.find((c) => c.name === "od_pre")?.value}; od_session=${value}`;
      return new Promise<Socket>((resolve, reject) => {
        const s = io(base, {
          extraHeaders: { origin, cookie },
          forceNew: true,
          transports: ["websocket"],
          reconnection: false,
          auth: { csrfToken: bootstrap.json().csrfToken, ...(takeover ? { takeover: true } : {}) },
        });
        clients.push(s);
        if (states) s.on(roomEvents.state, (state: unknown) => states.push(state));
        s.once("connect", () => resolve(s));
        s.once("connect_error", reject);
      });
    }
    await run(connect, (allowed) => {
      authorized = allowed;
    });
  } finally {
    for (const c of clients) c.disconnect();
    await app.close();
  }
  return events;
}

it("A 隐藏断开，B 接席，A 自动回前台不能抢占，显式操作重新核验才可接管", async () => {
  const events = await withClients(async (connect, authorize) => {
    const a = await connect();
    const created: RoomReply = await a
      .timeout(2000)
      .emitWithAck(roomEvents.command, { type: "create", turnMs: 20000, actionId: randomUUID() });
    if (!created.ok || !created.room) throw Error("未能创建私人房");
    a.disconnect();
    const b = await connect(true);
    await expect(connect().then(() => true)).rejects.toThrow("原席已在其他端连接");
    expect(b.connected).toBe(true);
    const ready = {
      type: "ready",
      readyEpoch: created.room.readyEpoch,
      roomId: created.room.roomId,
      gameId: null,
      actionId: randomUUID(),
      ready: true,
    };
    expect(await b.timeout(2000).emitWithAck(roomEvents.command, ready)).toMatchObject({
      ok: true,
      room: { self: 0, members: [{ ready: true }] },
    });
    authorize(false);
    await expect(connect(true).then(() => true)).rejects.toThrow("未授权");
    expect(b.connected).toBe(true);
    authorize(true);
    const replacement = await connect(true);
    await vi.waitFor(() => expect(b.connected).toBe(false));
    expect(
      await replacement.timeout(2000).emitWithAck(roomEvents.command, { type: "sync" }),
    ).toMatchObject({ ok: true, room: { self: 0, roomId: created.room.roomId } });
  });
  expect(events.at(-1)).toMatchObject({
    kind: "pause",
    clock: { pausedAt: expect.any(Number), pauseId: expect.any(String) },
  });
}, 12000);

it.each(["待核", "确定未写入", "查证成功"])(
  "查证中接管，只有确知无房才能推送空状态：%s",
  async (mode) => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let checking = false,
      writes = 0;
    let saved: Parameters<RoomJournal["save"]>[0] | undefined;
    const journal: RoomJournal = {
      async load() {
        return [];
      },
      async save(change) {
        if (change.record.revision !== 1) return;
        writes++;
        if (mode !== "确定未写入") saved = structuredClone(change);
        throw Error("首写异常");
      },
      async receipt(_owner, _id, record) {
        if (!record) return null;
        checking = true;
        await gate;
        if (mode === "待核") throw Error("无法查证");
        return saved?.receipts[0]?.digest ?? null;
      },
    };
    await withClients(async (connect) => {
      const oldStates: unknown[] = [];
      const a = await connect(false, oldStates);
      await vi.waitFor(() => expect(oldStates).toEqual([null]));
      const states: unknown[] = [];
      let replied = false;
      try {
        a.emit(
          roomEvents.command,
          { type: "create", turnMs: 20000, actionId: randomUUID() },
          () => {
            replied = true;
          },
        );
        await vi.waitFor(() => expect(checking).toBe(true));
        const b = await connect(true, states);
        await vi.waitFor(() => expect(a.connected).toBe(false));
        release();
        const sync: RoomReply = await b
          .timeout(2000)
          .emitWithAck(roomEvents.command, { type: "sync" });
        expect(saved?.members.length ?? 0).toBe(mode === "确定未写入" ? 0 : 1);
        if (mode === "查证成功") {
          const expected = { roomId: saved?.record.id, version: 1, self: 0 };
          expect(sync).toMatchObject({ ok: true, room: expected });
          expect(states.length).toBeGreaterThan(0);
          for (const state of states) expect(state).toMatchObject(expected);
        } else {
          expect(sync).toEqual(
            mode === "待核" ? { ok: false, code: "UNAVAILABLE" } : { ok: true, room: null },
          );
          expect(states).toEqual(mode === "待核" ? [] : [null]);
        }
        expect(oldStates).toEqual([null]);
        expect(replied).toBe(false);
        expect(writes).toBe(1);
      } finally {
        release();
      }
    }, journal);
  },
  12000,
);

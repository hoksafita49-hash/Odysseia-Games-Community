import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import cookie from "@fastify/cookie";
import { type RoomCommand, type RoomReply, type RoomView, roomEvents } from "@odysseia/core/room";
import type { AuthAdapter, AuthStore } from "@odysseia/core/server";
import type { RoomChange, RoomJournal } from "@odysseia/database/rooms";
import Fastify from "fastify";
import { it, vi } from "vitest";
import { readConfig } from "../src/config.js";
import { mountRooms } from "../src/realtime.js";
import { hash } from "../src/rooms.js";
import { engine } from "./room-fixture.js";

// 只替换传输。握手、连接登记、接管、命令分发及全桌资格核验均走实际实现。
class Peer extends EventEmitter {
  private online = true;
  readonly request: { headers: { cookie: string } };
  readonly handshake: { auth: { csrfToken: string; takeover: boolean } };

  constructor(value: string, takeover: boolean) {
    super();
    this.request = { headers: { cookie: `od_pre=fixture; od_session=${value}` } };
    this.handshake = { auth: { csrfToken: "fixture-csrf", takeover } };
  }

  get connected() {
    if (this.online) this.emit("checked");
    return this.online;
  }

  disconnect() {
    if (!this.online) return;
    this.online = false;
    this.emit("disconnect");
  }

  send(command: RoomCommand): Promise<RoomReply> {
    return new Promise((resolve) => {
      assert.ok(this.emit(roomEvents.command, command, resolve));
    });
  }
}

type Handshake = (peer: Peer, next: (error?: Error) => void) => void;
let authorize: Handshake;
let accept: (peer: Peer) => void;

vi.mock("socket.io", () => ({
  Server: class {
    readonly engine = { close() {} };

    use(fn: Handshake) {
      authorize = fn;
    }

    on(event: string, fn: (peer: Peer) => void) {
      assert.equal(event, "connection");
      accept = fn;
    }

    disconnectSockets() {}
  },
}));

function account(index: number) {
  return {
    accountId: randomUUID(),
    cookie: randomBytes(32).toString("base64url"),
    identity: {
      discordId: String(1001 + index),
      displayName: `测试席${index}`,
      avatarUrl: null,
      policyVersion: 1,
      guildId: "111",
      roleIds: ["222"],
    },
  };
}

function roomFixture(session?: { idleUntil: number; expiresAt: number }) {
  const a = account(0);
  const b = account(1);
  const c = account(2);
  const d = account(3);
  const users = [a, b, c, d];
  const changes: RoomChange[] = [];
  const barrier = new EventEmitter();
  let hold = false;

  const unused = async (): Promise<never> => {
    throw Error("不应调用外部认证或会话写入");
  };

  const auth: AuthStore = {
    insertTransaction: unused,
    consumeTransaction: unused,
    account: unused,
    issue: unused,
    rotate: unused,
    revoke: unused,
    async read(key) {
      const user = users.find((u) => hash(u.cookie) === key);
      if (!user) return null;
      return {
        accountId: user.accountId,
        discordId: user.identity.discordId,
        sessionId: key,
        sessionHash: key,
        authVersion: 1,
        payloadBox: "isolated",
        idleUntil: session?.idleUntil ?? Date.now() + 30000,
        expiresAt: session?.expiresAt ?? Date.now() + 60000,
      };
    },
  };

  const journal: RoomJournal = {
    async load() {
      return [];
    },
    async save(change) {
      changes.push(structuredClone(change));
    },
    async receipt(owner, actionId) {
      const receipt = changes
        .flatMap((change) => change.receipts)
        .find((r) => r.owner === owner && r.actionId === actionId);
      return receipt?.digest ?? null;
    },
  };

  let oldB: Peer;
  let sessionChecks = 0;
  const adapter: AuthAdapter = {
    kind: "fixture",
    async session(input) {
      sessionChecks++;
      const user = users.find((u) => u.cookie === input.cookie);
      if (!user) return { ok: false, code: "SESSION_EXPIRED" };

      if (hold && user === b) {
        // 等到 B 查完资格并核对原连接。
        oldB.once("checked", () => barrier.emit("b-checked"));
      }

      if (hold && user === c) {
        // 先登记释放监听，再宣布已进入屏障，避免丢失唤醒。
        const released = once(barrier, "release");
        barrier.emit("c-waiting");
        await released;
      }

      return { ok: true, target: "home", identity: user.identity };
    },
  };

  const app = Fastify();
  app.register(cookie);
  const config = readConfig({
    NODE_ENV: "test",
    LOCAL_PG_PASSWORD: "a".repeat(48),
    LOCAL_REDIS_PASSWORD: "b".repeat(48),
  });

  const gate = mountRooms(
    app,
    config,
    {
      auth,
      rooms: journal,
      async check() {},
      async close() {},
    },
    adapter,
    engine,
  );
  gate.initialize((pre, token) => pre === "fixture" && token === "fixture-csrf");

  async function connect(
    user: typeof a,
    takeover = false,
    record?: (view: RoomView | null) => void,
  ) {
    const peer = new Peer(user.cookie, takeover);
    await new Promise<void>((resolve, reject) => {
      authorize(peer, (error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    if (record) peer.on(roomEvents.state, record);
    accept(peer);
    return peer;
  }

  async function sync(peer: Peer) {
    const reply = await peer.send({ type: "sync" });
    assert.ok(reply.ok && reply.room);
    return reply.room;
  }

  return {
    a,
    b,
    c,
    d,
    changes,
    barrier,
    app,
    gate,
    connect,
    sync,
    journal,
    sessionChecks: () => sessionChecks,
    holdChecks(peer: Peer) {
      oldB = peer;
      hold = true;
    },
    releaseChecks() {
      hold = false;
    },
  };
}

async function verifyStart(change: "换端" | "换签") {
  const {
    a,
    b,
    c,
    d,
    changes,
    barrier,
    app,
    gate,
    connect,
    sync,
    journal,
    sessionChecks,
    holdChecks,
    releaseChecks,
  } = roomFixture();
  try {
    // 仅运行 Fastify 生命周期钩子，不调用 listen。
    await app.ready();
    const host = await connect(a);
    const made = await host.send({
      type: "create",
      actionId: randomUUID(),
      turnMs: 20000,
    });
    assert.ok(made.ok && made.room?.locator);
    const { roomId, locator } = made.room;

    async function join(user: typeof a) {
      assert.ok(await gate.join(hash(locator), user.cookie, user.identity));
      const peer = await connect(user);
      await sync(peer);
      return peer;
    }

    const oldB = await join(b);
    const peerC = await join(c);
    const peerD = await join(d);
    const { readyEpoch } = await sync(host);
    const ready = () =>
      ({
        type: "ready",
        actionId: randomUUID(),
        roomId,
        gameId: null,
        readyEpoch,
        ready: true,
      }) as const;

    for (const peer of [host, oldB, peerC]) {
      assert.ok((await peer.send(ready())).ok);
    }

    const before = await sync(peerD);
    assert.equal(before.phase, "waiting");
    assert.deepEqual(
      before.members.map((m) => m.ready),
      [true, true, true, false],
    );

    const count = changes.length;
    const first = ready();

    // D 仍然有效。等 B 已核验且 C 尚未返回，再变更 B 的连接或会话。
    // 仅限制异常路径的等待时间，正常顺序由两个事件确定。
    const signal = AbortSignal.timeout(3000);
    const checked = once(barrier, "b-checked", { signal });
    const waiting = once(barrier, "c-waiting", { signal });
    holdChecks(oldB);
    const startChecks = sessionChecks();
    const pending = peerD.send(first);

    await Promise.race([
      Promise.all([checked, waiting]),
      pending.then(() => {
        throw Error("全桌复核尚未经过两个屏障，D 已提前收到结果");
      }),
    ]);

    releaseChecks();
    let replacement: Peer | undefined;
    if (change === "换端") {
      replacement = await connect(b, true);
      assert.equal(oldB.connected, false);
      assert.equal(replacement.connected, true);
    } else {
      // 同户换签使旧摘要失效，原连接仍登记在场，不能仅靠 connected 判定有效。
      b.cookie = randomBytes(32).toString("base64url");
      assert.equal(oldB.connected, true);
    }
    assert.equal(peerD.connected, true);

    // 新 B 的 presence 排在本次房间命令之后，不能在释放 C 前等待其 sync。
    barrier.emit("release");

    assert.deepEqual(await pending, { ok: false, code: "UNAUTHORIZED" });
    assert.equal(sessionChecks() - startChecks, replacement ? 6 : 5, "不得追加上游资格查询");
    const after = await sync(peerD);
    assert.equal(after.phase, "waiting");
    assert.equal(after.gameId, null);
    assert.equal(after.version, before.version);
    assert.equal(after.readyEpoch, readyEpoch);
    assert.deepEqual(after.members, before.members);
    assert.equal(changes.length, count, "旧连接核验结果不得产生任何新写入");
    assert.equal(await journal.receipt(d.accountId, first.actionId), null);

    const newB = replacement ?? (await connect(b, true));
    const restored = await sync(newB);
    assert.equal(restored.self, 1);
    assert.equal(restored.roomId, roomId);
    assert.equal(restored.phase, "waiting");

    // D 明确发起一次新确认，全桌重新核验实际连接。
    const fresh = ready();
    assert.notEqual(fresh.actionId, first.actionId);
    const retryChecks = sessionChecks();
    const started = await peerD.send(fresh);
    assert.equal(sessionChecks() - retryChecks, 5, "本人一次加全桌四次");
    assert.ok(started.ok && started.room?.gameId);
    assert.equal(started.room.phase, "playing");
    assert.equal(started.room.stateVersion, 1);
    assert.equal(started.room.eventSeq, 1);

    const gameId = started.room.gameId;
    assert.equal(changes.length, count + 1);
    const opening = changes[count];
    assert.ok(opening);
    assert.ok(
      opening.event &&
        typeof opening.event === "object" &&
        "gameId" in opening.event &&
        "events" in opening.event,
    );
    assert.equal(opening.event.gameId, gameId);
    assert.deepEqual(opening.event.events, [{ type: "test" }]);
    assert.equal(opening.receipts.length, 1);
    assert.equal(opening.receipts[0]?.owner, d.accountId);
    assert.equal(opening.receipts[0]?.actionId, fresh.actionId);
    assert.ok(await journal.receipt(d.accountId, fresh.actionId));

    const replay = await peerD.send(fresh);
    assert.ok(replay.ok && replay.room);
    assert.equal(replay.room.gameId, gameId);
    assert.equal((await sync(newB)).gameId, gameId);
    assert.equal(changes.length, count + 1);
    assert.equal(await journal.receipt(d.accountId, first.actionId), null);
  } finally {
    releaseChecks();
    barrier.emit("release");
    await app.close();
  }
}

it("Y-R4 全桌复核中 B 已核验后换端，D 原确认不得开局，重新确认仅开一次", async () => {
  await verifyStart("换端");
});

it("Y-R4 全桌复核中 B 换签但旧端仍在线，D 原确认不得开局，重新确认仅开一次", async () => {
  await verifyStart("换签");
});

it.each([59999, 60000])(
  "Y-R6 断线保存迟回，再入受理于 %i ms 时只向新端发送判定后的首帧",
  async (elapsed) => {
    // 只推进房间时钟。两次保存均显式放行，避免定时轮询抢先排队。
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    const start = 100000;
    vi.setSystemTime(start);
    // 只测席位保留边界。房主初次握手的会话也要覆盖两次写入的 70 秒，重读不续期。
    const { a, b, app, gate, connect, sync, journal, changes } = roomFixture({
      idleUntil: start + 90000,
      expiresAt: start + 120000,
    });
    const barrier = new EventEmitter();
    const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
    const brief = (room: RoomView | null) =>
      room && {
        version: room.version,
        epoch: room.readyEpoch,
        self: room.self,
        b: room.members.find((m) => m.seat === 1)?.online ?? null,
      };
    const hostFrames: ReturnType<typeof brief>[] = [];
    const frames: ReturnType<typeof brief>[] = [];
    const save = journal.save;
    try {
      await app.ready();
      const host = await connect(a, false, (v) => hostFrames.push(brief(v)));
      const made = await host.send({ type: "create", actionId: randomUUID(), turnMs: 20000 });
      assert.ok(made.ok && made.room?.locator);
      assert.ok(await gate.join(hash(made.room.locator), b.cookie, b.identity));
      const peer = await connect(b);
      assert.equal((await sync(peer)).self, 1);
      const before = await sync(host);
      await flush();
      hostFrames.length = 0;
      const original = changes.length;
      const kinds: unknown[] = [];
      const signal = AbortSignal.timeout(3000);
      const first = once(barrier, "first", { signal });
      journal.save = async (change) => {
        const event = change.event;
        assert.ok(event && typeof event === "object" && "kind" in event);
        kinds.push(event.kind);
        const step = kinds.length === 1 ? "first" : "second";
        const released = once(barrier, `release-${step}`, { signal });
        barrier.emit(step);
        await released;
        await save(change);
      };
      peer.disconnect();
      await first;
      vi.setSystemTime(start + elapsed);
      const next = await connect(b, false, (v) => frames.push(brief(v)));
      const reply = next.send({ type: "sync" });
      vi.setSystemTime(start + 10000 + elapsed);
      const second = once(barrier, "second", { signal });
      barrier.emit("release-first");
      await second;
      await flush();
      const offline = { version: before.version + 1, epoch: before.readyEpoch, self: 0, b: false };
      assert.deepEqual(hostFrames, [offline]);
      assert.deepEqual(frames, [], "新端上线尚未完成，不应收到旧席离线帧");
      barrier.emit("release-second");
      const result = await reply;
      assert.ok(result.ok);
      await flush();
      const expired = elapsed >= 60000;
      const end = {
        version: before.version + 2,
        epoch: before.readyEpoch + Number(expired),
        self: 0,
        b: expired ? null : true,
      };
      const expected = expired ? null : { ...end, self: 1 };
      assert.deepEqual(kinds, ["disconnect", expired ? "deadline" : "connect"]);
      assert.equal(changes.length, original + 2);
      assert.deepEqual(hostFrames, [offline, end]);
      assert.deepEqual(brief(await sync(host)), end);
      assert.deepEqual(brief(result.room), expected);
      assert.deepEqual(frames, [expected]);
    } finally {
      journal.save = save;
      barrier.emit("release-first");
      barrier.emit("release-second");
      try {
        await app.close();
      } finally {
        vi.useRealTimers();
      }
    }
  },
);

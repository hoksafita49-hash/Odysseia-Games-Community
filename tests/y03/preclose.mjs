import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { bluffEngine } from "@odysseia/bluff-deck";
import { webPaths } from "@odysseia/core";
import { roomEvents } from "@odysseia/core/room";
import { ensureAccount, migrate, openPool } from "@odysseia/database";
import { roomJournal } from "@odysseia/database/rooms";
import { buildServer } from "@odysseia/server";
import { hash, PrivateRooms } from "@odysseia/server/rooms";
import { io } from "socket.io-client";
import { fresh } from "./migrations.mjs";

// 每轮走实际套接字、停机钩子和事务。只控制异步调用的返回时点，不模拟库内查询。
async function isolated(config, admin, stage, discordId) {
  const name = `qa11_${randomUUID().replaceAll("-", "")}`;
  await admin.query(`CREATE SCHEMA ${name}`);
  try {
    const db = openPool({ ...config.database, options: `-c search_path=${name}` });
    try {
      assert.equal((await db.query("SELECT current_schema() AS name")).rows[0].name, name);
      await fresh(db, migrate);
      await run(config, db, stage, discordId);
    } finally {
      await db.end();
    }
  } finally {
    await admin.query(`DROP SCHEMA ${name} CASCADE`);
  }
}
async function run(config, db, stage, discordId) {
  const journal = roomJournal(db);
  assert.deepEqual(await journal.load(), []);
  const player = {
    id: await ensureAccount(db, { discordId, guildId: "101" }),
    displayName: "测试房主",
  };
  const token = randomBytes(32).toString("base64url");
  const entered = Promise.withResolvers(),
    resume = Promise.withResolvers();
  async function hold(label) {
    if (stage !== label) return;
    entered.resolve();
    await resume.promise;
  }
  let handshake = true,
    checked = 0;
  const input = { type: "create", turnMs: 20000, actionId: randomUUID() };
  const issuedAt = Date.now();
  const idleUntil = issuedAt + 30_000;
  const expiresAt = issuedAt + 60_000;
  const auth = {
    async read(key) {
      assert.equal(key, hash(token));
      return { accountId: player.id, discordId, idleUntil, expiresAt };
    },
  };
  const bridge = {
    kind: "fixture",
    async session() {
      if (!handshake) await hold("身份");
      return {
        ok: true,
        target: "home",
        identity: {
          discordId,
          displayName: player.displayName,
          avatarUrl: null,
          policyVersion: 1,
          guildId: "101",
          roleIds: ["201"],
        },
      };
    },
  };
  const rooms = {
    load: journal.load,
    async receipt(owner, id, creation) {
      assert.equal(id, input.actionId);
      assert.equal(owner, player.id);
      await hold(creation ? "查证" : "首读");
      const digest = await journal.receipt(owner, id, creation);
      if (creation) {
        assert.ok(digest);
        await assert.rejects(
          journal.receipt(owner, id, { ...creation, snapshot: {} }),
          /建房记录待核对/,
        );
        checked++;
      }
      return digest;
    },
    async save(change) {
      if (change.record.revision === 1) await hold("写入前");
      await journal.save(change);
      if (change.record.revision !== 1) return;
      await hold("已写入");
      if (stage === "查证") throw Error("模拟提交后丢失返回");
    },
  };
  const server = buildServer(
    config,
    { auth, rooms, async check() {}, async close() {} },
    bridge,
    new Writable({
      write(_s, _encoding, done) {
        done();
      },
    }),
  );
  const receipts = async () =>
    (
      await db.query("SELECT room_id FROM private_receipt WHERE account_id=$1 AND action_id=$2", [
        player.id,
        input.actionId,
      ])
    ).rows;
  let socket, closing;
  try {
    const url = await server.listen({ host: "127.0.0.1", port: 0 });
    const origin = config.origin;
    const bootstrap = await server.inject({
      method: "POST",
      url: webPaths.bootstrap,
      headers: { origin },
    });
    const pre = bootstrap.cookies.find((c) => c.name === "od_pre");
    assert.ok(pre);
    socket = io(url, {
      forceNew: true,
      reconnection: false,
      transports: ["websocket"],
      extraHeaders: { origin, cookie: `od_pre=${pre.value}; od_session=${token}` },
      auth: { csrfToken: bootstrap.json().csrfToken },
    });
    await new Promise((resolve, reject) => {
      socket.once("connect", resolve);
      socket.once("connect_error", reject);
    });
    handshake = false;
    socket.emit(roomEvents.command, input, () => {});
    const timeout = AbortSignal.timeout(5000);
    await Promise.race([
      entered.promise,
      new Promise((_, reject) =>
        timeout.addEventListener("abort", () => reject(Error("未到达屏障")), { once: true }),
      ),
    ]);
    assert.equal((await receipts()).length, Number(["已写入", "查证"].includes(stage)));
    let closed = false;
    closing = server.close().then(() => {
      closed = true;
    });
    await delay(80);
    assert.equal(closed, false);
    resume.resolve();
    await closing;
  } finally {
    resume.resolve();
    socket?.disconnect();
    await (closing ?? server.close());
  }
  const rows = await journal.load();
  const saved = !["身份", "首读"].includes(stage);
  assert.equal(rows.length, Number(saved));
  assert.equal(checked, Number(stage === "查证"));
  const runtime = new PrivateRooms(bluffEngine, journal);
  if (!saved) {
    assert.deepEqual(await receipts(), []);
    await runtime.start();
    assert.equal(runtime.view(player.id), null);
  } else {
    const [record] = rows;
    assert.equal(record.revision, 2);
    assert.ok(record.snapshot.stop?.pauseId);
    const events = async () =>
      (
        await db.query(
          "SELECT event->>'kind' AS kind FROM private_event WHERE room_id=$1 ORDER BY revision",
          [record.id],
        )
      ).rows.map((r) => r.kind);
    assert.deepEqual(await events(), ["create", "pause"]);
    await runtime.start();
    const same = await runtime.command(player, input);
    assert.ok(same.ok && same.room?.roomId === record.id && same.room.phase === "waiting");
    assert.deepEqual(await events(), ["create", "pause", "restart"]);
    assert.deepEqual(await receipts(), [{ room_id: record.id }]);
    assert.equal(same.room.members[0].online, false);
    await runtime.presence(player.id, true);
    assert.equal(runtime.view(player.id).members[0].online, true);
    const leave = await runtime.command(player, {
      type: "leave",
      roomId: record.id,
      gameId: null,
      actionId: randomUUID(),
    });
    assert.ok(leave.ok);
    assert.deepEqual(await runtime.command(player, input), { ok: true, room: null });
    assert.deepEqual(await journal.load(), []);
  }
  console.log("Y03 停机", stage, "实库房间", rows.length, "查证", checked, "通过");
}
export async function preclose(config, db) {
  let failed = 0;
  for (const [i, stage] of ["身份", "首读", "写入前", "已写入", "查证"].entries()) {
    try {
      await isolated(config, db, stage, String(8310000000000000 + i));
    } catch (error) {
      failed++;
      const line = error.stack?.match(/preclose\.mjs:(\d+)/)?.[1] ?? 0;
      console.log("Y03 停机", stage, "失败行", line);
    }
  }
  assert.equal(failed, 0);
  console.log("Y03 实库停机专项通过");
}

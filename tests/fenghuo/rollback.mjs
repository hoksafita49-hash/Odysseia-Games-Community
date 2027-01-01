// NODE_ENV=test node tests/fenghuo/storage.mjs --rollback。只操作本次新建的临时专库。
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { migrate, openPool } from "@odysseia/database";
import {
  checkFenghuoBase,
  checkFenghuoSchema,
  fenghuoDbConfig,
  migrateFenghuo,
  migrateFenghuoBase,
} from "@odysseia/database/party";
import { roomJournal } from "@odysseia/database/rooms";
import * as d1 from "@odysseia/doudizhu";
import * as mj from "@odysseia/mahjong";
import { assembleSix } from "@odysseia/server/four/runtime";
import * as x1 from "@odysseia/xiangqi";
import { freePlan, loadFreeEngine } from "../free-v2-01/free-private.mjs";

const version = process.argv[2];
assert(process.argv.length === 3 && ["007", "008"].includes(version));
assert(process.env.NODE_ENV === "test" && process.env.ODYSSEIA_FENGHUO_QA === "temporary");
assert(!process.env.DATABASE_URL && !process.stdin.isTTY);
const input = readFileSync(0, "utf8");
assert.ok(/^[a-f0-9]{48}\n$/.test(input));
const { factory, offers } = await assembleSix({
  installed: { d1, x1, m1: mj, m2: mj },
  freePlan,
  loadFreeEngine,
});
const six = offers.map(({ game }) => game);
assert.deepEqual(six, ["d1", "x1", "m1", "m2", "fuse", "fog"]);
const db = openPool(fenghuoDbConfig(input.trim()));

async function seed() {
  assert.equal((await db.query("SELECT 1 FROM pg_tables WHERE schemaname='public'")).rowCount, 0);
  assert.equal((await migrate(db)).length, 5);
  assert.deepEqual(await migrateFenghuoBase(db), ["007_private_seat.sql"]);
  await checkFenghuoBase(db);
  const { rows } = await db.query(
    "INSERT INTO account(discord_id) SELECT (900000000000000000+i)::text FROM generate_series(1,11) AS t(i) RETURNING id",
  );
  // 同一套六款房间写入者。四个等待桌、五人开局停点及一份象棋赛后换桌提议。
  const players = rows.map(({ id }, i) => ({ id, displayName: `合成席${i}` }));
  const runtime = factory(
    roomJournal(db),
    () => 1000,
    () => true,
    true,
  );
  await runtime.start();
  const source = { guildId: "101", channelId: "102", parentId: "103" };
  const current = Object.assign(() => true, { source });
  for (const [i, game] of six.entries()) {
    const result = await runtime.command(
      players[i],
      { type: "create", actionId: randomUUID(), mode: "free", game, preset: "standard" },
      current,
    );
    assert(result.ok);
  }
  async function send(player, fields) {
    const { roomId, gameId } = runtime.view(player.id);
    const result = await runtime.command(
      player,
      { actionId: randomUUID(), roomId, gameId, ...fields },
      current,
    );
    assert(result.ok);
  }
  async function start(game, guests) {
    const host = players[six.indexOf(game)];
    const { digest } = runtime.directory(() => players.length, true).seat(host.id);
    for (const player of guests) {
      assert(await runtime.joinDigest(player, digest));
      await runtime.presence(player.id, true);
    }
    for (const player of [host, ...guests])
      await send(player, {
        type: "ready",
        readyEpoch: runtime.view(player.id).readyEpoch,
        ready: true,
      });
    assert.equal(runtime.view(host.id).phase, "playing");
    return host;
  }
  await start("fuse", players.slice(six.length, -1));
  const host = await start("x1", [players.at(-1)]);
  await send(host, {
    type: "act",
    expectedVersion: runtime.view(host.id).stateVersion,
    action: { type: "resign" },
  });
  assert.equal(runtime.view(host.id).phase, "finished");
  await send(host, {
    type: "change",
    game: "d1",
    accept: true,
    readyEpoch: runtime.view(host.id).readyEpoch,
  });
  await runtime.pause();
}

// 用六款实际恢复逻辑核验完整快照。恢复时产生的 resume 修订只在内存中接收。
async function checkResume(rows) {
  let resumed = 0;
  const runtime = factory(
    {
      load: async () => rows,
      async save({ event }) {
        assert.equal(event.kind, "resume");
        resumed++;
      },
    },
    () => 2000,
    () => true,
    true,
  );
  await runtime.start();
  if (runtime.assertRestored() !== 0 || resumed !== rows.length) throw Error("旧版不能完整恢复");
}

// 演练只允许退回尚未产生新玩法业务记录的 007。任何拒绝或失败均让外层事务整体回滚。
async function reverse(c) {
  await c.query("SELECT pg_advisory_xact_lock(73101,1)");
  await c.query(`LOCK TABLE public.schema_migration,public.private_room,public.private_seat,
    public.private_event,public.private_receipt IN ACCESS EXCLUSIVE MODE NOWAIT`);
  await checkFenghuoSchema(c);
  if ((await c.query("SELECT 1 FROM private_seat WHERE seat > 4 LIMIT 1")).rowCount)
    throw Error("存在高席");
  const rooms = await roomJournal(c, "seven").load();
  for (const { snapshot } of rooms) {
    if (
      snapshot.fenghuoLineup !== undefined ||
      !six.some((g) => snapshot.format === `free-v2/${g}`)
    )
      throw Error("存在新玩法房间");
    // 成员表决期间仍按原玩法保存快照和事件。六款启动会清提议，须先核对原始目标。
    if (Object.hasOwn(snapshot, "change") && !six.includes(snapshot.change?.game))
      throw Error("存在不兼容换桌目标");
  }
  await checkResume(rooms);
  if (
    (
      await c.query(
        `SELECT 1 FROM private_event
    WHERE event ? 'fenghuo' OR NOT (coalesce(event->>'game','') = ANY($1::text[])) LIMIT 1`,
        [six],
      )
    ).rowCount
  )
    throw Error("存在不兼容历史");
  await c.query(`ALTER TABLE public.private_seat
    DROP CONSTRAINT private_seat_fenghuo_check,
    ADD CONSTRAINT private_seat_party_check CHECK (seat BETWEEN 0 AND 4)`);
  const result = await c.query(
    "DELETE FROM public.schema_migration WHERE name='008_private_seat.sql'",
  );
  assert.equal(result.rowCount, 1);
  await checkFenghuoBase(c);
}

async function transact(fn) {
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    await fn(c);
    await c.query("COMMIT");
  } catch (error) {
    await c.query("ROLLBACK");
    throw error;
  } finally {
    c.release();
  }
}

async function data() {
  const rows = [];
  for (const table of [
    "account",
    "private_room",
    "private_seat",
    "private_event",
    "private_receipt",
    "schema_migration",
  ])
    rows.push(
      (await db.query(`SELECT row_to_json(t)::text AS row FROM ${table} t ORDER BY row`)).rows,
    );
  return rows;
}

async function drill() {
  await checkFenghuoBase(db);
  const before = await data();
  assert.deepEqual(
    before.map((r) => r.length),
    [11, 6, 11, 31, 15, 6],
  );
  const stored = async (catalog) =>
    (await roomJournal(db, catalog).load()).sort((a, b) => a.id.localeCompare(b.id));
  const rooms = await stored();
  const x1Room = rooms.find(({ snapshot }) => snapshot.format === "free-v2/x1");
  assert.deepEqual(x1Room.snapshot.change, { game: "d1", approved: [0] });
  assert.deepEqual(await migrateFenghuo(db), ["008_private_seat.sql"]);
  const upgraded = await data();
  assert.deepEqual(upgraded.slice(0, -1), before.slice(0, -1));
  const trials = [
    ...[5, 6, 7].map((n) => [`UPDATE private_seat SET seat=${n} WHERE seat=4`, /存在高席/]),
    ...["fh5", "fh8"].map((g) => [
      `UPDATE private_room SET snapshot=jsonb_set(snapshot,'{format}','"free-v2/${g}"')
        WHERE snapshot->>'format'='free-v2/m1'`,
      /存在新玩法房间/,
    ]),
    ...["fh5", "fh8", "unknown"].map((g) => [
      `UPDATE private_room SET snapshot=jsonb_set(snapshot,'{change,game}','"${g}"')
       WHERE snapshot->>'format'='free-v2/x1'`,
      /不兼容换桌目标/,
    ]),
    [
      `UPDATE private_room SET snapshot=snapshot#-'{change,game}' WHERE snapshot->>'format'='free-v2/x1'`,
      /不兼容换桌目标/,
    ],
    [
      `UPDATE private_room SET snapshot=jsonb_set(snapshot,'{change}','null')
       WHERE snapshot->>'format'='free-v2/x1'`,
      /不兼容换桌目标/,
    ],
    [
      "UPDATE private_room SET snapshot=snapshot-'format' WHERE snapshot->>'format'='free-v2/x1'",
      /房型/,
    ],
    [
      `UPDATE private_room SET snapshot=jsonb_set(snapshot,'{pause}','null')
       WHERE snapshot->>'format'='free-v2/x1'`,
      /旧版不能完整恢复/,
    ],
    [
      `UPDATE private_event SET event=jsonb_set(event,'{game}','"fh5"')
       WHERE event->>'game'='x1' AND revision=1`,
      /不兼容历史/,
    ],
    ["UPDATE schema_migration SET digest='unknown' WHERE name='008_private_seat.sql'", /历史迁移/],
  ];
  for (const [sql, error] of trials) {
    await assert.rejects(
      transact(async (c) => {
        assert.equal((await c.query(sql)).rowCount, 1);
        await reverse(c);
      }),
      error,
    );
    assert.deepEqual(await data(), upgraded);
  }
  await transact(async (writer) => {
    await writer.query("LOCK TABLE private_room IN ROW EXCLUSIVE MODE");
    await assert.rejects(transact(reverse), { code: "55P03" });
  });
  // 在 DDL 及迁移记录均已改写后、提交前注入失败，校验两者同时撤回。
  await assert.rejects(
    transact(async (c) => {
      await reverse(c);
      throw Error("模拟切换中断");
    }),
    /模拟切换中断/,
  );
  await checkFenghuoSchema(db);
  assert.deepEqual(await data(), upgraded);
  await transact(reverse);
  await checkFenghuoBase(db);
  assert.deepEqual(await data(), before);
  assert.deepEqual(await stored(), rooms);
  await checkResume(await stored());
  await assert.rejects(db.query("UPDATE private_seat SET seat=5 WHERE seat=4"), {
    code: "23514",
    constraint: "private_seat_party_check",
  });
  await assert.rejects(transact(reverse), /尚未应用/);
  assert.deepEqual(await migrateFenghuo(db), ["008_private_seat.sql"]);
  assert.deepEqual(await migrateFenghuo(db), []);
  await checkFenghuoSchema(db);
  assert.deepEqual(await stored("seven"), rooms);
  assert.deepEqual((await data()).slice(0, -1), before.slice(0, -1));
  return {
    restoredGames: six,
    rejected: trials.length + 2,
    interrupted: true,
    reverted: true,
    upgradedAgain: true,
  };
}

try {
  const result = version === "007" ? await seed() : await drill();
  console.log(JSON.stringify({ qa: "fenghuo-rollback", version, ...result }));
} finally {
  await db.end();
}

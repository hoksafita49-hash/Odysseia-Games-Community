// NODE_ENV=test node tests/fenghuo/storage.mjs --transition。仅本次控制器创建的专库。
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { migrate, openPool } from "@odysseia/database";
import {
  checkFenghuoBase,
  checkFenghuoSchema,
  fenghuoDbConfig,
  migrateFenghuoBase,
} from "@odysseia/database/party";
import { roomJournal } from "@odysseia/database/rooms";
import * as d1 from "@odysseia/doudizhu";
import * as mj from "@odysseia/mahjong";
import { assembleSeven, assembleSix } from "@odysseia/server/four/runtime";
import * as x1 from "@odysseia/xiangqi";
import { freePlan, loadFreeEngine } from "../free-v2-01/free-private.mjs";

const { rehearseSeatTransition, transitionProductionSeats } = await import(
  new URL("../../deploy/community/vps/production/seat-transition.mjs", import.meta.url).href
);
const version = process.argv[2];
assert(process.argv.length === 3 && ["007", "008"].includes(version));
assert(process.env.NODE_ENV === "test" && process.env.ODYSSEIA_FENGHUO_QA === "temporary");
assert(!process.env.DATABASE_URL && !process.stdin.isTTY);
const input = readFileSync(0, "utf8");
assert(/^[a-f0-9]{48}\n$/.test(input));
const options = { installed: { d1, x1, m1: mj, m2: mj }, freePlan, loadFreeEngine };
const six = await assembleSix(options);
const seven = await assembleSeven(options);
const factories = { six: six.factory, seven: seven.factory };
const config = fenghuoDbConfig(input.trim());
const pool = openPool({ ...config, max: 1 });
const current = Object.assign(() => true, {
  source: { guildId: "101", channelId: "102", parentId: "103" },
});

async function seed() {
  assert.equal((await pool.query("SELECT 1 FROM pg_tables WHERE schemaname='public'")).rowCount, 0);
  assert.equal((await migrate(pool)).length, 5);
  assert.deepEqual(await migrateFenghuoBase(pool), ["007_private_seat.sql"]);
  const { rows } = await pool.query(
    "INSERT INTO account(discord_id) SELECT (900000000000000000+i)::text FROM generate_series(1,7) AS t(i) RETURNING id",
  );
  const users = rows.map(({ id }, i) => ({ id, displayName: `合成席${i}` }));
  const host = factories.six(
    roomJournal(pool),
    () => 1000,
    () => true,
    true,
  );
  await host.start();
  for (const [i, { game }] of six.offers.entries()) {
    const result = await host.command(
      users[i],
      { type: "create", actionId: randomUUID(), game, mode: "free", preset: "standard" },
      current,
    );
    assert(result.ok);
    if (game === "x1") {
      const { digest } = host.directory(() => 7, true).seat(users[i].id);
      assert(await host.joinDigest(users.at(-1), digest));
      await host.presence(users.at(-1).id, true);
    }
  }
  await host.pause();
  return { waiting: 6, seats: 7 };
}
async function data() {
  const rows = [];
  for (const table of [
    "account",
    "private_room",
    "private_seat",
    "private_event",
    "private_receipt",
  ])
    rows.push(
      (await pool.query(`SELECT row_to_json(t)::text AS row FROM ${table} t ORDER BY row`)).rows,
    );
  return rows;
}

async function drill() {
  await checkFenghuoBase(pool);
  const before = await data();
  assert.deepEqual(
    before.map((t) => t.length),
    [7, 6, 7, 14, 6],
  );
  // 备份由控制器实际还原比对。发布锁、编号及入口状态为合成输入。
  const state = {
    release: "a".repeat(40),
    backup: "b".repeat(32),
    restoreVerified: true,
    frozen: true,
    reopened: false,
    businessWrites: 0,
    activeGames: 0,
  };
  const barrier = async () => state;
  const up = { direction: "up", pool, factories, barrier };
  assert.throws(() => transitionProductionSeats(up), /只接受正式库/);
  for (const missing of [
    { restoreVerified: false },
    { activeGames: 1 },
    { frozen: false },
    { reopened: true },
    { businessWrites: 1 },
  ])
    await assert.rejects(
      rehearseSeatTransition({ ...up, barrier: async () => ({ ...state, ...missing }) }),
      /不允许切换/,
    );
  const blocker = openPool(config);
  try {
    await blocker.query("SELECT 1");
    await assert.rejects(rehearseSeatTransition(up), /其他数据库连接/);
  } finally {
    await blocker.end();
  }
  let calls = 0;
  await assert.rejects(
    rehearseSeatTransition({
      ...up,
      barrier: async () => (++calls === 1 ? state : { ...state, backup: "c".repeat(32) }),
    }),
    /依据已变/,
  );
  await checkFenghuoBase(pool);
  assert.deepEqual(await data(), before);
  const receipt = await rehearseSeatTransition(up);
  assert.equal(receipt.rooms, 6);
  await checkFenghuoSchema(pool);
  await assert.rejects(rehearseSeatTransition(up), /历史迁移/);
  const down = { ...up, direction: "down", receipt };
  await assert.rejects(rehearseSeatTransition({ ...down, receipt: null }), /升级回执/);
  await assert.rejects(
    rehearseSeatTransition({ ...down, receipt: { ...receipt, checkpoint: "0".repeat(64) } }),
    /房间记录已变化/,
  );
  calls = 0;
  await assert.rejects(
    rehearseSeatTransition({
      ...down,
      barrier: async () => (++calls === 1 ? state : { ...state, reopened: true }),
    }),
    /不允许切换/,
  );
  await checkFenghuoSchema(pool);
  assert.deepEqual(await data(), before);
  assert.equal((await rehearseSeatTransition(down)).to, "007");
  await checkFenghuoBase(pool);
  assert.deepEqual(await data(), before);
  down.receipt = await rehearseSeatTransition(up);
  await checkFenghuoSchema(pool);
  assert.deepEqual(await data(), before);

  // 模拟宿主错误声称空闲。在真实七款装配中恢复两名象棋参局者并开局，再按停点回读。
  const journal = roomJournal(pool, "seven");
  const { snapshot } = (await journal.load()).find((r) => r.snapshot.format === "free-v2/x1");
  const host = factories.seven(
    journal,
    () => 2000,
    () => true,
    true,
  );
  await host.start();
  assert.equal(host.assertRestored(), 0);
  for (const m of snapshot.members) await host.presence(m.id, true);
  for (const m of snapshot.members) {
    const { roomId, gameId, readyEpoch } = host.view(m.id);
    assert(
      (
        await host.command(
          m,
          { roomId, gameId, readyEpoch, actionId: randomUUID(), type: "ready", ready: true },
          current,
        )
      ).ok,
    );
  }
  assert.equal(host.directory(() => 7, true).summary().playing, 1);
  await host.pause();
  const playing = await data();
  await assert.rejects(rehearseSeatTransition(down), /仍有进行中/);
  await checkFenghuoSchema(pool);
  assert.deepEqual(await data(), playing);
  return {
    cycle: ["007", "008", "007", "008"],
    rooms: receipt.rooms,
    preserved: true,
    blockedPlaying: true,
  };
}
try {
  const result = version === "007" ? await seed() : await drill();
  console.log(JSON.stringify({ qa: "seat-transition", version, ...result }));
} finally {
  await pool.end();
}

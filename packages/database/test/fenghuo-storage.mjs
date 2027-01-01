// 仅临时专库控制器调用。真实 PostgreSQL、合成房间与账户，不启动游戏服务。
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { checkSchema, migrate, openPool } from "@odysseia/database";
import {
  checkFenghuoBase,
  checkFenghuoSchema,
  fenghuoDbConfig,
  migrateFenghuo,
  migrateFenghuoBase,
} from "@odysseia/database/party";
import { roomJournal } from "@odysseia/database/rooms";

let stage = "临时专库参数";
function configuration() {
  assert.ok(
    process.argv.length === 2 &&
      process.env.NODE_ENV === "test" &&
      process.env.ODYSSEIA_FENGHUO_QA === "temporary" &&
      !process.env.DATABASE_URL &&
      !process.stdin.isTTY,
  );
  const input = readFileSync(0, "utf8");
  assert.ok(/^[0-9a-f]{48}\r?\n$/.test(input));
  return fenghuoDbConfig(input.trim());
}

function change(id, game, revision, accounts, kind, owner = accounts.at(-1)) {
  const members = accounts.map((account, seat) => ({ id: account, seat }));
  const at = revision * 1000;
  const snapshot = {
    id,
    revision,
    format: `free-v2/${game}`,
    gameId: null,
    snapshot: null,
    members: members.map((m) => ({
      ...m,
      displayName: `测试席${m.seat}`,
      ready: false,
      until: null,
    })),
    held: [],
    host: 0,
    epoch: 1,
    readyEpoch: revision,
    publicRevision: revision,
    locator: randomUUID(),
    offset: 0,
    at,
    pause: kind === "pause" ? at : null,
    waitingUntil: at + 1800000,
  };
  const event = { kind, game, at, gameId: null, seq: null };
  const actionId = randomUUID();
  const digest = createHash("sha256").update(actionId).digest("hex");
  return {
    record: { id, revision, snapshot },
    event,
    members,
    receipts: owner ? [{ owner, actionId, digest }] : [],
  };
}

async function verify() {
  const config = configuration();
  let db = openPool(config);
  const table = randomUUID();
  const five = randomUUID();
  const prior = randomUUID();
  const seats = async (id) =>
    (
      await db.query(
        "SELECT account_id AS id,seat FROM private_seat WHERE room_id=$1 ORDER BY seat",
        [id],
      )
    ).rows;
  const rawSeat = (room, id, seat) =>
    db.query("INSERT INTO private_seat(room_id,account_id,seat) VALUES($1,$2,$3)", [
      room,
      id,
      seat,
    ]);
  async function refuseOld() {
    await assert.rejects(checkFenghuoBase(db), /历史迁移/);
    await assert.rejects(migrateFenghuoBase(db), /历史迁移/);
    await assert.rejects(checkSchema(db), /历史迁移/);
    await assert.rejects(migrate(db), /历史迁移/);
    await checkFenghuoSchema(db);
  }
  try {
    stage = "全新专库与 005 边界";
    const { rows } = await db.query(
      `SELECT current_database()='odysseia_fenghuo_test' AND current_schema()='public'
        AND current_user='odysseia'
        AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_tables WHERE schemaname='public') AS empty`,
    );
    assert.equal(rows[0].empty, true);
    assert.equal((await migrate(db)).length, 5);
    await assert.rejects(migrateFenghuo(db), /历史迁移/);
    await checkSchema(db);

    stage = "007 满五席及原约束";
    assert.deepEqual(await migrateFenghuoBase(db), ["007_private_seat.sql"]);
    await checkFenghuoBase(db);
    await assert.rejects(checkFenghuoSchema(db), /尚未应用/);
    const accounts = (
      await db.query(
        "INSERT INTO account(discord_id) SELECT (900000000000000000+i)::text FROM generate_series(1,19) AS t(i) RETURNING id",
      )
    ).rows.map((r) => r.id);
    const legacy = change(prior, "fuse", 1, accounts.slice(0, 5), "create");
    await roomJournal(db).save(legacy);
    await assert.rejects(rawSeat(prior, accounts[5], 5), {
      code: "23514",
      constraint: "private_seat_party_check",
    });
    assert.deepEqual(await migrateFenghuoBase(db), []);

    stage = "带数据并发升级、重跑与回退保护";
    assert.deepEqual((await Promise.all([migrateFenghuo(db), migrateFenghuo(db)])).flat(), [
      "008_private_seat.sql",
    ]);
    assert.deepEqual(await migrateFenghuo(db), []);
    await refuseOld();
    let journal = roomJournal(db, "seven");
    assert.deepEqual(await journal.load(), [legacy.record]);
    assert.deepEqual(await seats(prior), legacy.members);

    stage = "八席逐席加入与最后一席竞态";
    const first = accounts.slice(5, 12);
    for (let n = 1; n <= first.length; n++) {
      const step = change(table, "fh8", n, first.slice(0, n), n === 1 ? "create" : "join");
      await journal.save(step);
      assert.deepEqual(await seats(table), step.members);
    }
    const choices = accounts
      .slice(12, 14)
      .map((id) => change(table, "fh8", 8, [...first, id], "join"));
    const attempts = await Promise.allSettled(choices.map((step) => journal.save(step)));
    assert.equal(attempts.filter((a) => a.status === "fulfilled").length, 1);
    const lost = attempts.findIndex((a) => a.status === "rejected");
    assert.equal(attempts[lost].reason.message, "房间版本冲突");
    const loser = choices[lost].receipts[0];
    const win = choices[1 - lost];
    const last = win.receipts[0];
    assert.equal(await journal.receipt(loser.owner, loser.actionId), null);
    assert.deepEqual(await seats(table), win.members);

    stage = "物理席号、同房同席和跨房账户唯一";
    for (const index of [-1, 8])
      await assert.rejects(rawSeat(table, loser.owner, index), {
        code: "23514",
        constraint: "private_seat_fenghuo_check",
      });
    await assert.rejects(rawSeat(table, loser.owner, 7), {
      code: "23505",
      constraint: "private_seat_room_id_seat_key",
    });
    await assert.rejects(rawSeat(prior, last.owner, 5), {
      code: "23505",
      constraint: "private_seat_pkey",
    });
    await refuseOld();
    assert.deepEqual(await seats(table), win.members);

    stage = "五人桌上限与换房原子回滚";
    const smaller = change(five, "fh5", 1, accounts.slice(14), "create");
    await journal.save(smaller);
    const sixth = change(five, "fh5", 2, [...accounts.slice(14), loser.owner], "join");
    await assert.rejects(journal.save(sixth), /房型/);
    const leave = change(table, "fh8", 9, first, "leave", last.owner);
    const busy = change(five, "fh5", 2, [...accounts.slice(14, 18), accounts[0]], "join");
    assert.equal(await journal.move(leave, busy), false);
    assert.deepEqual(await seats(five), smaller.members);
    assert.deepEqual(await seats(table), win.members);
    assert.equal(await journal.receipt(last.owner, leave.receipts[0].actionId), null);

    stage = "八席停点、断开连接池后原房原席恢复";
    const pause = change(table, "fh8", 9, [...first, last.owner], "pause", null);
    await journal.save(pause);
    await db.end();
    db = openPool(config);
    await checkFenghuoSchema(db);
    journal = roomJournal(db, "seven");
    const restored = await journal.load();
    assert.equal(restored.length, 3);
    for (const step of [legacy, smaller, pause]) {
      assert.deepEqual(
        restored.find((row) => row.id === step.record.id),
        step.record,
      );
      assert.deepEqual(await seats(step.record.id), step.members);
    }
    assert.equal(await journal.receipt(last.owner, last.actionId), last.digest);

    stage = "离开、空房回收与逐修订核对";
    await journal.save(change(table, "fh8", 10, first, "leave", last.owner));
    assert.deepEqual(await seats(table), win.members.slice(0, 7));
    await journal.save(change(table, "fh8", 11, [], "close"));
    await journal.save(change(five, "fh5", 2, [], "close"));
    await journal.save(change(prior, "fuse", 2, [], "close"));
    assert.deepEqual(await journal.load(), []);
    assert.equal((await db.query("SELECT 1 FROM private_seat")).rowCount, 0);
    const audit = await db.query(
      `SELECT e.revision::int AS revision,count(a.action_id)::int AS receipts
       FROM private_event e LEFT JOIN private_receipt a USING(room_id,revision)
       WHERE e.room_id=$1 GROUP BY e.revision ORDER BY e.revision`,
      [table],
    );
    assert.deepEqual(
      audit.rows,
      Array.from({ length: 11 }, (_, i) => ({
        revision: i + 1,
        receipts: i < 8 || i === 9 ? 1 : 0,
      })),
    );
    assert.equal(await journal.receipt(last.owner, last.actionId), last.digest);
    await refuseOld();
  } finally {
    await db.end();
  }
}

try {
  await verify();
  console.log(
    JSON.stringify({ qa: "fenghuo-storage", ok: true, seats: [5, 8], revisions: 11, receipts: 9 }),
  );
} catch (error) {
  const at = String(error?.stack).match(/(?:fenghuo-storage\.mjs|party\.js|rooms\.js):\d+:\d+/g);
  const code = /^[A-Z0-9_]{4,30}$/.test(error?.code) ? error.code : undefined;
  console.log(JSON.stringify({ qa: "fenghuo-storage", ok: false, stage, code, at }));
  process.exitCode = 1;
}

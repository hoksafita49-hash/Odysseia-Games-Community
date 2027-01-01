import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { checkSchema, dbConfig, migrate, openPool } from "@odysseia/database";
import { checkout, history, priorScripts, roomTables } from "./migrations.mjs";

assert.equal(process.argv.length, 2, "升级样本仅来自本工作区");
const config = dbConfig(process.env);
const port = Number(process.env.Y03_PG);
assert.match(process.env.Y03_PROJECT ?? "", /^ody-y03-qa11-[a-f0-9]{16}$/);
assert.ok(
  process.env.NODE_ENV === "test" &&
    config.database === "odysseia_test" &&
    config.host === "127.0.0.1",
);
assert.ok(Number.isInteger(port) && port >= 31000 && port < 39000);
const expected = checkout();
const prior = priorScripts(expected.version);

// 旧结构由固定历史 SQL 构成。先验空库，单事务写入结构和原始摘要，再用待验版本升级。
async function createPrevious(db) {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(`SELECT current_database()='odysseia_test'
      AND current_user='odysseia' AND current_schema()='public'
      AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_tables WHERE schemaname='public') AS empty`);
    assert.equal(rows[0].empty, true, "仅允许本次空测试库");
    await client.query(`CREATE TABLE schema_migration(
      name text PRIMARY KEY, digest text NOT NULL, applied_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
    for (const { name, sql, digest } of prior) {
      await client.query(sql);
      await client.query("INSERT INTO schema_migration(name,digest) VALUES ($1,$2)", [
        name,
        digest,
      ]);
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

const db = openPool({ ...config, port });
try {
  assert.equal(
    (await db.query("SELECT to_regclass('public.schema_migration') AS name")).rows[0].name,
    null,
  );
  const hasRooms = expected.version === "006";
  await createPrevious(db);
  await history(db, expected.prior);
  const { rows: baseline } = await db.query("SELECT * FROM schema_migration ORDER BY name");
  assert.deepEqual(
    baseline.map(({ name, digest }) => ({ name, digest })),
    prior.map(({ name, digest }) => ({ name, digest })),
  );
  const account = (
    await db.query("INSERT INTO account(discord_id) VALUES ('700000001') RETURNING id")
  ).rows[0].id;
  const digest = () => randomBytes(32).toString("hex");
  await db.query(
    "INSERT INTO oauth_transaction(state_hash,pre_hash,verifier_box,binding,destination,expires_at) VALUES ($1,$2,'fixture','qa','home',now()+interval '1 hour')",
    [digest(), digest()],
  );
  for (const revoked of [false, true]) {
    const hash = digest();
    const result = await db.query(
      `INSERT INTO web_session(account_id,auth_ver,current_hash,payload_box,idle_until,expires_at,upstream_revoked_order)
 VALUES ($1,1,$2,$3,now()+interval '30 minutes',now()+interval '1 hour',$4) RETURNING id`,
      [account, hash, revoked ? null : "fixture", revoked ? 2 : null],
    );
    await db.query("INSERT INTO web_session_key(digest,session_id) VALUES ($1,$2)", [
      hash,
      result.rows[0].id,
    ]);
  }
  if (hasRooms) {
    const { roomJournal } = await import("@odysseia/database/rooms");
    const { PrivateRooms } = await import("@odysseia/server/rooms");
    const { bluffEngine } = await import("@odysseia/bluff-deck");
    const runtime = new PrivateRooms(bluffEngine, roomJournal(db));
    await runtime.start();
    const reply = await runtime.command(
      { id: account, displayName: "测试房主" },
      { type: "create", turnMs: 20000, actionId: randomUUID() },
    );
    assert.ok(reply.ok && reply.room?.phase === "waiting");
  }
  async function read() {
    const snapshot = [];
    for (const table of [
      "account",
      "oauth_transaction",
      "web_session",
      "web_session_key",
      ...(hasRooms ? roomTables : []),
    ]) {
      const rows = await db.query(`SELECT * FROM ${table} ORDER BY 1`);
      snapshot.push(rows.rows);
    }
    return snapshot;
  }
  await db.query("SELECT state_hash,pre_hash,authorization_order FROM oauth_transaction LIMIT 0");
  await db.query(
    "SELECT current_hash,session_id,upstream_revoked_order FROM web_session JOIN web_session_key ON id=session_id LIMIT 0",
  );
  await db.query("SELECT id,discord_id,auth_ver,banned_until FROM account LIMIT 0");
  const before = await read();
  assert.deepEqual(
    before.map((rows) => rows.length),
    hasRooms ? [1, 1, 2, 2, 1, 1, 1, 1] : [1, 1, 2, 2],
  );
  assert.ok(before[1][0].authorization_order !== null);
  await assert.rejects(checkSchema(db), /存在未应用的迁移/);
  assert.deepEqual(await migrate(db), expected.change);
  await checkSchema(db);
  assert.deepEqual(await migrate(db), []);
  await history(db, expected.files);
  const { rows: upgraded } = await db.query("SELECT * FROM schema_migration ORDER BY name");
  assert.deepEqual(upgraded.slice(0, baseline.length), baseline);
  assert.deepEqual(await read(), before);
  for (const table of expected.newTables) {
    assert.equal((await db.query(`SELECT 1 FROM ${table}`)).rowCount, 0);
  }
  console.log(expected.marker);
} finally {
  await db.end();
}

// 仅供临时 PostgreSQL 父进程运行。两代授权使用合成上游，房间读写走正式数据库模块。
import { isDeepStrictEqual as same } from "node:util";

const source = "odysseia_test";
const target = "odysseia_test_restored";
const migrations = [
  "001_account.sql",
  "002_web_auth.sql",
  "003_ban_version.sql",
  "004_upstream_revocation.sql",
  "005_private_rooms.sql",
];
const check = (ok) => {
  if (!ok) throw Error("隔离复局核对失败");
};
let stage = "本机隔离输入";

async function readLine(input, limit) {
  let line = "";
  for (;;) {
    const { done, value } = await input.next();
    check(!done && value.length + line.length <= limit && value.every((c) => c < 128));
    line += value.toString("ascii");
    if (line.includes("\n")) {
      check(line.indexOf("\n") === line.length - 1 && !line.includes("\r"));
      return line.slice(0, -1);
    }
  }
}

export function parseTestFrame(line) {
  const frame = JSON.parse(line);
  check(
    frame &&
      Object.keys(frame).length === 2 &&
      typeof frame.password === "string" &&
      /^[a-f0-9]{48}$/.test(frame.password) &&
      typeof frame.systemId === "string" &&
      /^[1-9]\d{0,19}$/.test(frame.systemId) &&
      JSON.stringify(frame) === line,
  );
  return frame;
}

async function verifyInstance(db, database, systemId) {
  const {
    rows: [row],
  } = await db.query(
    "SELECT current_database() AS name, current_user AS role, " +
      "current_setting('server_version_num') AS version, system_identifier::text AS cluster, " +
      "(SELECT datallowconn FROM pg_database WHERE datname='odysseia_test') AS writable_source, " +
      "(SELECT array_agg(datname::text ORDER BY datname) FROM pg_database WHERE NOT datistemplate) AS dbs, " +
      "(SELECT count(*)::int FROM pg_class WHERE relnamespace='public'::regnamespace) AS objects " +
      "FROM pg_control_system()",
  );
  const first = database === source;
  check(
    row.name === database &&
      row.role === "odysseia" &&
      row.cluster === systemId &&
      row.writable_source === first &&
      row.version === "180007" &&
      (first ? row.objects === 0 : row.objects > 0) &&
      same(row.dbs, first ? [source, "postgres"] : [source, target, "postgres"]),
  );
}

// 对照独立的已提交事件记录。数据库只保留最新快照，回执和事件必须逐笔匹配。
export async function verifyPause(db, journal, rows, plies) {
  check(plies === 10 || plies === 23);
  const last = rows.at(-1);
  check(last?.event.kind === "pause" && last.record.snapshot.pause === last.event.at);
  check(last.record.revision === rows.length && last.members.length === 2);
  check(
    rows.every(
      (r, i) =>
        r.event.game === "x1" && r.record.revision === i + 1 && r.record.id === last.record.id,
    ),
  );
  const count = (kind) => rows.filter((r) => r.event.kind === kind).length;
  check(count("act") === plies && count("resume") === (plies === 10 ? 0 : 1));
  check(count("again") === (plies === 10 ? 0 : 2));
  // JSONB 去掉 undefined 属性，先按持久化格式转换用于对照的内存副本。
  const json = (obj) => JSON.parse(JSON.stringify(obj));
  check(same(await journal.load(), [json(last.record)]));
  const all = async (sql) => (await db.query(sql)).rows;
  const events = await all(
    "SELECT room_id AS id, revision::int, event FROM private_event ORDER BY revision",
  );
  check(
    same(
      events,
      rows.map(({ record: { id, revision }, event }) => ({ id, revision, event: json(event) })),
    ),
  );
  const seats = await all(
    "SELECT room_id AS room, account_id AS id, seat FROM private_seat ORDER BY seat",
  );
  check(
    same(
      seats,
      last.members
        .map(({ id, seat }) => ({ room: last.record.id, id, seat }))
        .sort((a, b) => a.seat - b.seat),
    ),
  );
  const receipts = await all(
    'SELECT room_id AS room, account_id AS owner, action_id AS "actionId", digest, ' +
      "revision::int FROM private_receipt ORDER BY revision, action_id",
  );
  check(
    same(
      receipts,
      rows.flatMap(({ record, receipts }) =>
        receipts.map(({ owner, actionId, digest }) => ({
          room: record.id,
          owner,
          actionId,
          digest,
          revision: record.revision,
        })),
      ),
    ),
  );
}

async function run() {
  check(
    process.platform === "win32" &&
      process.env.NODE_ENV === "test" &&
      process.argv.length === 2 &&
      !process.stdin.isTTY &&
      !process.stdout.isTTY &&
      !process.env.DATABASE_URL &&
      !Object.keys(process.env).some((k) => /^PG/i.test(k)),
  );
  const input = process.stdin[Symbol.asyncIterator]();
  const { password, systemId } = parseTestFrame(await readLine(input, 144));
  const { dbConfig, openPool, migrate, checkSchema } = await import("@odysseia/database");
  const { roomJournal } = await import("@odysseia/database/rooms");
  const { restartX1 } = await import("../free-v2-15/restart-x1.mjs");
  const config = dbConfig({
    NODE_ENV: "test",
    LOCAL_TEST_PG_PORT: "55511",
    LOCAL_PG_PASSWORD: password,
  });
  check(config.database === source && config.host === "127.0.0.1" && config.port === 55511);
  let pool, journal, history, log, owners;
  let loaded = false,
    replayed = false,
    switched = false,
    failed = false;
  async function close() {
    if (pool) {
      const previous = pool;
      pool = undefined;
      await previous.end();
    }
  }
  let lastMove;
  const storage = {
    async open({ restored, accounts, logs }) {
      check(!pool && switched === restored && !failed);
      stage = restored ? "还原库身份及首局停点" : "临时源库身份及迁移";
      const database = restored ? target : source;
      pool = openPool({ ...config, database, max: 1, idleTimeoutMillis: 0 }, () => {
        failed = true;
      });
      await verifyInstance(pool, database, systemId);
      if (!restored) {
        check(same(await migrate(pool), migrations) && (await migrate(pool)).length === 0);
        log = logs;
      }
      await checkSchema(pool);
      const db = pool,
        rooms = roomJournal(db);
      journal = rooms;
      if (restored) {
        await verifyPause(db, rooms, history, 10);
        const accountsInDb = await db.query(
          "SELECT discord_id AS id, id AS owner FROM account ORDER BY discord_id",
        );
        check(same(accountsInDb.rows, owners));
      }
      stage = restored ? "恢复原席及后十三手与再开" : "合成双席至第十手";
      return {
        async load() {
          const records = await rooms.load();
          check(records.length === Number(restored));
          if (restored) loaded = true;
          return records;
        },
        async receipt(...args) {
          const result = await rooms.receipt(...args);
          if (
            restored &&
            result !== null &&
            lastMove.owner === args[0] &&
            lastMove.actionId === args[1] &&
            lastMove.digest === result
          )
            replayed = true;
          return result;
        },
        async save(change) {
          check(pool === db && !failed);
          if (!restored && !owners) {
            owners = Array.from(accounts, ([id, user]) => ({ id, owner: user.accountId })).sort(
              (a, b) => a.id.localeCompare(b.id),
            );
            check(
              same(
                owners.map((o) => o.id),
                ["8200000000000200", "8200000000000201"],
              ),
            );
            for (const { id, owner } of owners)
              await db.query("INSERT INTO account (id,discord_id) VALUES ($1,$2)", [owner, id]);
          }
          await rooms.save(change);
        },
      };
    },
    async restore() {
      stage = "源停点核对和关闭连接池";
      check(!switched && !failed && log.size === 1);
      history = log.values().next().value;
      await verifyPause(pool, journal, history, 10);
      const receipts = history.findLast((row) => row.event.kind === "act").receipts;
      check(receipts.length === 1);
      [lastMove] = receipts;
      await close();
      stage = "隔离换库";
      process.stdout.write("PAUSED\n");
      check((await readLine(input, 16)) === "RESTORED");
      switched = true;
    },
  };
  try {
    await restartX1(storage);
    stage = "目标库终局再开及回执";
    check(switched && loaded && replayed && !failed);
    await verifyPause(pool, journal, history, 23);
  } finally {
    await close();
  }
  check(!failed);
}

if (import.meta.main) {
  try {
    await run();
    process.stdout.write("PASSED\n");
  } catch {
    console.error("未通过", stage);
    process.exitCode = 1;
  } finally {
    process.stdin.destroy();
  }
}

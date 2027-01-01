// 仅由临时回迁父进程调用。第三库只读，恢复后的续着只留在内存。
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual as same } from "node:util";
import { freePlan } from "../free-v2-01/free-private.mjs";
import { parseTestFrame } from "./community-restart.mjs";

const target = "odysseia_test_returned";
const check = (ok) => {
  if (!ok) throw Error("临时回迁验证未通过");
};

async function input(stream) {
  let data = "";
  for await (const bytes of stream) {
    check(data.length + bytes.length <= 144 && bytes.every((byte) => byte < 128));
    data += bytes.toString("ascii");
  }
  check(data.endsWith("\n") && !data.includes("\r") && data.indexOf("\n") === data.length - 1);
  return parseTestFrame(data.slice(0, -1));
}

async function identity(pool, systemId) {
  const {
    rows: [r],
  } = await pool.query(
    "SELECT current_database() AS name,current_user AS role,system_identifier::text AS cluster," +
      "current_setting('transaction_read_only') AS ro,current_setting('server_version_num') AS version," +
      "(SELECT json_object_agg(datname,datallowconn) FROM pg_database WHERE NOT datistemplate) AS dbs " +
      "FROM pg_control_system()",
  );
  check(
    r.name === target &&
      r.role === "odysseia" &&
      r.cluster === systemId &&
      r.ro === "on" &&
      r.version === "180007" &&
      same(r.dbs, {
        odysseia_test: false,
        odysseia_test_restored: false,
        [target]: true,
        postgres: true,
      }),
  );
}

export async function resumeReturned({ row, events, ids, api, runtime }) {
  const r = row.snapshot;
  check(
    ids.length === 2 &&
      ids[0] !== ids[1] &&
      r.format === "free-v2/x1" &&
      r.members.length === 2 &&
      r.members.every((m) => ids[m.seat] === m.id) &&
      r.held.length === 0 &&
      Number.isSafeInteger(r.pause) &&
      r.at === r.pause &&
      events.length === row.revision &&
      events.every((e) => e.game === "x1") &&
      events.at(-1).kind === "pause" &&
      events.at(-1).at === r.pause &&
      events.at(-1).gameId === r.gameId,
  );
  const acts = events.filter((event) => event.kind === "act");
  const again = events.filter((event) => event.kind === "again");
  check(
    acts.length === 23 &&
      acts.every((event, i) => event.gameId === acts[0].gameId && event.seq === i + 2) &&
      again.length === 2 &&
      again[0].gameId === acts[0].gameId &&
      again[1].gameId !== acts[0].gameId &&
      again[1].gameId === r.gameId &&
      again[1].seq === 1 &&
      again[1].at <= r.at,
  );
  const deadline = again[1].at + 600000;
  const plan = freePlan("x1");
  const writes = [];
  const journal = {
    async load() {
      return [structuredClone(row)];
    },
    async save(change) {
      writes.push(structuredClone(change));
    },
    async receipt() {
      return null;
    },
  };
  const rooms = runtime.launchRooms(plan, runtime.launchPort(plan, api))(
    journal,
    Date.now,
    async () => false,
  );
  await rooms.start();
  rooms.assertRestored();
  check(
    writes.length === 1 &&
      writes[0].event.kind === "resume" &&
      writes[0].event.at === r.pause &&
      writes[0].record.revision === row.revision + 1 &&
      same(writes[0].record.snapshot.snapshot, r.snapshot),
  );
  for (const id of ids) await rooms.presence(id, true);
  const initial = ids.map((id) => rooms.view(id));
  for (const [seat, room] of initial.entries()) {
    const { view, clock } = room.frame;
    check(
      room.self === seat &&
        room.roomId === row.id &&
        room.gameId === r.gameId &&
        room.epoch === r.epoch + 1 &&
        room.stateVersion === 1 &&
        room.phase === "playing" &&
        room.members.every((m) => m.online) &&
        view.seat === seat &&
        view.turn === "red" &&
        view.line.length === 0 &&
        view.board.filter(Boolean).length === 32 &&
        same(view.board, initial[0].frame.view.board) &&
        clock.deadline === deadline &&
        clock.now >= r.pause &&
        view.clocks.red === deadline - clock.now &&
        view.clocks.black === 600000,
    );
  }
  const actor = initial[0].frame.view.red;
  const move = { from: "b2", to: "e2" };
  check(initial[actor].frame.view.legal.some((candidate) => same(candidate, move)));
  const reply = await rooms.command(
    { id: ids[actor] },
    {
      type: "act",
      roomId: row.id,
      gameId: r.gameId,
      actionId: randomUUID(),
      expectedVersion: 1,
      action: { type: "move", ...move },
    },
    () => true,
  );
  check(
    reply.ok &&
      ids.every((id) => {
        const next = rooms.view(id);
        return (
          next.stateVersion === 2 &&
          next.gameId === r.gameId &&
          next.frame.view.turn === "black" &&
          same(next.frame.view.line, [move])
        );
      }),
  );
  await rooms.pause();
  check(
    same(
      writes.map((w) => w.event.kind),
      ["resume", "presence", "presence", "act", "pause"],
    ) &&
      writes[3].receipts.length === 1 &&
      writes[3].receipts[0].owner === ids[actor],
  );
}

async function run() {
  check(
    process.platform === "win32" &&
      process.env.NODE_ENV === "test" &&
      process.argv.length === 2 &&
      !process.stdin.isTTY &&
      !process.stdout.isTTY &&
      Object.keys(process.env).every((name) =>
        ["SYSTEMROOT", "NODE_ENV"].includes(name.toUpperCase()),
      ),
  );
  const { password, systemId } = await input(process.stdin);
  const { dbConfig, openPool, checkSchema } = await import("@odysseia/database");
  const { roomJournal } = await import("@odysseia/database/rooms");
  const runtime = await import("@odysseia/server/four/runtime");
  const api = await import("@odysseia/xiangqi");
  const config = dbConfig({
    NODE_ENV: "test",
    LOCAL_TEST_PG_PORT: "55511",
    LOCAL_PG_PASSWORD: password,
  });
  check(
    config.host === "127.0.0.1" && config.port === 55511 && config.database === "odysseia_test",
  );
  let failed = false;
  const pool = openPool({ ...config, database: target, max: 1, idleTimeoutMillis: 0 }, () => {
    failed = true;
  });
  try {
    await identity(pool, systemId);
    await checkSchema(pool);
    const journal = roomJournal(pool);
    const before = await journal.load();
    check(before.length === 1);
    const { rows: seats } = await pool.query(
      "SELECT s.account_id AS id,s.seat,a.discord_id AS player FROM private_seat s " +
        "JOIN account a ON a.id=s.account_id WHERE s.room_id=$1 ORDER BY s.seat",
      [before[0].id],
    );
    check(
      seats.length === 2 &&
        seats.every((seat, i) => seat.seat === i && seat.player === `820000000000020${i}`),
    );
    const { rows } = await pool.query(
      "SELECT revision::int,event FROM private_event WHERE room_id=$1 ORDER BY revision",
      [before[0].id],
    );
    check(rows.every((entry, i) => entry.revision === i + 1));
    await resumeReturned({
      row: before[0],
      events: rows.map((e) => e.event),
      ids: seats.map((s) => s.id),
      api,
      runtime,
    });
    await identity(pool, systemId);
    check(same(await journal.load(), before));
  } finally {
    await pool.end();
  }
  check(!failed);
}

if (import.meta.main) {
  try {
    await run();
    process.stdout.write("RETURNED\n");
  } catch {
    process.exitCode = 1;
  }
}

// 由外层在全新、独占、无外网的临时专库内单档调用。沿用 tests/party/storage.mjs 的两行输入。
import { randomBytes } from "node:crypto";
import { fstatSync, readdirSync, readSync } from "node:fs";
import { createRequire } from "node:module";
import { networkInterfaces } from "node:os";
import { capacityArgs, planSix, workload } from "./mixed.mjs";
import { monitor } from "./monitor.mjs";
import { addSpectators } from "./spectators.mjs";
import { isolation, localTarget, transport } from "./transport.mjs";

function requireTest(condition) {
  if (!condition) throw Error("仅限隔离容量用例");
}

function credentials() {
  const data = Buffer.alloc(99);
  let used = 0;
  try {
    while (used < data.length) {
      const n = readSync(0, data, used, data.length - used, null);
      if (!n) break;
      used += n;
    }
    return data.subarray(0, used);
  } catch (error) {
    data.fill(0);
    throw error;
  }
}

export function inputs(args, env, tty, read) {
  const options = capacityArgs(args);
  requireTest(
    options &&
      env.NODE_ENV === (options.isolated ? "test" : "development") &&
      env.ODYSSEIA_PARTY_QA === "temporary" &&
      env.ODYSSEIA_CAPACITY_QA === "isolated" &&
      !tty,
  );
  const bytes = read();
  try {
    requireTest(bytes.length === 98 && /^(?:[0-9a-f]{48}\n){2}$/.test(bytes.toString("latin1")));
    const pg = bytes.toString("ascii", 0, 48),
      cache = bytes.toString("ascii", 49, 97);
    requireTest(pg !== cache);
    if (options.isolated)
      return {
        NODE_ENV: "test",
        AUTH_MODE: "isolated",
        LOCAL_PG_PASSWORD: pg,
        LOCAL_REDIS_PASSWORD: cache,
      };
    return {
      NODE_ENV: "development",
      AUTH_MODE: "discord-test",
      LOCAL_PG_PASSWORD: pg,
      LOCAL_REDIS_PASSWORD: cache,
      DISCORD_CLIENT_ID: "100000000000000001",
      DISCORD_CLIENT_SECRET: randomBytes(32).toString("hex"),
      DISCORD_REDIRECT_URI: "http://127.0.0.1:3000/api/v1/auth/discord/callback",
      AUTH_POLICY_VERSION: "1",
      SESSION_SECRET: randomBytes(32).toString("hex"),
      DISCORD_GUILD_RULES: JSON.stringify([{ guildId: "102", roleIds: ["202"] }]),
    };
  } finally {
    bytes.fill(0);
  }
}

async function emptyCache(config) {
  const { createClient } = createRequire(import.meta.resolve("@odysseia/server"))("@redis/client");
  const cache = createClient({
    socket: {
      host: config.host,
      port: config.port,
      connectTimeout: 1500,
      reconnectStrategy: false,
    },
    password: config.password,
    disableOfflineQueue: true,
    commandOptions: { timeout: 1500 },
  });
  let failed = false;
  cache.on("error", () => {
    failed = true;
  });
  try {
    await cache.connect();
    requireTest((await cache.dbSize()) === 0 && !failed);
  } finally {
    if (cache.isOpen) cache.destroy();
  }
}

// 逐人匹配原房、原席、局号、快照代次，另逐笔关联动作、所属账号、回执和房间修订。
export async function audit(db, { tables, viewers = [] }) {
  const expected = tables.flatMap((t) =>
    t.identities.map(({ id }, seat) => ({
      actor: id,
      seat,
      room: t.id,
      game: t.game,
      round: t.gameId,
      epoch: t.epoch,
    })),
  );
  const actions = tables.flatMap((t) => t.actions);
  const {
    rows: [row],
  } = await db.query(
    `WITH expected AS (
       SELECT * FROM jsonb_to_recordset($1::jsonb)
         AS v(actor text,seat smallint,room uuid,game text,round uuid,epoch int)
     ), submitted AS (
       SELECT * FROM jsonb_to_recordset($2::jsonb)
         AS v(actor text,action uuid,room uuid,game text,round uuid)
     ), confirmed AS (
       SELECT e.room_id,e.revision
       FROM submitted x JOIN account a ON a.discord_id=x.actor
       JOIN private_receipt p ON p.account_id=a.id AND p.action_id=x.action AND p.room_id=x.room
       JOIN private_event e ON e.room_id=p.room_id AND e.revision=p.revision
         AND e.event->>'kind'='act' AND e.event->>'gameId'=x.round::text AND e.event->>'game'=x.game
     )
     SELECT (SELECT count(*)::int FROM account) AS accounts,
            (SELECT count(*)::int FROM account observer WHERE observer.discord_id=ANY($3::text[])
               AND NOT EXISTS (SELECT 1 FROM private_seat s WHERE s.account_id=observer.id)) AS spectators,
            (SELECT count(*)::int FROM private_seat) AS seats,
            (SELECT count(*)::int FROM private_room) AS rooms,
            (SELECT count(*)::int FROM private_event WHERE event->>'kind'='act') AS actions,
            (SELECT count(DISTINCT (room_id, revision))::int FROM confirmed) AS receipts,
            count(*)::int AS matched, count(DISTINCT x.room)::int AS tables
     FROM expected x JOIN account a ON a.discord_id=x.actor
       JOIN private_seat s ON s.account_id=a.id AND s.seat=x.seat AND s.room_id=x.room
       JOIN private_room r ON r.id=x.room AND r.snapshot->>'gameId'=x.round::text
        AND r.snapshot->>'format'='free-v2/'||x.game AND r.snapshot->>'epoch'=x.epoch::text
        AND r.snapshot->'members' @> jsonb_build_array(jsonb_build_object('id',a.id,'seat',s.seat))`,
    [JSON.stringify(expected), JSON.stringify(actions), viewers.map((u) => u.id)],
  );
  const consistent =
    row.accounts === expected.length + viewers.length &&
    row.spectators === viewers.length &&
    row.seats === expected.length &&
    row.matched === expected.length &&
    row.rooms === tables.length &&
    row.tables === tables.length &&
    actions.length >= tables.length &&
    row.actions === actions.length &&
    row.receipts === actions.length;
  return { ...row, consistent };
}

// 仅 --recycle。在所有末席都离开且尚未补位时核准原房最新事件与本席离桌回执。
export async function vacancies(db, { tables, identities }) {
  const expected = tables.map((t) => ({
    actor: t.identities.at(-1).id,
    action: t.leaveId,
    room: t.id,
    game: t.game,
    seat: t.count - 1,
  }));
  const {
    rows: [row],
  } = await db.query(
    `WITH expected AS (
       SELECT * FROM jsonb_to_recordset($1::jsonb)
         AS v(actor text,action uuid,room uuid,game text,seat smallint)
     )
     SELECT (SELECT count(*)::int FROM private_room) AS rooms,
            (SELECT count(*)::int FROM private_seat) AS seats,
            count(DISTINCT x.room)::int AS vacated
       FROM expected x JOIN account a ON a.discord_id=x.actor
       JOIN private_room r ON r.id=x.room
       JOIN private_receipt p ON p.account_id=a.id AND p.action_id=x.action
         AND p.room_id=x.room AND p.revision=r.revision
       JOIN private_event e ON e.room_id=p.room_id AND e.revision=p.revision
         AND e.event->>'kind'='leave' AND e.event->>'game'=x.game AND e.event->>'gameId' IS NULL
       WHERE NOT EXISTS (SELECT FROM private_seat s
         WHERE s.account_id=a.id OR (s.room_id=x.room AND s.seat=x.seat))
         AND jsonb_array_length(r.snapshot->'members')=x.seat
         AND NOT (r.snapshot->'members' @> jsonb_build_array(jsonb_build_object('id',a.id)))`,
    [JSON.stringify(expected)],
  );
  requireTest(
    row.rooms === tables.length &&
      row.seats === identities.length - tables.length &&
      row.vacated === tables.length,
  );
  return row;
}

export async function checkpoint(db, count, resumed) {
  const {
    rows: [row],
  } = await db.query(
    `SELECT count(*)::int AS checked
       FROM private_room r
       JOIN private_event p ON p.room_id=r.id AND p.event->>'kind'='pause'
       JOIN private_event n ON n.room_id=r.id AND n.revision=p.revision+$1::int
      WHERE p.event->>'gameId'=r.snapshot->>'gameId'
        AND n.event->>'gameId'=p.event->>'gameId' AND p.event->>'seq'=n.event->>'seq'
        AND ($1=0 AND p.revision=r.revision AND p.event->>'at'=r.snapshot->>'pause'
              AND p.event->>'seq'=r.snapshot->'snapshot'->>'stateVersion'
          OR $1=1 AND n.event->>'kind'='resume' AND r.snapshot->>'pause' IS NULL)`,
    [Number(resumed)],
  );
  requireTest(row.checked === count);
  return row.checked;
}

async function main() {
  const result = { qa: "six-capacity", ok: false, stage: "input" };
  const start = performance.now();
  result.stageMs = {};
  let since = start;
  function enter(next) {
    const at = performance.now();
    result.stageMs[result.stage] = Math.ceil((result.stageMs[result.stage] ?? 0) + at - since);
    result.stage = next;
    since = at;
  }
  let db, app, load, issuer, watcher, http, fixture;
  async function close() {
    if (!app) return;
    const current = app;
    app = undefined;
    await current.close();
    fixture?.watch.closed();
    requireTest(!current.server.listening);
  }
  try {
    const args = process.argv.slice(2);
    const stdin = fstatSync(0);
    isolation({
      platform: process.platform,
      env: process.env,
      devices: readdirSync("/sys/class/net"),
      interfaces: networkInterfaces(),
      pipe: stdin.isFIFO() || stdin.isSocket(),
    });
    const env = inputs(args, process.env, false, credentials);
    enter("assembly");
    const plan = planSix(Number(args[0]));
    const { recycle, watching, soak, lobby, talk, isolated } = capacityArgs(args);
    const accounts = watching ? addSpectators(plan) : plan.identities;
    load = workload(plan, { soak, recycle, lobby, talk });
    // 模块首次加载期间也不允许任何外呼，后续只安装进程内合成应答。
    globalThis.fetch = async () => {
      throw Error("未装配合成上游");
    };
    const { localSixConfig, prepareLocalSix } = await import("@odysseia/server/six");
    const { openPool, migrate } = await import("@odysseia/database");
    const { checkFixturePartySchema, migrateFixtureParty } = await import(
      "@odysseia/database/party"
    );
    const { syntheticIssuer } = await import("../free-v2-01/fixture-four.mjs");
    const { opening, peer } = await import("../free-v2-01/play-four.mjs");
    const { webPaths: paths } = await import("@odysseia/core");
    const { io } = await import("socket.io-client");
    http = transport({ paths, peer, io });
    const mahjong = await import("@odysseia/mahjong");
    if (isolated) fixture = await (await import("./watch-fixture.mjs")).setupWatch(env, plan);
    const config = isolated ? fixture.config : localSixConfig(env);
    requireTest(
      config.host === "127.0.0.1" &&
        config.mode === (isolated ? "test" : "development") &&
        config.oauth.mode === (isolated ? "isolated" : "discord-test") &&
        config.origin === "http://127.0.0.1:5173" &&
        config.database.user === "odysseia" &&
        config.database.host === config.host &&
        config.redis.host === config.host &&
        config.database.database === "odysseia_party_test" &&
        config.database.port === 55561 &&
        config.redis.port === 56561,
    );
    issuer = syntheticIssuer(config, accounts);
    globalThis.fetch = issuer.transport;
    enter("empty");
    await emptyCache(config.redis);
    db = openPool(config.database);
    const {
      rows: [{ empty }],
    } = await db.query(
      "SELECT current_database()='odysseia_party_test' AND current_user='odysseia' AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_class WHERE relnamespace='public'::regnamespace) AS empty",
    );
    requireTest(empty);
    enter("migration");
    requireTest((await migrate(db)).length === 5 && (await migrateFixtureParty(db)).length === 1);
    await checkFixturePartySchema(db);
    watcher = monitor(load);
    async function serve() {
      watcher.check();
      const built = isolated ? await fixture.prepare(issuer) : await prepareLocalSix(env);
      app = built.app;
      requireTest(built.host === config.host && !app.server.listening);
      app.log.level = "silent";
      await app.ready();
      const target = await app.listen({ host: built.host, port: 0 });
      localTarget(target);
      await http.ready(target);
      return target;
    }
    enter("server");
    const target = await serve();
    enter("play");
    await load.run({
      origin: config.origin,
      front: { target },
      issue: issuer.issue,
      watch: watching ? fixture.watch : undefined,
      peer: http.peer,
      protect: watcher.check,
      async vacant() {
        enter("vacancy");
        result.vacancy = await vacancies(db, plan);
        enter("play");
      },
      async restart() {
        enter("pause");
        await close();
        result.paused = await checkpoint(db, plan.tables.length, false);
        result.beforeRestart = await audit(db, plan);
        requireTest(result.beforeRestart.consistent);
        enter("reopen");
        const next = await serve();
        result.resumed = await checkpoint(db, plan.tables.length, true);
        enter("restore");
        return next;
      },
      opening,
      mahjong,
    });
    enter("storage");
    result.storage = await audit(db, plan);
    const requests = http.report();
    // 每人 5 次开局 HTTP 和 2 次恢复 HTTP。大厅直接入座，不经过定位或兑换。
    const count = accounts.length,
      guests = lobby
        ? 0
        : watching
          ? count
          : count - plan.tables.length + (recycle ? plan.tables.length : 0);
    requireTest(
      result.storage.consistent &&
        requests.errors === 0 &&
        requests.requests === 7 * count + 6 * guests + 2 &&
        requests.responses === requests.requests &&
        requests.status[303] === count &&
        (requests.status[403] ?? 0) === guests,
    );
    watcher.check();
    enter("close");
  } catch {
    result.failedAt = result.stage;
  } finally {
    if (result.stage !== "close") enter("cleanup");
    load?.beginClose();
    if (issuer) result.syntheticRequests = issuer.requests();
    try {
      await close();
      if (!result.failedAt) {
        result.lastPause = await checkpoint(db, result.storage.rooms, false);
      }
    } catch {
      result.closeFailed = true;
    } finally {
      try {
        load?.disconnect();
      } catch {
        result.closeFailed = true;
      }
      try {
        await db?.end();
      } catch {
        result.closeFailed = true;
      }
    }
    if (load) result.metrics = load.finish();
    if (http) result.http = http.report();
    if (watcher) result.resources = watcher.finish();
  }
  enter(result.failedAt ?? result.stage);
  result.totalMs = Math.ceil(performance.now() - start);
  result.ok =
    !result.failedAt &&
    !result.closeFailed &&
    !result.resources?.stopped &&
    !result.metrics.watch?.invalid &&
    !result.metrics.watch?.unexpectedDisconnects &&
    !result.metrics.social?.invalid &&
    result.metrics.unexpectedDisconnects === 0 &&
    result.metrics.failures === 0;
  if (result.ok) result.stage = "done";
  return result;
}

if (import.meta.main) {
  const result = await main().catch(() => ({ qa: "six-capacity", ok: false, stage: "abort" }));
  console.log(JSON.stringify(result));
  if (!result.ok) process.exitCode = 1;
}

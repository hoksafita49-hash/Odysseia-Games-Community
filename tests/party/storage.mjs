// 仅供本机临时库控制器调用。两项随机口令经无回显管道交付；登录换码仅在进程内应答。
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { migrate, openPool } from "@odysseia/database";
import { checkFixturePartySchema, migrateFixtureParty } from "@odysseia/database/party";
import { localSixConfig, prepareLocalSix } from "@odysseia/server/six";
import { need, seatsFour, syntheticIssuer } from "../free-v2-01/fixture-four.mjs";
import { round } from "./round.mjs";
import { checkSeatMove } from "./storage-seat.mjs";

let stage = "读取联调参数";
const random = () => randomBytes(32).toString("hex");
const { plans, identities } = seatsFour(true);
const offers = ["d1", "x1", "m1", "m2", "fuse", "fog"].map((game) => ({
  game,
  mode: "free",
  preset: "standard",
  label: "标准",
}));

const selected = process.argv.slice(2);
const games = selected.length ? selected : offers.map((o) => o.game);
const invited = process.env.ODYSSEIA_PARTY_INVITE === "1";
const results = [];
async function run() {
  need(
    new Set(games).size === games.length &&
      games.every((game) => offers.some((o) => o.game === game)) &&
      [undefined, "0", "1"].includes(process.env.ODYSSEIA_PARTY_INVITE) &&
      (!invited || games.some((g) => g === "fuse" || g === "fog")) &&
      process.env.NODE_ENV === "development" &&
      process.env.ODYSSEIA_PARTY_QA === "temporary" &&
      !process.stdin.isTTY,
    "仅允许临时库",
  );
  const pair = readFileSync(0, "ascii");
  need(/^(?:[0-9a-f]{48}\n){2}$/.test(pair), "未收到临时参数");
  const [pg, cache] = pair.split("\n");
  need(pg !== cache, "联调参数重复");
  const env = {
    NODE_ENV: "development",
    AUTH_MODE: "discord-test",
    LOCAL_PG_PASSWORD: pg,
    LOCAL_REDIS_PASSWORD: cache,
    DISCORD_CLIENT_ID: "100000000000000001",
    DISCORD_CLIENT_SECRET: random(),
    DISCORD_REDIRECT_URI: "http://127.0.0.1:3000/api/v1/auth/discord/callback",
    AUTH_POLICY_VERSION: "1",
    SESSION_SECRET: random(),
    DISCORD_GUILD_RULES: JSON.stringify([{ guildId: "102", roleIds: ["202"] }]),
  };
  const config = localSixConfig(env);
  need(
    config.database.host === "127.0.0.1" &&
      config.redis.host === "127.0.0.1" &&
      config.database.database === "odysseia_party_test" &&
      config.database.port === 55561 &&
      config.redis.port === 56561,
    "专库目标不符",
  );
  const issuer = syntheticIssuer(config, identities);
  // 和 phase1/provider 一致，正式适配器捕获的是本脚本的合成响应，未知路径直接拒绝。
  globalThis.fetch = issuer.transport;
  const friends = invited ? await import("./storage-invite.mjs") : null;
  const db = openPool(config.database);
  let app, stop;
  // 首发整局用例仅在终局和再开检查点调用。只读取事件及对应最新版本的一份快照。
  const logs = {
    async get(id) {
      const { rows } = await db.query(
        `SELECT e.event, CASE WHEN r.revision=e.revision THEN jsonb_build_object('snapshot', r.snapshot) END AS record
         FROM private_event e LEFT JOIN private_room r ON r.id=e.room_id
         WHERE e.room_id=$1 ORDER BY e.revision`,
        [id],
      );
      return rows;
    },
  };
  async function history(id) {
    const {
      rows: [row],
    } = await db.query(
      `SELECT (SELECT count(*)::int FROM private_event WHERE room_id=$1) AS events,
              (SELECT count(*)::int FROM private_seat WHERE room_id=$1) AS seats`,
      [id],
    );
    return row;
  }
  async function open(game) {
    const built =
      game && friends
        ? await friends.openInvited(
            env,
            identities,
            plans.find((p) => p.game === game),
            db,
          )
        : await prepareLocalSix(env);
    app = built.app;
    stop = built.stop;
    const upstream = built.issuer ?? issuer;
    let target = built.target;
    if (!built.friend) {
      need(built.host === "127.0.0.1" && !app.server.listening, "开服前异常");
      await app.ready();
      target = await app.listen({ host: built.host, port: 0 });
    }
    need((await app.inject({ url: "/ready" })).statusCode === 200, "服务未就绪");
    function issue(game, i, url) {
      const p = plans.find((row) => row.game === game);
      need(p && Number.isInteger(i) && i >= 0 && i < p.count, "授权座位");
      return upstream.issue(p.offset + i, url);
    }
    return {
      app,
      origin: built.origin ?? config.origin,
      ...(built.friend ? { viaDiscord: true, roomSocial: true, friend: built.friend } : {}),
      front: { target },
      plans,
      offers,
      issue,
      history,
      requests: upstream.requests,
    };
  }
  async function close() {
    if (!app) return;
    const current = app;
    const shutdown = stop;
    app = undefined;
    stop = undefined;
    if (shutdown) await shutdown();
    else await current.close();
    need(!current.server.listening, "旧监听没有退出");
  }
  try {
    stage = "临时空库建表";
    const {
      rows: [{ empty }],
    } = await db.query(
      "SELECT current_database()='odysseia_party_test' AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_tables WHERE schemaname='public') AS empty",
    );
    need(empty && (await migrate(db)).length === 5, "需要全新测试库");
    stage = "四席库拒绝";
    let incompatible = false;
    try {
      const built = await prepareLocalSix(env);
      app = built.app;
    } catch (err) {
      incompatible = err.message === "尚未应用六款席位迁移";
    }
    need(incompatible, "错误的存储版本被接入");
    stage = "六款库扩席";
    need((await migrateFixtureParty(db)).length === 1, "未迁移");
    await checkFixturePartySchema(db);
    stage = "同席免更新、并发抢位与换桌回滚";
    await checkSeatMove(db);
    for (const [game, count] of [
      ["fuse", 5],
      ["fog", 4],
    ]) {
      if (!games.includes(game)) continue;
      stage = `${game} 就绪`;
      const lab = await open(game);
      let roomId;
      lab.restart = async () => {
        stage = `${game} 停机`;
        await close();
        const { rows } = await db.query(
          `SELECT r.id, count(*)::int AS active FROM private_room r JOIN private_seat s ON r.id=s.room_id
           JOIN private_event e ON r.id=e.room_id AND e.revision=r.revision
           WHERE e.event->>'game'=$1 AND e.event->>'kind'='pause'
             AND (e.event->>'at')=(r.snapshot->>'pause') GROUP BY r.id`,
          [game],
        );
        need(!roomId && rows.length === 1 && rows[0].active === count, "缺少停点或原席");
        roomId = rows[0].id;
        await lab.friend?.audit(roomId);
        stage = `${game} 恢复`;
        const next = await open(game);
        stage = `${game} 续局与再开`;
        return next;
      };
      stage = `${game} 开局`;
      const result = await round(lab, game, count);
      need(!invited || result.viaDiscord === true, "未经过好友入口");
      await close();
      const {
        rows: [row],
      } = await db.query(
        `SELECT (SELECT count(*)::int FROM private_room) AS rooms,
                (SELECT count(*)::int FROM private_seat) AS seats,
                count(DISTINCT e.revision)::int AS actions,
                count(DISTINCT a.revision)::int AS confirmed,
                count(a.action_id)::int AS receipts
           FROM private_event e LEFT JOIN private_receipt a USING(room_id,revision)
          WHERE e.room_id=$1 AND e.event->>'game'=$2 AND e.event->>'kind'='act'`,
        [roomId, game],
      );
      need(roomId && !row.rooms && !row.seats, "已结清房间回收失败");
      // 本场景每次出牌独占一笔修订，首步同号重读也只能留下一个回执。
      need(
        row.actions === result.steps &&
          row.confirmed === result.steps &&
          row.receipts === result.steps,
        "本房动作与回执未逐笔对应",
      );
      results.push({ ...result, confirmed: row.confirmed });
    }
    const first = games.filter((g) => g !== "fog" && g !== "fuse");
    if (first.length) {
      stage = "首发四款就绪";
      const mj = await import("@odysseia/mahjong");
      const installed = { x1: await import("@odysseia/xiangqi"), m1: mj, m2: mj };
      const suites = { x1: "08", d1: "07", m1: "09a", m2: "09b" };
      for (const game of first) {
        const lab = await open();
        // 启动和服务端的登录适配器已经装配完成。测试客户端仅操作本次合成桌。
        process.env.NODE_ENV = "test";
        stage = `${game} 首发整局`;
        const { socketFinish } = await import(`../free-v2-${suites[game]}/socket-finish.mjs`);
        const prior = issuer.requests();
        const count = plans.find((p) => p.game === game).count;
        const stats = await socketFinish({ ...lab, logs, installed, heartbeat: game === "x1" });
        const extra = issuer.requests() - prior - count * 3;
        need(extra === 0, "登录后出现重复身份查询");
        stage = `${game} 首发落库与停机`;
        await close();
        process.env.NODE_ENV = "development";
        // 逐桌查停点，避免较早结束的桌在后续长局中已过保座期。
        const {
          rows: [row],
        } = await db.query(
          `SELECT count(*)::int AS rooms,
           count(*) FILTER (WHERE e.event->>'kind'='pause' AND e.event->>'at'=r.snapshot->>'pause')::int AS stopped,
           count(*) FILTER (WHERE e.event->>'game'=$1)::int AS current_rooms,
           (SELECT count(DISTINCT room_id)::int FROM private_event WHERE event->>'game'=$1 AND event->>'kind'='again' AND event->>'seq'='1') AS rematches
           FROM private_room r LEFT JOIN private_event e ON r.id=e.room_id AND e.revision=r.revision`,
          [game],
        );
        need(
          row.current_rooms === 1 && row.stopped === row.rooms && row.rematches === 1,
          "原房再开或停点不全",
        );
        results.push({
          game,
          count,
          rematch: true,
          extraIdentityRequests: extra,
          ...(game === "x1" ? { heartbeat: true, plies: 46 } : {}),
          ...(stats ? { stats } : {}),
        });
      }
    }
    return results;
  } finally {
    try {
      await close();
    } finally {
      await db.end();
    }
  }
}

try {
  const results = await run();
  console.log(JSON.stringify({ qa: "party-storage", ok: true, seatMove: true, results }));
} catch (error) {
  const at = String(error?.cause?.stack ?? error?.stack).match(
    /(?:storage-invite|storage|community|friend-entry|play-four|round|fixture-four|launch-rooms|services|party|socket-finish)\.m?js:\d+:\d+/g,
  );
  const limited = (error?.cause ?? error)?.message === "联调命令超出限额";
  console.log(JSON.stringify({ qa: "party-storage", ok: false, stage, at, limited, results }));
  process.exitCode = 1;
}

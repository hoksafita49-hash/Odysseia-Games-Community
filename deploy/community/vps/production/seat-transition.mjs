// 仅供受控发布端显式调用。在经审核的七款目录加载，普通服务及 CI 不执行本文件。
// 宿主在进程外持有唯一发布锁，停止写入并完成备份试还原。事务回执不明必须停止自动切换。
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const db = createRequire(new URL("../../../../packages/database/package.json", import.meta.url));
const { checkPartySchema, checkProductionSevenSchema, checkFenghuoBase, checkFenghuoSchema } = db(
  "@odysseia/database/party",
);
const { roomJournal } = db("@odysseia/database/rooms");
const name = "008_private_seat.sql";
const sha = "cca9b2960de38421e77e5892c0ccb4308667753f8a5399ab6b69d82bdc6a3d63";
const six = ["x1", "d1", "m1", "m2", "fuse", "fog"];

function need(valid, reason) {
  if (!valid) throw Error(reason);
}

// 状态来自持锁的发布进程。核对同一次冻结、同份可用备份，恢复过入口后不可按本次降级。
async function checkpoint(barrier) {
  const s = await barrier();
  need(
    s?.frozen === true &&
      s.activeGames === 0 &&
      s.reopened === false &&
      s.businessWrites === 0 &&
      s.restoreVerified === true &&
      typeof s.release === "string" &&
      /^[a-f0-9]{40}$/.test(s.release) &&
      typeof s.backup === "string" &&
      /^[a-f0-9]{32}$/.test(s.backup),
    "停写、在局或备份状态不允许切换",
  );
  return { release: s.release, backup: s.backup };
}

// 两套已审核的装配仅在内存中恢复。不得把恢复生成的修订持久化或用客户端自报状态代替。
async function recover(factory, rooms, games) {
  let count = 0;
  const host = factory(
    {
      load: async () => structuredClone(rooms),
      async save({ event }) {
        need(event.kind === "resume", "恢复产生意外操作");
        count++;
      },
    },
    Date.now,
    () => true,
    true,
  );
  await host.start();
  need(host.assertRestored() === 0 && count === rooms.length, "房间停点不可恢复");
  const directory = host.directory(() => 0, true);
  need(
    directory.games.length === games.length && games.every((g) => directory.games.includes(g)),
    "恢复目录错误",
  );
  need(directory.summary().playing === 0, "仍有进行中的对局");
}

async function verifyRooms(client, factories) {
  need(
    !(await client.query("SELECT 1 FROM public.private_seat WHERE seat>4 LIMIT 1")).rowCount,
    "存在高席",
  );
  const rooms = await roomJournal(client, "seven").load();
  for (const { snapshot: r } of rooms) {
    need(
      six.some((g) => r.format === `free-v2/${g}`) && !Object.hasOwn(r, "fenghuoLineup"),
      "房间含不兼容的玩法",
    );
    need(!Object.hasOwn(r, "change") || six.includes(r.change?.game), "换桌目标不兼容");
    need(Number.isSafeInteger(r.pause) && r.pause === r.at && r.members.length > 0, "缺少有效停点");
  }
  const events = await client.query(
    `SELECT count(*) AS total, count(*) FILTER (WHERE event ? 'fenghuo'
      OR NOT (coalesce(event->>'game','') = ANY($1::text[]))) AS incompatible
      FROM public.private_event`,
    [six],
  );
  need(events.rows[0]?.incompatible === "0", "已有新玩法或未知事件");
  await recover(factories.six, rooms, six);
  await recover(factories.seven, rooms, [...six, "fh5", "fh8"]);
  // 房间及修订来自锁内读取，事件追加数覆盖开桌又解散的情形。封印只在受控端保存。
  const mark = createHash("sha256").update(events.rows[0].total);
  for (const row of rooms.sort((a, b) => a.id.localeCompare(b.id)))
    mark.update(JSON.stringify(row));
  return { rooms: rooms.length, checkpoint: mark.digest("hex") };
}

async function exclusive(client) {
  const { rows } = await client.query(`SELECT
    NOT EXISTS (SELECT FROM pg_catalog.pg_stat_activity WHERE datname=current_database()
        AND pid<>pg_backend_pid() AND backend_type='client backend')
    AND NOT EXISTS (SELECT FROM pg_catalog.pg_prepared_xacts WHERE database=current_database())
    AND NOT pg_is_in_recovery() AS idle`);
  need(rows[0]?.idle === true, "仍有其他数据库连接或未决事务");
}

async function transition({ pool, direction, barrier, factories, receipt }, [check7, check8]) {
  need(direction === "up" || direction === "down", "过渡方向无效");
  const up = direction === "up";
  const proof = await checkpoint(barrier);
  if (!up)
    need(
      receipt?.from === "007" &&
        receipt.to === "008" &&
        receipt.release === proof.release &&
        receipt.backup === proof.backup,
      "回退必须对应同一冻结期的升级回执",
    );
  const sql = readFileSync(
    new URL(`../../../../packages/database/fenghuo/${name}`, import.meta.url),
    "utf8",
  ).replaceAll("\r\n", "\n");
  need(createHash("sha256").update(sql).digest("hex") === sha, "升级 SQL 未核准");
  const client = await pool.connect();
  let committing = false;
  let broken = false;
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout='2s'");
    await client.query("SET LOCAL idle_in_transaction_session_timeout='15s'");
    await client.query("SET LOCAL transaction_timeout='45s'");
    const before = up ? check7 : check8;
    await before(client);
    const lock = await client.query("SELECT pg_try_advisory_xact_lock(73101,1) AS locked");
    need(lock.rows[0]?.locked === true, "迁移任务冲突");
    await exclusive(client);
    await client.query(`LOCK TABLE public.schema_migration,public.account,public.oauth_transaction,
      public.web_session,public.web_session_key,public.private_room,public.private_seat,
      public.private_event,public.private_receipt IN ACCESS EXCLUSIVE MODE NOWAIT`);
    await before(client);
    const saved = await verifyRooms(client, factories);
    if (!up) need(receipt.checkpoint === saved.checkpoint, "升级后房间记录已变化");
    if (up) {
      await client.query(sql);
      const added = await client.query(
        "INSERT INTO public.schema_migration(name,digest) VALUES ($1,$2)",
        [name, sha],
      );
      need(added.rowCount === 1, "登记 008 失败");
    } else {
      await client.query(`ALTER TABLE public.private_seat DROP CONSTRAINT private_seat_fenghuo_check,
        ADD CONSTRAINT private_seat_party_check CHECK (seat BETWEEN 0 AND 4)`);
      const removed = await client.query(
        "DELETE FROM public.schema_migration WHERE name=$1 AND digest=$2",
        [name, sha],
      );
      need(removed.rowCount === 1, "撤销 008 登记失败");
    }
    await (up ? check8 : check7)(client);
    const again = await checkpoint(barrier);
    need(again.release === proof.release && again.backup === proof.backup, "冻结或备份依据已变");
    await client.query("SELECT pg_stat_clear_snapshot()");
    await exclusive(client);
    committing = true;
    const done = await client.query("COMMIT");
    need(done.command === "COMMIT", "未确认提交");
    return { ...proof, from: up ? "007" : "008", to: up ? "008" : "007", ...saved };
  } catch (error) {
    if (!committing) {
      try {
        await client.query("ROLLBACK");
      } catch {
        broken = true;
      }
    }
    if (committing || broken) {
      broken = true;
      throw Error("过渡结果未确认，保持停写并人工核对");
    }
    throw error;
  } finally {
    client.release(broken);
  }
}

// 无连接串、口令或命令行入口。必须使用独占的受控连接池，和业务服务分开。
export function transitionProductionSeats(options) {
  const c = options.pool?.options;
  need(
    process.env.NODE_ENV === "production" &&
      c?.host === "127.0.0.1" &&
      c.port === 55581 &&
      c.database === "odysseia_production" &&
      c.user === "odysseia",
    "只接受正式库停写连接",
  );
  return transition(options, [checkPartySchema, checkProductionSevenSchema]);
}

export function rehearseSeatTransition(options) {
  const c = options.pool?.options;
  need(
    process.env.NODE_ENV === "test" &&
      process.env.ODYSSEIA_FENGHUO_QA === "temporary" &&
      c?.host === "127.0.0.1" &&
      c.port === 55571 &&
      c.database === "odysseia_fenghuo_test" &&
      c.user === "odysseia",
    "只接受临时专库连接",
  );
  return transition(options, [checkFenghuoBase, checkFenghuoSchema]);
}

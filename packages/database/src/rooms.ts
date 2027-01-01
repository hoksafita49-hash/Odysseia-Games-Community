import type { Pool, PoolClient } from "pg";

export interface RoomRecord {
  id: string;
  revision: number;
  snapshot: unknown;
}
export interface RoomChange {
  record: RoomRecord;
  members: { id: string; seat: number }[];
  event: unknown;
  receipts: { owner: string; actionId: string; digest: string }[];
}
export interface RoomJournal {
  load(): Promise<RoomRecord[]>;
  receipt(owner: string, id: string, creation?: RoomRecord): Promise<string | null>;
  save(change: RoomChange): Promise<void>;
  move?(from: RoomChange, to: RoomChange): Promise<boolean>;
}

// 008 仅扩大物理上限。房型来自服务端快照，不能用当前人数推断五人或八人桌。
const limits = new Map([
  ["free-v2/x1", 2],
  ["free-v2/d1", 3],
  ["free-v2/m1", 4],
  ["free-v2/m2", 4],
  ["free-v2/fog", 4],
  ["free-v2/fuse", 5],
  ["free-v2/fh5", 5],
  ["free-v2/fh8", 8],
]);

function verifySeats(record: RoomRecord, bindings: RoomChange["members"]) {
  const room = record.snapshot as Record<string, unknown> | null;
  const limit = typeof room?.format === "string" && limits.get(room.format);
  if (
    !limit ||
    room?.id !== record.id ||
    room.revision !== record.revision ||
    !Array.isArray(room.members) ||
    !Array.isArray(room.held) ||
    room.members.length + room.held.length !== bindings.length ||
    bindings.length > limit
  )
    throw Error("房型或快照与席位记录不符");
  const bySeat = new Map<number, string>();
  const accounts = new Set<string>();
  for (const p of bindings) {
    if (
      !Number.isInteger(p.seat) ||
      p.seat < 0 ||
      p.seat >= limit ||
      bySeat.has(p.seat) ||
      typeof p.id !== "string" ||
      accounts.has(p.id)
    )
      throw Error("房间席位越界或重复");
    bySeat.set(p.seat, p.id);
    accounts.add(p.id);
  }
  for (const p of [...room.members, ...room.held]) {
    if (!p || typeof p.id !== "string" || bySeat.get(p.seat) !== p.id)
      throw Error("快照与实际占席不符");
    bySeat.delete(p.seat);
  }
}

async function loadSeven(db: Pool): Promise<RoomRecord[]> {
  // 一个语句取得同一时点的快照和活跃占席。历史参局记录不再占席。
  const { rows } = await db.query<RoomRecord & { bindings: RoomChange["members"] }>(
    `SELECT r.id, r.revision::float8 AS revision, r.snapshot,
        (SELECT coalesce(jsonb_agg(jsonb_build_object('id', account_id, 'seat', seat)), '[]'::jsonb)
         FROM private_seat WHERE room_id=r.id) AS bindings
       FROM private_room r`,
  );
  return rows.map(({ bindings, ...record }) => {
    if (!bindings.length) throw Error("房间缺少占席记录");
    verifySeats(record, bindings);
    return record;
  });
}

async function saveRoom(c: PoolClient, { record, members, event, receipts }: RoomChange) {
  const { id, revision, snapshot } = record;
  if (revision === 1) await c.query("SELECT pg_advisory_xact_lock(73105,hashtext($1))", [id]);
  const seats = Object.fromEntries(members.map((m) => [m.id, m.seat]));
  if (Object.keys(seats).length !== members.length) throw Error("重复席位");
  const write =
    revision === 1
      ? await c.query("INSERT INTO private_room(id,revision,snapshot) VALUES($1,$2,$3)", [
          id,
          revision,
          snapshot,
        ])
      : await c.query(
          `UPDATE private_room SET revision=$2,snapshot=$3
           WHERE id=$1 AND revision=$2::bigint-1
           RETURNING (SELECT jsonb_object_agg(account_id,seat) FROM private_seat
                      WHERE room_id=$1) = $4::jsonb AS same`,
          [id, revision, snapshot, JSON.stringify(seats)],
        );
  if (write.rowCount !== 1) throw Error("房间版本冲突");
  // 同一事务由房间版本串行化。仅当持久化的整桌账户及座次均相同才跳过改席。
  if (revision === 1 || write.rows?.[0]?.same !== true) {
    await c.query("DELETE FROM private_seat WHERE room_id=$1 AND NOT(account_id=ANY($2::uuid[]))", [
      id,
      members.map((m) => m.id),
    ]);
    for (const m of members) {
      const joined = await c.query(
        `INSERT INTO private_seat(room_id,account_id,seat) VALUES ($1,$2,$3)
     ON CONFLICT (account_id) DO UPDATE SET seat=excluded.seat WHERE private_seat.room_id=excluded.room_id`,
        [id, m.id, m.seat],
      );
      if (!joined.rowCount) throw Error("席位被占用");
    }
  }
  for (const receipt of receipts)
    await c.query("INSERT INTO private_receipt VALUES($1,$2,$3,$4,$5)", [
      receipt.owner,
      receipt.actionId,
      receipt.digest,
      id,
      revision,
    ]);
  await c.query("INSERT INTO private_event VALUES($1,$2,$3)", [id, revision, event]);
  if (!members.length) await c.query("DELETE FROM private_room WHERE id=$1", [id]);
}
export function roomJournal(db: Pool, catalog?: "seven"): RoomJournal {
  async function commit(first: RoomChange, second?: RoomChange) {
    const c = await db.connect();
    let sent = false;
    try {
      await c.query("BEGIN");
      if (catalog === "seven") {
        verifySeats(first.record, first.members);
        if (second) verifySeats(second.record, second.members);
      }
      await saveRoom(c, first);
      if (second) await saveRoom(c, second);
      sent = true;
      await c.query("COMMIT");
      return true;
    } catch (error) {
      await c.query("ROLLBACK");
      // 目标未抢到时，原先的离席、转让和事件全部回滚。提交回执不明交由原隔离流程处理。
      if (second && !sent) return false;
      throw error;
    } finally {
      c.release();
    }
  }
  return {
    async load() {
      if (catalog === "seven") return loadSeven(db);
      return (
        await db.query<RoomRecord>(
          "SELECT id,revision::float8 AS revision,snapshot FROM private_room",
        )
      ).rows;
    },
    async receipt(owner, id, creation) {
      if (creation) {
        // 仅建房保存异常时查证。等原事务落定，再用新语句核实回执、原快照与占席。
        const c = await db.connect();
        try {
          await c.query("BEGIN ISOLATION LEVEL READ COMMITTED");
          await c.query("SELECT pg_advisory_xact_lock(73105,hashtext($1))", [creation.id]);
          const { rows } = await c.query<{
            digest: string | null;
            intact: boolean;
            empty: boolean;
          }>(
            `SELECT a.digest,
               (a.room_id=$3 AND a.revision=1 AND r.revision=1 AND r.snapshot=$4::jsonb
                AND s.room_id=$3 AND s.seat=0) AS intact,
               (a.room_id IS NULL AND r.id IS NULL AND s.room_id IS NULL) AS empty
             FROM (SELECT 1) probe
             LEFT JOIN private_receipt a ON a.account_id=$1 AND a.action_id=$2
             LEFT JOIN private_room r ON r.id=$3
             LEFT JOIN private_seat s ON s.account_id=$1`,
            [owner, id, creation.id, creation.snapshot],
          );
          const row = rows[0];
          if (!row || !(row.intact || row.empty)) throw Error("建房记录待核对");
          await c.query("COMMIT");
          return row.digest;
        } catch (error) {
          await c.query("ROLLBACK");
          throw error;
        } finally {
          c.release();
        }
      }
      return (
        (
          await db.query<{ digest: string }>(
            "SELECT digest FROM private_receipt WHERE account_id=$1 AND action_id=$2",
            [owner, id],
          )
        ).rows[0]?.digest ?? null
      );
    },
    async save(change) {
      await commit(change);
    },
    move: commit,
  };
}

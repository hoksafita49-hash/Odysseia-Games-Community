import type {
  AccountSnapshot,
  AuthStore,
  OAuthTransaction,
  SessionContext,
  SessionWrite,
  StoredSession,
} from "@odysseia/core/server";
import type { Pool, PoolClient } from "pg";

async function atomic<T>(pool: Pool, work: (client: PoolClient) => Promise<T>) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
const accountSql = `SELECT id AS "accountId", auth_ver::float8 AS "authVersion",
 COALESCE(banned_until>clock_timestamp(),false) AS banned FROM account WHERE discord_id=$1`;
async function account(db: Pool | PoolClient, id: string, lock = false) {
  const row = (await db.query<AccountSnapshot>(accountSql + (lock ? " FOR UPDATE" : ""), [id]))
    .rows[0];
  if (row && !Number.isSafeInteger(row.authVersion)) throw Error("账户版本越界");
  return row ?? null;
}
const currentChain = `a.id=s.account_id
 AND (a.banned_until IS NULL OR a.banned_until<=clock_timestamp())
 AND s.current_hash=$1 AND s.idle_until>clock_timestamp() AND s.expires_at>clock_timestamp()`;
const valid = `${currentChain} AND s.auth_ver=a.auth_ver AND s.upstream_revoked_order IS NULL`;
const invalidate = `DELETE FROM web_session WHERE id=(SELECT session_id FROM web_session_key WHERE digest=$1)`;
const addKey = "INSERT INTO web_session_key(digest,session_id) VALUES($1,$2)";
function deadlines(input: SessionWrite) {
  if (
    !Number.isSafeInteger(input.expiresAt) ||
    !Number.isSafeInteger(input.idleUntil) ||
    input.idleUntil > input.expiresAt
  )
    throw Error("会话时间无效");
  return [new Date(input.idleUntil), new Date(input.expiresAt)];
}
type TxRow = Omit<OAuthTransaction, "invitationRef" | "authorizationOrder"> & {
  invitationRef: string | null;
  authorizationOrder: string | null;
};

// 可选通知仅供同进程正在核验的读取使用。由调用方同步标记，不做 I/O。
export function createAuthStore(pool: Pool, invalidated?: (key: string) => void): AuthStore {
  return {
    async insertTransaction(tx) {
      const result = await pool.query(
        `INSERT INTO oauth_transaction(state_hash,pre_hash,verifier_box,binding,destination,invitation_ref,expires_at)
    SELECT $1,$2,$3,$4,$5,$6,$7::timestamptz WHERE $7::timestamptz>clock_timestamp() RETURNING state_hash`,
        [
          tx.stateHash,
          tx.preSessionHash,
          tx.verifierBox,
          tx.binding,
          tx.destination,
          tx.invitationRef ?? null,
          new Date(tx.expiresAt),
        ],
      );
      if (!result.rowCount) throw Error("授权事务过期");
    },
    async consumeTransaction(stateHash, preSessionHash) {
      const row = (
        await pool.query<TxRow>(
          `DELETE FROM oauth_transaction
    WHERE state_hash=$1 AND pre_hash=$2 AND expires_at>clock_timestamp()
    RETURNING authorization_order::text AS "authorizationOrder",state_hash AS "stateHash",pre_hash AS "preSessionHash",verifier_box AS "verifierBox",binding,destination,
    invitation_ref AS "invitationRef",(extract(epoch FROM expires_at)*1000)::float8 AS "expiresAt"`,
          [stateHash, preSessionHash],
        )
      ).rows[0];
      if (!row) return null;
      const { invitationRef, authorizationOrder, ...tx } = row;
      return {
        ...tx,
        ...(invitationRef ? { invitationRef } : {}),
        ...(authorizationOrder ? { authorizationOrder } : {}),
      };
    },
    account: (id) => account(pool, id),
    async issue({ discordId, expected, previousHash, session, authorizationOrder }) {
      type Issue = SessionContext | "BANNED" | "SESSION_EXPIRED";
      const issued = await atomic<Issue>(pool, async (client) => {
        // 保留旧链的注销索引；注销先获锁时，迟到的重新签发必须失败。
        // 只有全新 OAuth 授权可替换同户、版本已落后的当前链。旧值仅作并发条件。
        // 下方对目标账户加锁后再次核验快照，读取和续期始终要求版本相等。
        if (previousHash === session.sessionHash) return "SESSION_EXPIRED";
        // 没有数据库发起序号的旧事务不能替换撤权记录。签发和撤权竞争同一行锁。
        const order =
          authorizationOrder &&
          /^[1-9]\d{0,18}$/.test(authorizationOrder) &&
          BigInt(authorizationOrder) <= 9223372036854775807n
            ? authorizationOrder
            : null;
        const previous =
          previousHash === undefined
            ? undefined
            : (
                await client.query<{ id: string }>(
                  `SELECT s.id FROM web_session s, account a WHERE ${currentChain}
                   AND (
                     (s.upstream_revoked_order IS NULL AND
                       (s.auth_ver=a.auth_ver OR
                        (s.account_id=$2 AND s.auth_ver<a.auth_ver AND a.auth_ver=$3)))
                     OR (s.upstream_revoked_order < $4::bigint AND s.account_id=$2
                         AND s.auth_ver=a.auth_ver AND a.auth_ver=$3)
                   )
                   FOR UPDATE OF s`,
                  [previousHash, expected?.accountId ?? null, expected?.authVersion ?? null, order],
                )
              ).rows[0];
        if (previousHash !== undefined && !previous) return "SESSION_EXPIRED";
        if (!expected) {
          const inserted = await client.query(
            "INSERT INTO account(discord_id) VALUES ($1) ON CONFLICT DO NOTHING",
            [discordId],
          );
          if (!inserted.rowCount) return "SESSION_EXPIRED";
        }
        const row = await account(client, discordId, true);
        if (
          !row ||
          (expected &&
            (row.accountId !== expected.accountId || row.authVersion !== expected.authVersion))
        )
          return "SESSION_EXPIRED";
        if (row.banned || expected?.banned) return "BANNED";
        const values = [
          row.accountId,
          row.authVersion,
          session.sessionHash,
          session.payloadBox,
          ...deadlines(session),
        ];
        const result = previous
          ? await client.query<{ id: string }>(
              `UPDATE web_session SET upstream_revoked_order=NULL,account_id=$1,auth_ver=$2,current_hash=$3,payload_box=$4,idle_until=$5,expires_at=$6
           WHERE id=$7 AND idle_until>clock_timestamp() AND $5::timestamptz>clock_timestamp() RETURNING id`,
              [...values, previous.id],
            )
          : await client.query<{ id: string }>(
              `INSERT INTO web_session(account_id,auth_ver,current_hash,payload_box,idle_until,expires_at)
          SELECT $1,$2,$3,$4,$5::timestamptz,$6 WHERE $5::timestamptz>clock_timestamp() RETURNING id`,
              values,
            );
        const id = result.rows[0]?.id;
        if (!id) throw Error("会话已过期");
        await client.query(addKey, [session.sessionHash, id]);
        return {
          accountId: row.accountId,
          authVersion: row.authVersion,
          expiresAt: session.expiresAt,
        };
      });
      if (previousHash && typeof issued !== "string") invalidated?.(previousHash);
      return issued;
    },
    async read(hash) {
      const row = (
        await pool.query<StoredSession>(
          `SELECT s.id AS "sessionId",s.account_id AS "accountId",s.auth_ver::float8 AS "authVersion",a.discord_id AS "discordId",
   s.current_hash AS "sessionHash",s.payload_box AS "payloadBox",
   (extract(epoch FROM s.idle_until)*1000)::float8 AS "idleUntil",
   (extract(epoch FROM s.expires_at)*1000)::float8 AS "expiresAt"
   FROM web_session s, account a WHERE ${valid}`,
          [hash],
        )
      ).rows[0];
      return row && Number.isSafeInteger(row.authVersion) ? row : null;
    },
    async rotate(hash, next) {
      const rotated = await atomic(pool, async (client) => {
        if (hash === next.sessionHash) return false;
        // 固定按会话、账户顺序加锁，等待完成后用新语句复核版本与截止。
        const chain = await client.query<{ account_id: string }>(
          "SELECT account_id FROM web_session WHERE current_hash=$1 AND upstream_revoked_order IS NULL FOR UPDATE",
          [hash],
        );
        const owner = chain.rows[0]?.account_id;
        if (!owner) return false;
        await client.query("SELECT id FROM account WHERE id=$1 FOR SHARE", [owner]);
        const updated = await client.query<{ id: string }>(
          `UPDATE web_session s SET current_hash=$2,payload_box=$3,idle_until=$4,expires_at=$5
    FROM account a WHERE ${valid} AND $4::timestamptz>clock_timestamp() AND $5::timestamptz<=s.expires_at RETURNING s.id`,
          [hash, next.sessionHash, next.payloadBox, ...deadlines(next)],
        );
        const id = updated.rows[0]?.id;
        if (!id) return false;
        await client.query(addKey, [next.sessionHash, id]);
        return true;
      });
      if (rotated) invalidated?.(hash);
      return rotated;
    },
    async revokeUpstream(hash) {
      // 只失效当前摘要，绝不沿注销索引追撤轮换胜者。重放不移动撤权顺序或延长期限。
      const result = await pool.query(
        `UPDATE web_session SET payload_box=NULL, upstream_revoked_order=nextval('web_auth_order')
         WHERE current_hash=$1 AND upstream_revoked_order IS NULL
           AND idle_until>clock_timestamp() AND expires_at>clock_timestamp()`,
        [hash],
      );
      if (result.rowCount !== 1) return false;
      invalidated?.(hash);
      return true;
    },
    async revoke(hash) {
      // 用同一次删除的结果取消当前读取和仍连在旧凭据上的原席。
      const { rows } = await pool.query<Pick<StoredSession, "sessionId" | "sessionHash">>(
        `${invalidate} RETURNING id AS "sessionId",current_hash AS "sessionHash"`,
        [hash],
      );
      const removed = rows[0] ?? null;
      if (removed) invalidated?.(removed.sessionHash);
      return removed;
    },
  };
}

/** 每批有界清理；读取始终独立检查时限。 */
export async function purgeExpiredAuth(pool: Pool) {
  await pool.query(`DELETE FROM oauth_transaction WHERE state_hash IN
 (SELECT state_hash FROM oauth_transaction WHERE expires_at<=now() ORDER BY expires_at LIMIT 256 FOR UPDATE SKIP LOCKED)`);
  await pool.query(`DELETE FROM web_session WHERE id IN
 (SELECT id FROM web_session WHERE idle_until<=now() ORDER BY idle_until LIMIT 256 FOR UPDATE SKIP LOCKED)`);
}

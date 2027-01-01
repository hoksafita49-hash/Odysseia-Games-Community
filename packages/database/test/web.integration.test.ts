import { randomBytes } from "node:crypto";
import { expect, it, vi } from "vitest";
import { createAuthStore, dbConfig, migrate, openPool, purgeExpiredAuth } from "../src/index.js";

const hash = () => randomBytes(32).toString("hex");
const db = () => openPool(dbConfig({ ...process.env, NODE_ENV: "test" }));
const discord = () => randomBytes(8).readBigUInt64BE().toString();
const session = () => ({
  sessionHash: hash(),
  idleUntil: Date.now() + 60000,
  expiresAt: Date.now() + 120000,
  payloadBox: "fixture-box",
});

it("事务按预会话原子消费，拒绝重复、串绑、过期并保留邀请和应用绑定", async () => {
  const pool = db();
  try {
    await migrate(pool);
    const store = createAuthStore(pool);
    const tx = {
      stateHash: hash(),
      preSessionHash: hash(),
      verifierBox: "fixture-box",
      binding: "v1",
      destination: "invite" as const,
      invitationRef: hash(),
      expiresAt: Date.now() + 60000,
    };
    await store.insertTransaction(tx);
    await expect(store.insertTransaction(tx)).rejects.toMatchObject({ code: "23505" });
    expect(await store.consumeTransaction(tx.stateHash, hash())).toBeNull();
    const consume = () => store.consumeTransaction(tx.stateHash, tx.preSessionHash);
    expect((await Promise.all([consume(), consume()])).filter(Boolean)).toEqual([
      { ...tx, authorizationOrder: expect.stringMatching(/^[1-9]\d*$/) },
    ]);
    expect(await consume()).toBeNull();

    const expired = { ...tx, stateHash: hash() };
    await store.insertTransaction(expired);
    await pool.query("UPDATE oauth_transaction SET expires_at=now() WHERE state_hash=$1", [
      expired.stateHash,
    ]);
    expect(await store.consumeTransaction(expired.stateHash, tx.preSessionHash)).toBeNull();
  } finally {
    await pool.end();
  }
}, 15000);

it("并发建户、续期互斥，旧摘要不可用，注销追及轮换，授权版本和封禁须在签发时复查", async () => {
  const pool = db();
  try {
    await migrate(pool);
    const invalidated: string[] = [];
    const store = createAuthStore(pool, (key) => invalidated.push(key)),
      discordId = discord(),
      first = session();
    const issue = () => store.issue({ discordId, expected: null, session: first });
    const results = await Promise.all([issue(), issue()]);
    expect(results.filter((v) => v === "SESSION_EXPIRED")).toHaveLength(1);
    const account = await store.account(discordId);
    expect(account).toMatchObject({ authVersion: 1, banned: false });
    const original = await store.read(first.sessionHash);
    expect(original?.sessionId).toBeTruthy();
    expect(original).toMatchObject({
      ...first,
      discordId,
      authVersion: 1,
    });
    expect(await store.rotate(first.sessionHash, sessionWith(first.expiresAt + 1))).toBe(false);
    const candidates = [sessionWith(first.expiresAt), sessionWith(first.expiresAt)];
    const flags = await Promise.all(
      candidates.map((next) => store.rotate(first.sessionHash, next)),
    );
    expect(flags.filter(Boolean)).toHaveLength(1);
    expect(await store.read(first.sessionHash)).toBeNull();
    const winner = candidates[flags.indexOf(true)];
    if (!winner) throw Error("缺少续期结果");
    expect(await store.read(winner.sessionHash)).toMatchObject({
      ...winner,
      sessionId: original?.sessionId,
    });
    expect(await store.revoke(first.sessionHash)).toEqual({
      sessionHash: winner.sessionHash,
      sessionId: original?.sessionId,
    });
    expect(await store.revoke(first.sessionHash)).toBeNull();
    expect(await store.read(winner.sessionHash)).toBeNull();
    // 仅成功轮换发出旧摘要。通过旧值显式注销时，通知被删除的后继，重复注销无通知。
    expect(invalidated).toEqual([first.sessionHash, winner.sessionHash]);
    const current = session();
    await store.issue({ expected: account, discordId, session: current });
    const sessionId = (await store.read(current.sessionHash))?.sessionId;
    expect(sessionId).toBeTruthy();
    expect(sessionId).not.toBe(original?.sessionId);
    const next = session();
    await store.issue({
      expected: account,
      discordId,
      session: next,
      previousHash: current.sessionHash,
    });
    expect(await store.read(current.sessionHash)).toBeNull();
    expect(await store.read(next.sessionHash)).toMatchObject({ ...next, sessionId });
    expect(invalidated).toEqual([first.sessionHash, winner.sessionHash, current.sessionHash]);
    await pool.query("UPDATE account SET auth_ver=auth_ver+1 WHERE discord_id=$1", [discordId]);
    expect(await store.read(next.sessionHash)).toBeNull();
    expect(await store.rotate(next.sessionHash, sessionWith(next.expiresAt))).toBe(false);
    expect(await store.issue({ expected: account, discordId, session: session() })).toBe(
      "SESSION_EXPIRED",
    );
    await pool.query(
      "UPDATE account SET banned_until=now()+interval '1 minute' WHERE discord_id=$1",
      [discordId],
    );
    expect(
      await store.issue({
        expected: await store.account(discordId),
        discordId,
        session: session(),
      }),
    ).toBe("BANNED");
  } finally {
    await pool.end();
  }
}, 15000);
function sessionWith(expiresAt: number) {
  return { ...session(), expiresAt };
}

it.each(["先注销", "后注销", "解除封禁"])("%s 均不能让旧链重新生效", async (order) => {
  const pool = db();
  try {
    await migrate(pool);
    const store = createAuthStore(pool),
      discordId = discord(),
      old = session(),
      next = session();
    await store.issue({ discordId, expected: null, session: old });
    const expected = await store.account(discordId);
    if (order === "解除封禁") {
      await pool.query(
        "UPDATE account SET banned_until=now()+interval '5 minutes' WHERE discord_id=$1",
        [discordId],
      );
      expect(await store.read(old.sessionHash)).toBeNull();
      await pool.query("UPDATE account SET banned_until=NULL WHERE discord_id=$1", [discordId]);
      expect(await store.read(old.sessionHash)).toBeNull();
      expect(await store.rotate(old.sessionHash, sessionWith(old.expiresAt))).toBe(false);
    } else {
      if (order === "先注销") await store.revoke(old.sessionHash);
      const result = await store.issue({
        discordId,
        expected,
        session: next,
        previousHash: old.sessionHash,
      });
      if (order === "后注销") {
        expect(result).toMatchObject({ accountId: expected?.accountId });
        await store.revoke(old.sessionHash);
      } else expect(result).toBe("SESSION_EXPIRED");
      expect(await store.read(next.sessionHash)).toBeNull();
    }
  } finally {
    await pool.end();
  }
});

it("解封后仅全新授权能原子替换同户当前链，旧摘要仍可追及注销", async () => {
  const pool = db();
  try {
    await migrate(pool);
    const store = createAuthStore(pool);
    const discordId = discord(),
      other = discord();
    const old = session(),
      racing = session(),
      revoked = session(),
      expired = session();
    await store.issue({ discordId, expected: null, session: old });
    const before = await store.account(discordId);
    for (const value of [revoked, expired, racing])
      await store.issue({ discordId, expected: before, session: value });
    await store.issue({ discordId: other, expected: null, session: session() });
    await pool.query(
      "UPDATE account SET banned_until=now()+interval '1 minute' WHERE discord_id=$1",
      [discordId],
    );
    const issue = (
      expected: typeof before,
      value: typeof old,
      previousHash = old.sessionHash,
      id = discordId,
    ) => store.issue({ discordId: id, expected, previousHash, session: value });
    const banned = await store.account(discordId);
    expect(banned?.banned).toBe(true);
    expect(["SESSION_EXPIRED", "BANNED"]).toContain(await issue(banned, session()));
    await pool.query("UPDATE account SET banned_until=NULL WHERE discord_id=$1", [discordId]);
    const expected = await store.account(discordId);
    expect(expected).toMatchObject({ accountId: before?.accountId, banned: false, authVersion: 2 });
    expect(await store.read(old.sessionHash)).toBeNull();
    expect(await store.rotate(old.sessionHash, sessionWith(old.expiresAt))).toBe(false);
    expect(await issue(before, session())).toBe("SESSION_EXPIRED");
    expect(await issue(await store.account(other), session(), old.sessionHash, other)).toBe(
      "SESSION_EXPIRED",
    );
    expect(await issue(expected, session(), hash())).toBe("SESSION_EXPIRED");
    await store.revoke(revoked.sessionHash);
    expect(await issue(expected, session(), revoked.sessionHash)).toBe("SESSION_EXPIRED");
    await pool.query(
      "UPDATE web_session SET idle_until=now()-interval '1 second' WHERE current_hash=$1",
      [expired.sessionHash],
    );
    expect(await issue(expected, session(), expired.sessionHash)).toBe("SESSION_EXPIRED");

    expect(await issue(expected, old)).toBe("SESSION_EXPIRED");
    const concurrent = session();
    const [issued] = await Promise.all([
      issue(expected, concurrent, racing.sessionHash),
      store.revoke(racing.sessionHash),
    ]);
    if (issued !== "SESSION_EXPIRED")
      expect(issued).toMatchObject({ accountId: expected?.accountId, authVersion: 2 });
    expect(await store.read(racing.sessionHash)).toBeNull();
    expect(await store.read(concurrent.sessionHash)).toBeNull();

    const attempts = [session(), session()];
    const results = await Promise.all(attempts.map((value) => issue(expected, value)));
    expect(results).toEqual(
      expect.arrayContaining([
        "SESSION_EXPIRED",
        expect.objectContaining({ accountId: expected?.accountId, authVersion: 2 }),
      ]),
    );
    for (const [i, value] of attempts.entries()) {
      const stored = await store.read(value.sessionHash);
      if (results[i] === "SESSION_EXPIRED") expect(stored).toBeNull();
      else expect(stored).toMatchObject({ ...value, discordId, authVersion: 2 });
    }
    expect(await store.read(old.sessionHash)).toBeNull();
    expect(await issue(expected, session())).toBe("SESSION_EXPIRED");
    await store.revoke(old.sessionHash);
    for (const value of attempts) expect(await store.read(value.sessionHash)).toBeNull();
  } finally {
    await pool.end();
  }
}, 15000);

type Store = ReturnType<typeof createAuthStore>;
async function start(store: Store) {
  const tx = {
    stateHash: hash(),
    preSessionHash: hash(),
    verifierBox: "fixture-box",
    binding: "v1",
    destination: "home" as const,
    expiresAt: Date.now() + 60000,
  };
  // 插入方自带的序号不能改变顺序。
  await store.insertTransaction({ ...tx, authorizationOrder: "9223372036854775807" });
  return async () => {
    const consumed = await store.consumeTransaction(tx.stateHash, tx.preSessionHash);
    if (!consumed?.authorizationOrder) throw Error("未取得数据库发起顺序");
    expect(consumed.authorizationOrder).not.toBe("9223372036854775807");
    return consumed.authorizationOrder;
  };
}
async function freshOrder(store: Store) {
  const consume = await start(store);
  return consume();
}
async function scenario(invalidate?: (key: string) => void) {
  const pool = db();
  try {
    await migrate(pool);
    const store = createAuthStore(pool, invalidate),
      discordId = discord(),
      old = session(),
      previousHash = old.sessionHash;
    const revoke = store.revokeUpstream;
    if (!revoke) throw Error("缺少撤权接口");
    const created = await store.issue({ discordId, expected: null, session: old });
    const expected = await store.account(discordId);
    expect(created).toMatchObject({ accountId: expected?.accountId });
    const replace = (authorizationOrder: string, next = session()) =>
      store.issue({ discordId, expected, previousHash, session: next, authorizationOrder });
    return { pool, store, discordId, old, previousHash, revoke, expected, replace };
  } catch (error) {
    await pool.end();
    throw error;
  }
}
it("上游撤权后旧值不可读，同户在撤权后新发起的完整授权首次换新成功", async () => {
  const invalidated: string[] = [];
  const { pool, store, old, previousHash, revoke, expected, replace, discordId } = await scenario(
    (key) => invalidated.push(key),
  );
  try {
    const before = await start(store);
    expect(await revoke(previousHash)).toBe(true);
    expect(await store.read(previousHash)).toBeNull();
    expect(await store.rotate(previousHash, sessionWith(old.expiresAt))).toBe(false);
    const marker = async () =>
      (
        await pool.query(
          "SELECT payload_box IS NULL AS cleared, upstream_revoked_order::text AS seq, (extract(epoch FROM idle_until)*1000)::float8 AS idle FROM web_session WHERE current_hash=$1",
          [previousHash],
        )
      ).rows[0];
    const row = await marker();
    expect(row).toMatchObject({ cleared: true, seq: expect.any(String), idle: old.idleUntil });
    // 在撤权后才完成的旧事务仍不合格。重复撤权不得移动判据。
    const later = await start(store);
    expect(await revoke(previousHash)).toBe(false);
    expect(invalidated).toEqual([previousHash]);
    expect(await marker()).toEqual(row);
    for (const order of [await before(), row.seq, "0", "-1", "1.5", "9223372036854775808"]) {
      expect(await replace(order)).toBe("SESSION_EXPIRED");
    }
    expect(await store.issue({ discordId, expected, previousHash, session: session() })).toBe(
      "SESSION_EXPIRED",
    );
    const other = discord();
    await store.issue({ discordId: other, expected: null, session: session() });
    expect(
      await store.issue({
        discordId: other,
        expected: await store.account(other),
        previousHash,
        session: session(),
        authorizationOrder: await freshOrder(store),
      }),
    ).toBe("SESSION_EXPIRED");
    const next = session();
    const result = await replace(await later(), next);
    expect(result).toMatchObject({ accountId: expected?.accountId, authVersion: 1 });
    expect(await marker()).toBeUndefined();
    expect(await revoke(previousHash)).toBe(false);
    expect(await store.read(previousHash)).toBeNull();
    expect(await store.read(next.sessionHash)).toMatchObject({ accountId: expected?.accountId });
    await store.revoke(previousHash);
    expect(await store.read(next.sessionHash)).toBeNull();
  } finally {
    await pool.end();
  }
});

it.each(["注销", "过期", "封禁", "版本变更", "旧版已删行"] as const)(
  "撤权后%s不可凭缺失或失效记录重新签发",
  async (mode) => {
    const { pool, store, previousHash, revoke, replace, discordId } = await scenario();
    try {
      if (mode === "旧版已删行") await store.revoke(previousHash);
      else expect(await revoke(previousHash)).toBe(true);
      if (mode === "注销") await store.revoke(previousHash);
      if (mode === "过期") {
        await pool.query("UPDATE web_session SET idle_until=now() WHERE current_hash=$1", [
          previousHash,
        ]);
        expect(await replace(await freshOrder(store))).toBe("SESSION_EXPIRED");
        await purgeExpiredAuth(pool);
        expect(
          (await pool.query("SELECT 1 FROM web_session_key WHERE digest=$1", [previousHash]))
            .rowCount,
        ).toBe(0);
      }
      if (mode === "封禁")
        await pool.query(
          "UPDATE account SET banned_until=now()+interval '1 minute' WHERE discord_id=$1",
          [discordId],
        );
      if (mode === "版本变更")
        await pool.query("UPDATE account SET auth_ver=auth_ver+1 WHERE discord_id=$1", [discordId]);
      const order = await freshOrder(store);
      expect(await replace(order)).toBe("SESSION_EXPIRED");
      expect(
        await store.issue({
          discordId,
          expected: await store.account(discordId),
          session: session(),
          previousHash,
          authorizationOrder: order,
        }),
      ).toBe("SESSION_EXPIRED");
      expect(await store.read(previousHash)).toBeNull();
    } finally {
      await pool.end();
    }
  },
);

it("两个独立授权争用同一撤权判据仅一次成功，显式注销追及签发胜者", async () => {
  const { pool, store, previousHash, revoke, replace } = await scenario();
  try {
    expect(await revoke(previousHash)).toBe(true);
    const candidates = [session(), session()];
    const orders = await Promise.all(candidates.map(() => freshOrder(store)));
    const replies = await Promise.all(candidates.map((s, i) => replace(orders[i] ?? "", s)));
    expect(replies.filter((v) => v === "SESSION_EXPIRED")).toHaveLength(1);
    const reads = () => Promise.all(candidates.map((s) => store.read(s.sessionHash)));
    expect((await reads()).filter(Boolean)).toHaveLength(1);
    await store.revoke(previousHash);
    expect(await reads()).toEqual([null, null]);
  } finally {
    await pool.end();
  }
});
it("显式注销与撤权后签发并行，最终旧值和后继均不可读", async () => {
  const { pool, store, previousHash, revoke, replace } = await scenario();
  try {
    expect(await revoke(previousHash)).toBe(true);
    const next = session(),
      order = await freshOrder(store);
    const [issued] = await Promise.all([replace(order, next), store.revoke(previousHash)]);
    if (issued !== "SESSION_EXPIRED") expect(issued).toMatchObject({ authVersion: 1 });
    expect(await store.read(previousHash)).toBeNull();
    expect(await store.read(next.sessionHash)).toBeNull();
  } finally {
    await pool.end();
  }
});
it("轮换与上游撤权互斥，迟到的上游拒绝不追撤后继", async () => {
  const { pool, store, previousHash, revoke, old } = await scenario();
  try {
    const next = sessionWith(old.expiresAt);
    const [rotated, invalidated] = await Promise.all([
      store.rotate(previousHash, next),
      revoke(previousHash),
    ]);
    expect(rotated).toBe(!invalidated);
    expect(await store.read(previousHash)).toBeNull();
    expect(await revoke(previousHash)).toBe(false);
    expect(Boolean(await store.read(next.sessionHash))).toBe(rotated);
  } finally {
    await pool.end();
  }
});

it.each(["签发", "轮换"] as const)(
  "等待账户锁的%s在版本变化后拒绝旧快照",
  async (mode) => {
    const { pool, store, previousHash, revoke, replace, old, discordId } = await scenario();
    const admin = await pool.connect();
    try {
      if (mode === "签发") expect(await revoke(previousHash)).toBe(true);
      const order = await freshOrder(store),
        next = sessionWith(old.expiresAt);
      await admin.query("BEGIN");
      await admin.query("UPDATE account SET auth_ver=auth_ver+1 WHERE discord_id=$1", [discordId]);
      const result = mode === "签发" ? replace(order, next) : store.rotate(previousHash, next);
      // 确认阻塞真实发生后才提交，避免依靠固定睡眠碰运气。
      try {
        await vi.waitFor(
          async () => {
            const blocked = await admin.query(
              "SELECT 1 FROM pg_stat_activity WHERE pg_backend_pid()=ANY(pg_blocking_pids(pid))",
            );
            expect(blocked.rowCount).toBeGreaterThan(0);
          },
          { timeout: 2500, interval: 20 },
        );
      } finally {
        await admin.query("COMMIT");
        expect(await result).toBe(mode === "签发" ? "SESSION_EXPIRED" : false);
      }
      expect(await store.read(previousHash)).toBeNull();
      expect(await store.read(next.sessionHash)).toBeNull();
    } finally {
      admin.release(true);
      await pool.end();
    }
  },
  10000,
);

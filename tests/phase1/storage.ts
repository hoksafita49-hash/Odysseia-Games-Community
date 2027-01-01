import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import type { AuthStore, OAuthTransaction } from "@odysseia/core/server";

// 只能由恢复脚本对本次初始化的空库调用。两个独立连接池模拟两次跨服核验。
assert.match(process.env.QA_PROJECT ?? "", /^odysseia-qa11-[a-f0-9]{16}$/);
assert.equal(process.env.NODE_ENV, "test");
const db: typeof import("@odysseia/database") = createRequire(
  new URL("../../packages/database/package.json", import.meta.url),
)("@odysseia/database");
const config = db.dbConfig(process.env);
assert.equal(config.database, "odysseia_test");
assert.equal(config.host, "127.0.0.1");
assert.equal(config.port, process.env.LOCAL_TEST_PG_PORT ? 55511 : 55433);
const a = db.openPool(config);
const b = db.openPool(config);
const discordId = "9007199254740993";
const hash = () => randomBytes(32).toString("hex");
async function auth(one: AuthStore, two: AuthStore) {
  const tx: OAuthTransaction = {
    stateHash: hash(),
    preSessionHash: hash(),
    verifierBox: "测试密文",
    binding: "测试应用",
    destination: "invite",
    invitationRef: hash(),
    expiresAt: Date.now() + 90000,
  };
  await one.insertTransaction(tx);
  const separate = { ...tx, stateHash: hash(), preSessionHash: hash() };
  await two.insertTransaction(separate);
  assert.equal(await two.consumeTransaction(tx.stateHash, separate.preSessionHash), null);
  const wins = await Promise.all(
    [one, two].map((s) => s.consumeTransaction(tx.stateHash, tx.preSessionHash)),
  );
  assert.equal(wins.filter(Boolean).length, 1);
  assert.ok(wins.find(Boolean)?.invitationRef === tx.invitationRef);
  assert.equal(await one.consumeTransaction(tx.stateHash, tx.preSessionHash), null);
  await b.query("UPDATE oauth_transaction SET expires_at=now() WHERE state_hash=$1", [
    separate.stateHash,
  ]);
  assert.equal(await two.consumeTransaction(separate.stateHash, separate.preSessionHash), null);

  const expected = await one.account(discordId);
  assert.ok(expected);
  const deadline = Date.now() + 120000;
  const next = () => ({
    sessionHash: hash(),
    payloadBox: "测试密文",
    idleUntil: deadline - 30000,
    expiresAt: deadline,
  });
  const first = next();
  assert.equal(typeof (await one.issue({ discordId, expected, session: first })), "object");
  const second = next();
  assert.equal(
    typeof (await two.issue({
      discordId,
      expected,
      previousHash: first.sessionHash,
      session: second,
    })),
    "object",
  );
  assert.equal(await one.read(first.sessionHash), null);
  assert.ok(await one.read(second.sessionHash));
  const replacement = next();
  // 旧会话注销与轮换无论以何种顺序提交，均不能留下可用的新凭据。
  await Promise.all([one.rotate(second.sessionHash, replacement), two.revoke(second.sessionHash)]);
  assert.equal(await one.read(replacement.sessionHash), null);
  await one.revoke(second.sessionHash);
  for (const s of [first, second, replacement]) assert.equal(await two.read(s.sessionHash), null);
  const current = next();
  await one.issue({ discordId, expected, session: current });
  assert.ok(await two.read(current.sessionHash));
  await b.query("UPDATE account SET auth_ver=auth_ver+1 WHERE discord_id=$1", [discordId]);
  assert.equal(await one.read(current.sessionHash), null);
  assert.equal(await two.issue({ discordId, expected, session: next() }), "SESSION_EXPIRED");
  const fresh = await one.account(discordId);
  assert.ok(fresh);
  const valid = next();
  assert.equal(typeof (await one.issue({ discordId, expected: fresh, session: valid })), "object");
  await b.query("UPDATE account SET banned_until=now()+interval '1 minute' WHERE discord_id=$1", [
    discordId,
  ]);
  const banned = await two.account(discordId);
  assert.ok(banned?.banned);
  assert.equal(await one.issue({ discordId, expected: banned, session: next() }), "BANNED");
  assert.equal(await two.read(valid.sessionHash), null);
  await b.query("UPDATE account SET banned_until=NULL WHERE discord_id=$1", [discordId]);
  assert.equal(await one.read(valid.sessionHash), null);
  assert.equal(await one.issue({ discordId, expected: fresh, session: next() }), "SESSION_EXPIRED");
  console.log("存储层 · 串绑、过期、竞争消费、重放、重新登录、轮换与注销竞争、撤权和封禁通过");
}

try {
  const accounts = await Promise.all(
    [a, b, a, b].map((pool, index) =>
      db.ensureAccount(pool, { discordId, guildId: index % 2 ? "101" : "102" }),
    ),
  );
  assert.equal(new Set(accounts).size, 1);
  assert.equal((await a.query("SELECT count(*) AS n FROM account")).rows[0].n, "1");
  assert.ok(
    (await b.query("SELECT discord_id FROM account WHERE id=$1", [accounts[0]])).rows[0]
      .discord_id === discordId,
  );
  console.log("跨服四请求、两连接池 · 字符串 ID 精确往返，SQL 仅一户");
  if (process.env.LOCAL_TEST_PG_PORT) {
    const create = (db as typeof db & { createAuthStore: (pool: typeof a) => AuthStore })
      .createAuthStore;
    await auth(create(a), create(b));
  } else console.log("存储层会话验证待 002 迁移");
} finally {
  await Promise.all([a.end(), b.end()]);
}

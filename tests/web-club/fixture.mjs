// 每次只运行一款。默认不连接存储，--storage 只接收专用启动器临时创建的空库。
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { migrate, openPool } from "@odysseia/database";
import { checkFixturePartySchema, migrateFixtureParty } from "@odysseia/database/party";
import { connectServices } from "@odysseia/server";
import { localSixConfig } from "@odysseia/server/six";
import { fixtureGuildId, need } from "../free-v2-01/fixture-four.mjs";

function memoryRooms() {
  let rooms = new Map();
  let receipts = new Map();
  // 两桌切换先在本地副本检查原席、目标席和操作回执，全部通过才一起发布。
  function commit(...changes) {
    const next = new Map(rooms);
    const accepted = new Map(receipts);
    for (const { record, members, receipts: updates } of changes) {
      const { id, revision, snapshot } = record;
      need(
        revision === (next.get(id)?.record.revision ?? 0) + 1 &&
          snapshot.id === id &&
          snapshot.revision === revision,
        "房间修订不连续",
      );
      const occupied = new Set(members.map((m) => m.seat));
      need(
        occupied.size === members.length &&
          members.every((m) => Number.isInteger(m.seat) && m.seat >= 0 && m.seat < 5),
        "房间席位无效",
      );
      for (const r of updates) {
        const key = `${r.owner}:${r.actionId}`;
        need(!accepted.has(key), "操作回执重复");
        accepted.set(key, r.digest);
      }
      if (members.length) next.set(id, structuredClone({ record, members }));
      else next.delete(id);
    }
    const ids = [...next.values()].flatMap((r) => r.members.map((m) => m.id));
    need(new Set(ids).size === ids.length, "跨桌重复入席");
    rooms = next;
    receipts = accepted;
  }
  return {
    async load() {
      return structuredClone([...rooms.values()].map((r) => r.record));
    },
    async receipt(owner, id) {
      return receipts.get(`${owner}:${id}`) ?? null;
    },
    async save(change) {
      commit(change);
    },
    async move(from, to) {
      commit(from, to);
      return true;
    },
  };
}

export async function memoryServices(allowed) {
  need(process.env.NODE_ENV === "test", "仅允许隔离内存测试");
  const { entryMemory } = await import(
    new URL("../test/entry-memory.ts", import.meta.resolve("@odysseia/server"))
  );
  const accounts = new Map();
  const transactions = new Map();
  const sessions = new Map();
  const entryStore = entryMemory(Date.now, async (id, guild) =>
    (!guild || guild === fixtureGuildId) && allowed.has(id)
      ? (accounts.get(id)?.accountId ?? null)
      : null,
  );
  let order = 0;
  let closed = false;
  // 本用例每个测试身份仅完成一次新登录，不支持替换旧会话或其他设备接管。
  return {
    catalog: "six",
    entryStore,
    rooms: memoryRooms(),
    auth: {
      async insertTransaction(t) {
        need(!closed && !transactions.has(t.stateHash), "事务重复");
        transactions.set(t.stateHash, { ...t, authorizationOrder: String(++order) });
      },
      async consumeTransaction(key, pre) {
        const t = transactions.get(key);
        if (!t || pre !== t.preSessionHash || t.expiresAt <= Date.now()) return null;
        transactions.delete(key);
        return t;
      },
      async account(id) {
        return accounts.get(id) ?? null;
      },
      async issue({ discordId, expected, previousHash, session }) {
        if (
          closed ||
          !allowed.has(discordId) ||
          expected !== null ||
          accounts.has(discordId) ||
          previousHash !== undefined ||
          sessions.has(session.sessionHash)
        )
          return "SESSION_EXPIRED";
        const accountId = randomUUID();
        const authVersion = 1;
        accounts.set(discordId, { accountId, authVersion, banned: false });
        sessions.set(session.sessionHash, {
          ...session,
          sessionId: randomUUID(),
          discordId,
          accountId,
          authVersion,
        });
        return { accountId, authVersion, expiresAt: session.expiresAt };
      },
      async read(key) {
        const s = sessions.get(key);
        return s && Date.now() < Math.min(s.expiresAt, s.idleUntil) ? s : null;
      },
      async rotate() {
        return false;
      },
      async revoke(key) {
        const s = sessions.get(key);
        sessions.delete(key);
        return s ? { sessionHash: key, sessionId: s.sessionId } : null;
      },
    },
    invitations: {
      async save(key, digest) {
        need(await entryStore.put(`invite:${key}`, digest, 600, true), "邀请重复");
      },
      lookup: (key) => entryStore.read(`invite:${key}`),
      consume: (key) => entryStore.consume(`invite:${key}`),
    },
    async check() {
      need(!closed, "内存服务已停止");
    },
    async close() {
      closed = true;
      for (const map of [accounts, transactions, sessions]) map.clear();
    },
  };
}

async function checkEmptyCache({ host, port, password }) {
  const { createClient } = createRequire(import.meta.resolve("@odysseia/server"))("@redis/client");
  const cache = createClient({
    socket: { host, port, reconnectStrategy: false, connectTimeout: 1500 },
    password,
    disableOfflineQueue: true,
    commandOptions: { timeout: 1500 },
  });
  cache.on("error", () => {});
  const timer = setTimeout(() => {
    if (cache.isOpen) cache.destroy();
  }, 4000);
  try {
    await cache.connect();
    need((await cache.sendCommand(["DBSIZE"])) === 0, "需要独立空缓存");
  } finally {
    clearTimeout(timer);
    if (cache.isOpen) cache.destroy();
  }
}

export async function temporaryServices() {
  need(
    process.env.NODE_ENV === "development" &&
      process.env.ODYSSEIA_PARTY_QA === "temporary" &&
      !process.stdin.isTTY,
    "仅允许独立临时库",
  );
  const pair = readFileSync(0, "utf8");
  need(/^(?:[0-9a-f]{48}\n){2}$/.test(pair), "缺少临时库参数");
  const [pg, cache] = pair.split("\n");
  need(pg !== cache, "临时库参数重复");
  // 只使用与 tests/party/storage.mjs 相同的专库配置，不创建 Discord 适配器。
  const config = localSixConfig({
    NODE_ENV: "development",
    AUTH_MODE: "discord-test",
    LOCAL_PG_PASSWORD: pg,
    LOCAL_REDIS_PASSWORD: cache,
    DISCORD_CLIENT_ID: "100000000000000001",
    DISCORD_CLIENT_SECRET: randomBytes(32).toString("hex"),
    DISCORD_REDIRECT_URI: "http://127.0.0.1:3000/api/v1/auth/discord/callback",
    AUTH_POLICY_VERSION: "1",
    SESSION_SECRET: randomBytes(32).toString("hex"),
    DISCORD_GUILD_RULES: JSON.stringify([{ guildId: fixtureGuildId, roleIds: ["202"] }]),
  });
  need(
    config.database.host === "127.0.0.1" &&
      config.redis.host === "127.0.0.1" &&
      config.database.database === "odysseia_party_test" &&
      config.database.port === 55561 &&
      config.redis.port === 56561,
    "隔离存储目标不符",
  );
  await checkEmptyCache(config.redis);
  const db = openPool(config.database);
  try {
    const {
      rows: [{ empty }],
    } = await db.query(
      "SELECT current_database()='odysseia_party_test' AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_tables WHERE schemaname='public') AS empty",
    );
    need(empty, "需要全新测试库");
    need(
      (await migrate(db)).length === 5 && (await migrateFixtureParty(db)).length === 1,
      "迁移未完成",
    );
    await checkFixturePartySchema(db);
  } finally {
    await db.end();
  }
  return {
    services: connectServices(config, "six"),
    // 好友桌解散，公开桌开局。仅按游戏和修订号核对持久证据，不读取牌局快照。
    async audit({ game, count }) {
      const pool = openPool(config.database);
      try {
        const {
          rows: [row],
        } = await pool.query(
          `SELECT (SELECT count(*)::int FROM account) AS accounts,
                  count(DISTINCT room_id)::int AS rooms,
                  count(*) FILTER (WHERE event->>'game'=$1 AND event->>'kind'='create')::int AS creations,
                  count(DISTINCT event->>'gameId')::int AS matches,
                  count(*) FILTER (WHERE event->>'kind'='ready' AND EXISTS(
                    SELECT 1 FROM private_receipt a
                     WHERE a.room_id=e.room_id AND a.revision=e.revision
                  ))::int AS confirmations
             FROM private_event e`,
          [game],
        );
        need(
          row.accounts === count + 1 &&
            row.rooms === 2 &&
            row.creations === 2 &&
            row.matches === 1 &&
            row.confirmations === count,
          "临时库登录、建房、开局或准备回执不符",
        );
        return row;
      } finally {
        await pool.end();
      }
    },
  };
}

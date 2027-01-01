import type { AuthStore } from "@odysseia/core/server";
import {
  checkSchema,
  createAuthStore,
  ensureAccount,
  openPool,
  purgeExpiredAuth,
} from "@odysseia/database";
import { type RoomJournal, roomJournal } from "@odysseia/database/rooms";
import { createClient } from "@redis/client";
import type { AreaPort } from "./club-channels.js";
import { consumeProductionSetup } from "./community.js";
import { type Config, readConfig } from "./config.js";
import type { EntryStore, FriendEntry, PrivateDirectory } from "./friend-entry.js";
import { sessionChecks } from "./session-checks.js";

/** 仅用于确认尚未向 Redis 发送消费命令的故障。 */
export class InvitationNotSent extends Error {}

export interface Services {
  entryStore?: EntryStore;
  discord?: {
    entry: FriendEntry;
    web?: AreaPort;
    listen(directory: PrivateDirectory): Promise<() => Promise<void>>;
  };
  readonly catalog?: "four" | "six" | "seven";
  auth?: AuthStore;
  sessionChecks?: ReturnType<typeof sessionChecks>;
  rooms?: RoomJournal;
  invitations?: {
    save(key: string, digest: string): Promise<void>;
    consume(key: string): Promise<string | null>;
    lookup(key: string): Promise<string | null>;
  };
  check(): Promise<void>;
  close(): Promise<void>;
}
// 七款测试凭据只给临时专库控制器。旧启动器、同形对象和外部身份配置均不能切换目录。
const temporary = new WeakSet<Config>();
export function assertTemporary() {
  if (
    process.env.NODE_ENV !== "test" ||
    process.env.ODYSSEIA_FENGHUO_QA !== "temporary" ||
    (process.env.AUTH_MODE && process.env.AUTH_MODE !== "isolated") ||
    Object.keys(process.env).some(
      (key) =>
        /^(?:DISCORD_|DEVELOPER_DISCORD_|BOT_TOKEN$|SESSION_SECRET$|AUTH_POLICY_VERSION$|DATABASE_URL$|REDIS_URL$)/i.test(
          key,
        ) && !!process.env[key],
    )
  )
    throw Error("七款仅允许无外部身份配置的临时测试环境");
}
export function localSevenConfig(input: {
  postgresPassword: string;
  redisPassword: string;
}): Config {
  assertTemporary();
  if (
    !input ||
    Object.keys(input).length !== 2 ||
    !Object.hasOwn(input, "postgresPassword") ||
    !Object.hasOwn(input, "redisPassword")
  )
    throw Error("七款仅接收临时专库参数");
  const { postgresPassword, redisPassword } = input;
  if (
    typeof postgresPassword !== "string" ||
    typeof redisPassword !== "string" ||
    !/^[0-9a-f]{48}$/.test(postgresPassword) ||
    !/^[0-9a-f]{48}$/.test(redisPassword) ||
    postgresPassword === redisPassword
  )
    throw Error("请核对临时专库参数");
  const source = readConfig({
    NODE_ENV: "test",
    LOCAL_PG_PASSWORD: postgresPassword,
    LOCAL_REDIS_PASSWORD: redisPassword,
  });
  const config = Object.freeze({
    ...source,
    oauth: Object.freeze(source.oauth),
    database: Object.freeze({ ...source.database, database: "odysseia_fenghuo_test", port: 55571 }),
    redis: Object.freeze({ ...source.redis, port: 56571 }),
  });
  temporary.add(config);
  return config;
}
export function connectServices(
  config: Config,
  catalog: NonNullable<Services["catalog"]> = "four",
): Services {
  const production = consumeProductionSetup(config);
  if (!production && catalog === "seven") {
    assertTemporary();
    if (!temporary.delete(config)) throw Error("七款必须使用一次性的临时专库配置");
  } else if (
    temporary.has(config) ||
    !["four", "six", "seven"].includes(catalog) ||
    config.database.database === "odysseia_fenghuo_test" ||
    config.database.port === 55571 ||
    config.redis.port === 56571
  )
    throw Error("玩法目录与本机专库不匹配");
  if (
    (production &&
      (catalog !== production ||
        config.mode !== "community" ||
        config.port !== 3061 ||
        config.database.host !== "127.0.0.1" ||
        config.database.port !== 55581 ||
        config.database.database !== "odysseia_production" ||
        config.redis.host !== "127.0.0.1" ||
        config.redis.port !== 56581)) ||
    (!production &&
      (config.mode === "community" ||
        config.port === 3061 ||
        config.database.port === 55581 ||
        config.database.database === "odysseia_production" ||
        config.redis.port === 56581))
  )
    throw Error("存储目标与宿主装配不符");
  // 保留正式站已发出的短期邀请和资格记录。本地合成用例另接临时库。
  const prefix = production ? "production:" : "";
  const db = openPool(config.database, () =>
    console.warn(JSON.stringify({ level: "warn", event: "postgres_disconnected" })),
  );
  const cache = createClient({
    socket: {
      host: config.redis.host,
      port: config.redis.port,
      connectTimeout: 1500,
      reconnectStrategy: false,
    },
    password: config.redis.password,
    disableOfflineQueue: true,
    commandsQueueMaxLength: 16,
    commandOptions: { timeout: 1500 },
  });
  cache.on("error", () =>
    console.warn(JSON.stringify({ level: "warn", event: "redis_disconnected" })),
  );
  let pending: Promise<void> | undefined;
  async function probe() {
    // TCP 连接成功并不保证 Redis 握手能完成。超时后销毁连接，允许下一次重试。
    const deadline = setTimeout(() => {
      if (cache.isOpen) cache.destroy();
    }, 2500);
    try {
      if (!cache.isOpen) await cache.connect();
      if (!cache.isReady || (await cache.ping()) !== "PONG") throw Error("缓存尚未就绪");
    } finally {
      clearTimeout(deadline);
    }
    if (production === "seven") {
      const { checkProductionSevenSchema } = await import("@odysseia/database/party");
      await checkProductionSevenSchema(db);
    } else if (catalog === "seven") {
      const { checkFenghuoSchema } = await import("@odysseia/database/party");
      await checkFenghuoSchema(db);
    } else if (catalog === "six") {
      const { checkPartySchema, checkFixturePartySchema } = await import(
        "@odysseia/database/party"
      );
      if (production) await checkPartySchema(db);
      else await checkFixturePartySchema(db);
    } else await checkSchema(db);
  }
  function check() {
    pending ??= probe().finally(() => {
      pending = undefined;
    });
    return pending;
  }
  const cleanup = setInterval(() => {
    void purgeExpiredAuth(db).catch(() =>
      console.warn(JSON.stringify({ event: "auth_cleanup_failed" })),
    );
  }, 60000);
  cleanup.unref();
  const checks = sessionChecks();
  const auth = createAuthStore(db, checks.invalidate);
  return {
    catalog,
    auth,
    sessionChecks: checks,
    rooms: catalog === "seven" ? roomJournal(db, "seven") : roomJournal(db),
    entryStore: {
      async account(discordId, verifiedGuild) {
        // 仅 Bot 核过身份组的本人创建/接受才可建档，不产生会话或金币。
        if (verifiedGuild) await ensureAccount(db, { discordId, guildId: verifiedGuild });
        const row = await auth.account(discordId);
        return row && !row.banned ? row.accountId : null;
      },
      async members(accounts) {
        const { rows } = await db.query<{ discord_id: string }>(
          "SELECT discord_id FROM account WHERE id=ANY($1::uuid[]) ORDER BY array_position($1::uuid[],id)",
          [accounts],
        );
        return rows.map((row) => row.discord_id);
      },
      async read(key) {
        if (!cache.isReady) await check();
        return cache.get(`${prefix}friend:${key}`);
      },
      async consume(key) {
        if (!cache.isReady) await check();
        return cache.getDel(`${prefix}friend:${key}`);
      },
      async put(key, value, seconds, onlyNew) {
        if (!cache.isReady) await check();
        const options = onlyNew ? { EX: seconds, NX: true as const } : { EX: seconds };
        return (await cache.set(`${prefix}friend:${key}`, value, options)) === "OK";
      },
    },
    invitations: {
      async save(key: string, digest: string) {
        if (!cache.isReady) await check();
        await cache.set(`${prefix}invite:${key}`, digest, { EX: 600 });
      },
      async consume(key: string) {
        if (!cache.isReady) {
          try {
            await check();
          } catch {
            throw new InvitationNotSent();
          }
        }
        return cache.getDel(`${prefix}invite:${key}`);
      },
      async lookup(key: string) {
        if (!cache.isReady) await check();
        return cache.get(`${prefix}invite:${key}`);
      },
    },
    check: check,
    async close() {
      clearInterval(cleanup);
      if (cache.isOpen) cache.destroy();
      await pending?.catch(() => undefined);
      await db.end();
    },
  };
}

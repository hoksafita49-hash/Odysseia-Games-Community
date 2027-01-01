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
import type { Config } from "./config.js";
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
  readonly catalog?: "four" | "six";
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
export function connectServices(config: Config, catalog: "four" | "six" = "four"): Services {
  const production = consumeProductionSetup(config);
  if (
    (production &&
      (catalog !== "six" ||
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
    if (catalog === "six") {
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
    rooms: roomJournal(db),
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

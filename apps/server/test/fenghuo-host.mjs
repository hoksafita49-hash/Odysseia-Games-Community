// 共用七款隔离宿主。仅测试进程可以加载，正常网页和正式服务均不引用。
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import Fastify from "fastify";

export async function sevenFixture({ built = true, storage = false, Wire } = {}) {
  assert.ok(process.env.NODE_ENV === "test" && process.env.ODYSSEIA_FENGHUO_QA === "temporary");
  const loopback = !Wire;
  const counts = { opened: 0, ended: 0, probes: 0, unavailable: false };
  // 仅替换存储边界，保留服务装配、会话失效、入口、实时网关及引擎本身。
  const accounts = new Map(),
    sessions = new Map(),
    transactions = new Map();
  const redis = new Map(),
    records = new Map(),
    receipts = new Map();
  function account(id) {
    if (!accounts.has(id))
      accounts.set(id, { accountId: randomUUID(), authVersion: 1, banned: false });
    return accounts.get(id);
  }
  const memory = {
    openPool(options) {
      counts.opened++;
      assert.deepEqual(
        [options.host, options.port, options.database],
        ["127.0.0.1", 55571, "odysseia_fenghuo_test"],
      );
      return {
        async query(sql, [ids]) {
          assert.match(sql, /^SELECT discord_id FROM account/);
          const rows = ids.map((id) => ({
            discord_id: [...accounts].find(([, v]) => v.accountId === id)[0],
          }));
          return { rows };
        },
        async end() {
          counts.ended++;
        },
      };
    },
    createClient({ socket }) {
      assert.deepEqual([socket.host, socket.port], ["127.0.0.1", 56571]);
      return {
        on() {},
        async connect() {
          this.isOpen = this.isReady = true;
        },
        destroy() {
          this.isOpen = this.isReady = false;
        },
        ping: async () => "PONG",
        async set(key, value, options) {
          if (options.NX && redis.has(key)) return null;
          redis.set(key, value);
          return "OK";
        },
        get: async (key) => redis.get(key) ?? null,
        async getDel(key) {
          const value = await this.get(key);
          redis.delete(key);
          return value;
        },
      };
    },
    async checkFenghuoSchema() {
      counts.probes++;
      if (counts.unavailable) throw Error("合成库尚未迁移到 008");
    },
    roomJournal(_db, catalog) {
      assert.equal(catalog, "seven");
      return {
        load: async () => structuredClone([...records.values()]),
        receipt: async (owner, id) => receipts.get(owner + id) ?? null,
        async save({ record, members, receipts: writes }) {
          assert.equal(record.revision, (records.get(record.id)?.revision ?? 0) + 1);
          if (members.length) records.set(record.id, structuredClone(record));
          else records.delete(record.id);
          for (const r of writes) receipts.set(r.owner + r.actionId, r.digest);
        },
      };
    },
    ensureAccount: async (_db, { discordId }) => account(discordId),
    createAuthStore() {
      return {
        async insertTransaction(value) {
          transactions.set(value.stateHash, value);
        },
        async consumeTransaction(state, pre) {
          const value = transactions.get(state);
          if (value?.preSessionHash !== pre) return null;
          transactions.delete(state);
          return value;
        },
        account: async (id) => accounts.get(id) ?? null,
        async issue({ discordId, session }) {
          const row = { ...account(discordId), ...session, discordId, sessionId: randomUUID() };
          sessions.set(row.sessionHash, row);
          return row;
        },
        read: async (id) => sessions.get(id) ?? null,
      };
    },
  };
  const key = Symbol.for("odysseia.fenghuo.qa");
  function quiet(options) {
    return Fastify({ ...options, logger: false });
  }
  quiet.LogController = Fastify.LogController;
  globalThis[key] = { Wire, memory, quiet };
  const imports = {
    ...(!loopback ? { "socket.io": "export const Server = qa.Wire" } : {}),
    fastify: "export default qa.quiet",
    ...(!storage
      ? {
          "@odysseia/database":
            "export const {openPool,createAuthStore,ensureAccount} = qa.memory; export const purgeExpiredAuth = async () => {}; export const checkSchema = () => {throw Error('不应使用旧库')}",
          "@odysseia/database/party": "export const {checkFenghuoSchema} = qa.memory",
          "@odysseia/database/rooms": "export const {roomJournal} = qa.memory",
          "@redis/client": "export const {createClient} = qa.memory",
        }
      : {}),
  };
  const root = new URL(built ? "../dist/" : "../src/", import.meta.url);
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (context.parentURL?.startsWith(root.href)) {
        if (name === "@odysseia/bot/authorization" || name === "./discord-socket.js")
          throw Error("隔离测试禁止加载真实策略和通信通道");
        if (
          Object.hasOwn(imports, name) &&
          (name === "socket.io" ||
            name === "fastify" ||
            /\/services\.[jt]s$/.test(context.parentURL))
        ) {
          const code = `const qa=globalThis[Symbol.for("odysseia.fenghuo.qa")];${imports[name]}`;
          return { shortCircuit: true, url: `data:text/javascript,${encodeURIComponent(code)}` };
        }
        if (!built && name.startsWith("./") && name.endsWith(".js"))
          return next(`${name.slice(0, -3)}.ts`, context);
      }
      return next(name, context);
    },
  });
  function cleanup() {
    hooks.deregister();
    delete globalThis[key];
  }
  const load = (name) => import(new URL(`${name}.${built ? "js" : "ts"}`, root).href);
  const { prepareLocalSeven } = await load("seven");
  const { connectServices, localSevenConfig } = await load("services");
  const { buildFourServer, buildSixServer, buildSevenServer } = await load("four");

  return {
    prepareLocalSeven,
    connectServices,
    localSevenConfig,
    buildFourServer,
    buildSixServer,
    buildSevenServer,
    counts,
    cleanup,
    records,
  };
}

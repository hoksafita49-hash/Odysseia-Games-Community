// 隔离测试使用仓库既有服务、六款引擎及私服入口。仅用内存调度代替 Bot 进程和真实上游。
import { randomBytes } from "node:crypto";
import { registerHooks } from "node:module";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { capacityArgs } from "./mixed.mjs";

function need(value) {
  if (!value) throw Error("容量观战装配未通过");
}

// 复用与浏览器相同的逐层字段核验。只解析同版 Web 源文件白名单中的相对导入。
export async function publicValidator() {
  const web = new URL("../../apps/web/src/", import.meta.url);
  const paths = new Set(
    [
      "watch-table.ts",
      "party/frame.ts",
      "fog-harbor/projection.ts",
      "fog-harbor/table.ts",
      "fuse-view.ts",
    ].map((p) => new URL(p, web).href),
  );
  const hook = registerHooks({
    resolve(name, context, next) {
      if (paths.has(context.parentURL) && /^\.{1,2}\/.*\.js$/.test(name)) {
        const url = new URL(`${name.slice(0, -3)}.ts`, context.parentURL);
        need(paths.has(url.href));
        return { url: url.href, shortCircuit: true };
      }
      return next(name, context);
    },
  });
  try {
    return (await import(new URL("watch-table.ts", web))).watchTable;
  } finally {
    hook.deregister();
  }
}

const origin = "http://127.0.0.1:5173";

function locator(reply, game) {
  need(reply.status === "ok" && reply.game === game);
  const u = new URL(reply.link);
  need(
    u.origin === origin &&
      !u.username &&
      !u.password &&
      u.pathname === "/invite" &&
      !u.search &&
      /^#locator=[\w-]{43}$/.test(u.hash),
  );
  return u.hash.slice("#locator=".length);
}

// 每桌固定单独的合成区域，观战目录应恰有该桌。签发、个人领取、网页兑换都走既有接口。
export function teams(tables, guildId) {
  const assigned = new Map(tables.map((t, i) => [t, String(70001 + i)]));
  const channels = new Set(assigned.values());
  let request,
    serial = 0;
  const allowed = (id, parent) => channels.has(id) && parent === undefined;
  function attach(entry) {
    return {
      entry,
      async listen(directory) {
        need(!request && directory.features.includes("watch") && directory.games.length === 6);
        request = (args) => entry.request(args, directory);
        return async () => {
          request = undefined;
        };
      },
    };
  }
  async function invoke(t, actorId, op, data = {}) {
    const channelId = assigned.get(t);
    need(
      request &&
        allowed(channelId) &&
        [...t.identities, t.viewer.identities[0]].some((u) => u.id === actorId),
    );
    return request({ guildId, channelId, actorId, op, interactionId: String(++serial), ...data });
  }
  return {
    allowed,
    attach,
    closed() {
      need(!request);
    },
    async create(t) {
      const host = t.identities[0].id;
      const reply = await invoke(t, host, "create", { game: t.game });
      need(
        reply.teamId &&
          reply.team?.hostId === host &&
          reply.capacity === t.count &&
          !reply.team.watchable,
      );
      await t.clients[0].join(locator(reply, t.game));
      const opened = await invoke(t, host, "openWatch", { teamId: reply.teamId, game: t.game });
      need(
        opened.status === "ok" && opened.teamId === reply.teamId && opened.team?.watchable === true,
      );
      return reply.teamId;
    },
    async invite(t, i) {
      const targetId = t.identities[i].id;
      const offered = await invoke(t, t.identities[0].id, "invite", { game: t.game, targetId });
      need(
        offered.status === "invited" &&
          offered.teamId === t.id &&
          offered.members === i &&
          offered.inviteId,
      );
      const joined = await invoke(t, targetId, "join", { inviteId: offered.inviteId });
      need(joined.teamId === t.id && joined.team?.watchable === true && joined.members === i + 1);
      return locator(joined, t.game);
    },
    async ticket(t) {
      const viewer = t.viewer.identities[0].id;
      const list = await invoke(t, viewer, "watchList", { game: t.game });
      need(list.status === "ok" && list.pages === 1 && list.spectating?.length === 1);
      const [row] = list.spectating;
      need(row.teamId === t.id && row.game === t.game && row.count === t.count && row.ref);
      const choice = await invoke(t, viewer, "watch", {
        teamId: t.id,
        game: t.game,
        watchRef: row.ref,
      });
      return locator(choice, t.game);
    },
  };
}

export async function setupWatch(env, plan) {
  const options = capacityArgs(process.argv.slice(2));
  // six.mjs 先核无外网命名空间和输入。该分支绝不用于 development 或 community。
  need(
    process.platform === "linux" &&
      process.env.NODE_ENV === "test" &&
      env.NODE_ENV === "test" &&
      env.AUTH_MODE === "isolated" &&
      process.env.ODYSSEIA_CAPACITY_QA === "isolated" &&
      process.env.ODYSSEIA_PARTY_QA === "temporary" &&
      options?.isolated &&
      process.argv[1] &&
      !relative(process.argv[1], fileURLToPath(new URL("./six.mjs", import.meta.url))),
  );
  const { readConfig, buildServer, connectServices } = await import("@odysseia/server");
  const { createWebOAuth } = await import("@odysseia/auth");
  const { fixturePartyDbConfig } = await import("@odysseia/database/party");
  const { friendEntry } = await import("@odysseia/server/friend-entry");
  const { mountFour } = await import("../free-v2-15/mount-four.mjs");
  const { freePlan, loadFreeEngine } = await import("../free-v2-01/free-private.mjs");
  const { fixtureGuildId: guildId } = await import("../free-v2-01/fixture-four.mjs");
  const d1 = await import("@odysseia/doudizhu");
  const x1 = await import("@odysseia/xiangqi");
  const mj = await import("@odysseia/mahjong");
  const installed = { d1, x1, m1: mj, m2: mj };
  const source = readConfig(env);
  need(
    source.mode === "test" &&
      source.oauth.mode === "isolated" &&
      !source.createAdapter &&
      source.origin === origin &&
      source.host === "127.0.0.1" &&
      source.redis.host === source.host &&
      source.port === 3000,
  );
  const config = Object.freeze({
    ...source,
    oauth: Object.freeze(source.oauth),
    database: Object.freeze(fixturePartyDbConfig(env.LOCAL_PG_PASSWORD)),
    redis: Object.freeze({ ...source.redis, port: 56561 }),
  });
  const key = randomBytes(32);
  const team = teams(plan.tables, guildId);
  const validate = options.watching ? await publicValidator() : undefined;
  const actors = new Set(plan.identities.map((p) => p.id));
  return {
    config,
    watch: { ...team, validate },
    async prepare(issuer) {
      team.closed();
      const services = connectServices(config, "six");
      try {
        need(services.catalog === "six" && services.entryStore && services.auth && services.rooms);
        const entry = friendEntry({
          origin,
          guildId,
          allowed: team.allowed,
          store: services.entryStore,
        });
        services.discord = team.attach(entry);
        if (options.lobby) {
          // 同一合成区域内统计所有本人。只提供区域资格，不提供实际消息投递接口。
          services.discord.web = {
            async visible(actorId, signal) {
              need(actors.has(actorId) && !signal.aborted);
              return [
                { source: { guildId, channelId: "70001" }, name: "容量隔离区", guild: "合成社区" },
              ];
            },
          };
        }
        const bridge = createWebOAuth({
          kind: "fixture",
          key,
          now: Date.now,
          store: services.auth,
          transport: issuer.transport,
          config: {
            loopback: true,
            clientId: config.oauth.clientId,
            appOrigin: origin,
            redirectUri: config.oauth.redirectUri,
            policyVersion: 1,
            rules: [{ guildId, roleIds: ["202"] }],
          },
        });
        await services.check();
        const { app } = await mountFour({
          buildServer,
          config,
          services,
          bridge,
          installed,
          freePlan,
          loadFreeEngine,
          six: true,
        });
        return { app, host: config.host };
      } catch (error) {
        await services.close();
        throw error;
      }
    },
  };
}

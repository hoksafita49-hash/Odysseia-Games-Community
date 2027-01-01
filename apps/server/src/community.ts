import { webPaths } from "@odysseia/core";
import { deployment } from "@odysseia/core/deployment";
import type { AuthAdapter, WebAuthBridge } from "@odysseia/core/server";
import type { Config } from "./config.js";
import { id, validRules } from "./provider.js";
import type { Services } from "./services.js";

export const site = deployment()?.origin ?? "https://games.example.invalid";
export const callback = site + webPaths.callback;
const host = "127.0.0.1";
const port = 3061;
type ProductionCatalog = "six" | "seven";
type Binding = Required<
  Pick<Services, "auth" | "rooms" | "invitations" | "entryStore" | "discord">
> & {
  catalog: ProductionCatalog;
  sessionChecks: Services["sessionChecks"];
  services: Services;
  adapter: WebAuthBridge;
};
const active = new WeakMap<Config, Binding>();
// 只有通过代码准入的宿主才会暂存此冻结对象。复制配置字段不能取得正式库。
const productionSetup = new WeakMap<Config, ProductionCatalog>();
export function consumeProductionSetup(config: Config) {
  const catalog = productionSetup.get(config);
  productionSetup.delete(config);
  return catalog;
}

export function verifyCommunity(
  config: Config,
  services: Services,
  adapter: AuthAdapter | WebAuthBridge | undefined,
) {
  const binding = active.get(config);
  return (
    !!binding &&
    binding.services === services &&
    services.catalog === binding.catalog &&
    binding.entryStore === services.entryStore &&
    binding.auth === services.auth &&
    binding.rooms === services.rooms &&
    binding.invitations === services.invitations &&
    binding.sessionChecks === services.sessionChecks &&
    !!binding.discord &&
    binding.discord === services.discord &&
    binding.adapter === adapter &&
    adapter.kind === "discord"
  );
}

const fields = ["clientSecret", "sessionSecret", "postgresPassword", "redisPassword"] as const;

// 凭据与授权分离。启动器不能选择服务器、登录来源、游戏目录或存储目标。
export function prepareSixFriends(...args: [input: Record<string, unknown>]) {
  return prepareFriends("six", args);
}

function prepareFriends(catalog: ProductionCatalog, args: [input: Record<string, unknown>]) {
  const [input] = args;
  if (
    args.length !== 1 ||
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Reflect.ownKeys(input).length !== fields.length ||
    !fields.every((key) => Object.hasOwn(input, key))
  )
    throw Error("正式服只允许注入四项受保护凭据");
  const { clientSecret, sessionSecret, postgresPassword, redisPassword } = input;
  if (
    typeof clientSecret !== "string" ||
    !clientSecret.trim() ||
    typeof sessionSecret !== "string" ||
    !/^[a-f0-9]{64}$/i.test(sessionSecret) ||
    typeof postgresPassword !== "string" ||
    !/^[a-f0-9]{48}$/i.test(postgresPassword) ||
    typeof redisPassword !== "string" ||
    !/^[a-f0-9]{48}$/i.test(redisPassword) ||
    postgresPassword === redisPassword
  )
    throw Error("正式服受保护凭据不完整");

  let used = false;
  return async function prepare() {
    if (used) throw Error("正式启动参数已使用");
    used = true;
    const { privatePolicy, discordSocket } = await import("@odysseia/bot/authorization");
    const policy = privatePolicy();
    const { guildId, applicationId: clientId, rules, policyVersion, areas, entryRevision } = policy;
    if (
      "environment" in policy ||
      policy.origin !== site ||
      !id(clientId) ||
      clientId.length < 17 ||
      !Number.isSafeInteger(policyVersion) ||
      policyVersion < 1 ||
      !validRules(rules) ||
      rules.length !== 1 ||
      rules[0]?.guildId !== guildId ||
      typeof areas?.allowed !== "function" ||
      typeof policy.tableAllowed?.gamesFor !== "function" ||
      typeof entryRevision !== "function"
    )
      throw Error("正式服来源或准入范围不符");
    const socket = discordSocket();
    const { partyDbConfig } = await import("@odysseia/database/party");
    const config: Config = Object.freeze({
      mode: "community",
      oauth: Object.freeze({
        clientId,
        redirectUri: callback,
        mode: "discord-production" as const,
      }),
      host,
      port,
      origin: site,
      database: Object.freeze(partyDbConfig(postgresPassword)),
      redis: Object.freeze({ host, port: 56581, password: redisPassword }),
    });
    const { createCommunityOAuth } = await import("@odysseia/auth");
    const { connectServices } = await import("./services.js");
    const { buildSixServer, buildProductionSevenServer } = await import("./four.js");
    const { friendEntry } = await import("./friend-entry.js");
    const { listenDiscord } = await import("./discord-socket.js");
    const { webAreaPort } = await import("./web-area-port.js");
    productionSetup.set(config, catalog);
    const services = connectServices(config, catalog);
    try {
      const { auth, rooms, invitations, entryStore, sessionChecks } = services;
      if (
        services.catalog !== catalog ||
        !auth ||
        !rooms ||
        !invitations ||
        !entryStore ||
        services.discord
      )
        throw Error("正式存储或入口目录不符");
      const entry = friendEntry({
        catalog,
        store: entryStore,
        origin: site,
        guildId,
        allowed: areas.allowed,
        tableGamesFor: policy.tableAllowed.gamesFor,
        entryRevision,
      });
      const discord = Object.freeze<NonNullable<Services["discord"]>>({
        entry,
        web: webAreaPort(guildId),
        listen: (directory) => listenDiscord(socket, entry, directory),
      });
      services.discord = discord;
      const adapter = createCommunityOAuth({
        kind: "discord",
        store: auth,
        key: Buffer.from(sessionSecret, "hex"),
        clientSecret,
        config: { clientId, redirectUri: callback, appOrigin: site, policyVersion, rules },
      });
      active.set(config, {
        catalog,
        services,
        adapter,
        auth,
        rooms,
        invitations,
        entryStore,
        sessionChecks,
        discord,
      });
      const build = catalog === "seven" ? buildProductionSevenServer : buildSixServer;
      const { app } = await build(config, services, adapter);
      return { app, host, port };
    } catch (error) {
      await services.close();
      throw error;
    } finally {
      active.delete(config);
    }
  };
}

// stopIngress 必须先停止并排空外层转发，失败时仍回收应用但拒绝确认正常停机。
type Startup = [secrets: Record<string, unknown>, stopIngress: () => Promise<void>];

export function startSixFriends(...args: Startup) {
  return start("six", args);
}

// 只给配套 008 发行入口。请求、凭据和环境变量均不能改变目录。
export function startSevenFriends(...args: Startup) {
  return start("seven", args);
}

async function start(catalog: ProductionCatalog, args: Startup) {
  const [secrets, stopIngress] = args;
  if (args.length !== 2 || typeof stopIngress !== "function")
    throw Error("正式服只允许注入受保护凭据和停流回调");
  const prepare = prepareFriends(catalog, [secrets]);
  const { app } = await prepare().catch(() => {
    throw Error("正式装配失败，请核对专库与认证");
  });
  try {
    if (app.server.listening) throw Error("正式服务已监听");
    await app.ready();
    await app.listen({ host, port });
    const bound = app.server.address();
    if (!bound || typeof bound === "string" || bound.address !== host || bound.port !== port)
      throw Error("正式监听地址不符");
  } catch {
    try {
      await app.close();
    } catch {
      throw Error("正式启动失败，回收或停点未确认");
    }
    throw Error("正式就绪或监听失败");
  }

  let stopping: Promise<void> | undefined;
  async function shutdown() {
    let failed = false;
    try {
      await stopIngress();
    } catch {
      failed = true;
    }
    try {
      // preClose 负责停止接令、排空房间并落停点，onClose 负责释放专库连接。
      await app.close();
      if (app.server.listening) throw Error("监听尚未停止");
    } catch {
      throw Error("正式停点或服务回收未确认");
    }
    if (failed) throw Error("正式服务已关闭，外层停流未确认");
  }
  return Object.freeze({
    host,
    port,
    stop: () => (stopping ??= Promise.resolve().then(shutdown)),
  });
}

import type { AuthAdapter, WebAuthBridge } from "@odysseia/core/server";
import { verifyCommunity } from "./community.js";
import type { Config } from "./config.js";
import type { FreeFactory } from "./realtime.js";
import type { Services } from "./services.js";

const presets = {
  d1: { count: 3, ruleVersion: "D1-R0.3", options: { mode: "free", clock: "standard" } },
  x1: { count: 2, ruleVersion: "X1", options: { clock: "standard" } },
  m1: { count: 4, ruleVersion: "M1-R0.3", options: { mode: "free", timing: "standard" } },
  m2: { count: 4, ruleVersion: "M2-R0.3", options: { mode: "free", timing: "standard" } },
} as const;

function freePlan(game: keyof typeof presets) {
  const { count, ruleVersion, options } = presets[game];
  return Object.freeze({
    game,
    count,
    ruleVersion,
    input: (gameId: string) => Object.freeze({ gameId, ruleVersion, ...options }),
  });
}

type Catalog = NonNullable<Services["catalog"]>;
async function installedFactory(catalog: Catalog) {
  const { assembleFour, assembleSix, assembleSeven } = await import("../four/assembly.mjs");
  const d1 = await import("@odysseia/doudizhu");
  const x1 = await import("@odysseia/xiangqi");
  const mj = await import("@odysseia/mahjong");
  const engines = {
    d1: d1.doudizhuEngine,
    x1: x1.xiangqi,
    m1: mj.standardEngine,
    m2: mj.sichuanEngine,
  };
  const assemble =
    catalog === "seven" ? assembleSeven : catalog === "six" ? assembleSix : assembleFour;
  const { factory } = await assemble({
    installed: { d1, x1, m1: mj, m2: mj },
    freePlan,
    loadFreeEngine: (game) => engines[game],
  });
  return factory;
}

type Binding = { config: Config; services: Services; adapter: WebAuthBridge };
const pending = new WeakMap<FreeFactory, Binding>();
// 房间服务只向一个宿主交付。进程间的独占仍由外层在打开专库之前取得。
const delivered = new WeakSet<Services>();

// 只在本次同步装配栈内消费一次。外部构造同形函数或转交其他实例均无效。
export function consumeFourBinding(
  factory: FreeFactory,
  config: Config,
  services: Services,
  adapter: AuthAdapter | undefined,
): boolean {
  const binding = pending.get(factory);
  if (!binding) return false;
  pending.delete(factory);
  return binding.config === config && binding.services === services && binding.adapter === adapter;
}

function verify(
  { config, services, adapter }: Binding,
  catalog: Catalog,
  temporary?: () => boolean,
) {
  if (catalog !== (services.catalog ?? "four")) throw Error("玩法目录与存储版本不匹配");
  if (catalog === "seven") {
    if (temporary) {
      if (!temporary()) throw Error("七款服务与隔离身份绑定不符");
    } else if (
      config.mode !== "community" ||
      config.oauth.mode !== "discord-production" ||
      !verifyCommunity(config, services, adapter)
    ) {
      throw Error("七款服务与正式身份绑定不符");
    }
    return;
  }
  const six = catalog === "six";
  if (config.mode === "community" || config.oauth.mode === "discord-production") {
    if (!six || !verifyCommunity(config, services, adapter)) throw Error("正式服务与身份绑定不符");
    return;
  }
  const local = "127.0.0.1";
  if (
    services.discord ||
    !Object.isFrozen(config) ||
    !Object.isFrozen(config.database) ||
    !Object.isFrozen(config.redis) ||
    !Object.isFrozen(config.oauth) ||
    config.mode !== "development" ||
    config.host !== local ||
    config.port !== 3000 ||
    config.origin !== "http://127.0.0.1:5173" ||
    config.oauth.mode !== "discord-test" ||
    config.oauth.redirectUri !== "http://127.0.0.1:3000/api/v1/auth/discord/callback" ||
    config.database.host !== local ||
    config.database.port !== (six ? 55561 : 55531) ||
    config.database.database !== (six ? "odysseia_party_test" : "odysseia_y005_9bbb7b2e") ||
    config.redis.host !== local ||
    config.redis.port !== (six ? 56561 : 56531) ||
    typeof config.createAdapter !== "function" ||
    !services.rooms ||
    !services.auth ||
    !services.invitations ||
    adapter.kind !== "discord" ||
    !["begin", "finish", "complete", "session", "inspect", "logout", "originalSeat"].every(
      (name) => typeof Reflect.get(adapter, name) === "function",
    )
  )
    throw Error("免费房入口需要同进程核验后的本机专库、服务和认证桥");
}

// 外层负责专库归属、独占、调用真实认证桥和失败回收。此处不读环境、不监听。
type Inputs = [config: Config, services: Services, adapter: WebAuthBridge];

export function buildFourServer(...args: Inputs) {
  return build("four", args);
}

export function buildSixServer(...args: Inputs) {
  return build("six", args);
}

// 正式 008 宿主不依赖任何测试控制器。
export function buildProductionSevenServer(...args: Inputs) {
  return build("seven", args);
}

// 仅允许 seven.ts 内部持有的临时绑定。旧服启动无须加载测试模块或新引擎。
export async function buildSevenServer(...args: Inputs) {
  const { verifyLocalSeven } = await import("./seven.js");
  return build("seven", args, () => verifyLocalSeven(...args));
}

async function build(catalog: Catalog, args: Inputs, temporary?: () => boolean) {
  if (args.length !== 3) throw Error("免费房入口不接受额外装配参数");
  const [config, services, adapter] = args;
  const binding = { config, services, adapter };
  verify(binding, catalog, temporary);
  if (delivered.has(services)) throw Error("房间服务已分配给其他宿主");
  delivered.add(services);
  try {
    return await assemble(binding, catalog, temporary);
  } catch (error) {
    delivered.delete(services);
    throw error;
  }
}

async function assemble(binding: Binding, catalog: Catalog, temporary?: () => boolean) {
  const { config, services, adapter } = binding;
  const { buildServer } = await import("./index.js");
  const factory = await installedFactory(catalog);
  await services.check();
  verify(binding, catalog, temporary);
  pending.set(factory, binding);
  try {
    // Fastify 实例可以被 await。先交接句柄，调用方持锁显式 ready，恢复失败也能 close。
    // 正式运行器将 stdout 换成隔离流。显式交给日志库，避免它直接往协议管道 fd 1 写入。
    const stream = config.mode === "community" ? process.stdout : undefined;
    return { app: buildServer(config, services, adapter, stream, undefined, factory) };
  } finally {
    pending.delete(factory);
  }
}

import { readConfig } from "./config.js";
import { buildSixServer } from "./four.js";
import { connectServices } from "./services.js";

/** 仅供独占本机六款专库的宿主。沿用现有测试应用登录配置，不切换社区入口。 */
export function localSixConfig(env: NodeJS.ProcessEnv) {
  const source = readConfig(env);
  if (source.mode !== "development" || !source.createAdapter || source.port !== 3000)
    throw Error("六款本机入口需要本机测试应用配置");
  return Object.freeze({
    ...source,
    createAdapter: source.createAdapter,
    oauth: Object.freeze(source.oauth),
    database: Object.freeze({ ...source.database, database: "odysseia_party_test", port: 55561 }),
    redis: Object.freeze({ ...source.redis, port: 56561 }),
  });
}

/** 先确认数据库、缓存和席位迁移。交接后由宿主负责 ready、监听和关闭。 */
export async function prepareLocalSix(env: NodeJS.ProcessEnv) {
  const config = localSixConfig(env);
  const services = connectServices(config, "six");
  try {
    const adapter = await config.createAdapter(services.auth);
    const { app } = await buildSixServer(config, services, adapter);
    return { app, host: config.host, port: config.port };
  } catch (error) {
    await services.close();
    throw error;
  }
}

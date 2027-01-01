import { dbConfig } from "@odysseia/database";
import { testApplication } from "./provider.js";

export const redirectUri = "http://127.0.0.1:3000/api/v1/auth/discord/callback";
export interface Config {
  createAdapter?: ReturnType<typeof testApplication>;
  oauth: {
    clientId: string;
    redirectUri: string;
    mode: "isolated" | "discord-test" | "discord-production";
  };
  mode: "development" | "test" | "community";
  host: string;
  port: number;
  origin: string;
  database: ReturnType<typeof dbConfig>;
  redis: { host: string; port: number; password: string };
}

export function readConfig(env: NodeJS.ProcessEnv): Config {
  const mode = env.NODE_ENV;
  if (mode !== "development" && mode !== "test") throw Error("本批服务仅允许本地开发和隔离测试");
  const port = env.PORT ?? "3000";
  const host = env.HOST ?? "127.0.0.1";
  const origin = env.APP_ORIGIN ?? "http://127.0.0.1:5173";
  if (
    !/^[1-9]\d{0,4}$/.test(port) ||
    Number(port) > 65535 ||
    host !== "127.0.0.1" ||
    origin !== "http://127.0.0.1:5173"
  ) {
    throw Error("请核对本地服务地址和端口");
  }
  if (
    env.DISCORD_BOT_TOKEN ||
    env.BOT_TOKEN ||
    env.REDIS_URL ||
    (env.DISCORD_REDIRECT_URI && env.DISCORD_REDIRECT_URI !== redirectUri)
  )
    throw Error("服务不允许外部凭据或其他回调");
  const authMode = env.AUTH_MODE ?? "isolated";
  if (authMode === "discord-test") {
    if (mode !== "development" || port !== "3000" || env.DISCORD_REDIRECT_URI !== redirectUri)
      throw Error("独立测试应用配置不完整或与隔离模式冲突");
  } else if (
    authMode !== "isolated" ||
    env.DISCORD_CLIENT_SECRET ||
    env.DISCORD_CLIENT_ID ||
    env.DEVELOPER_DISCORD_ID ||
    env.AUTH_POLICY_VERSION ||
    env.DISCORD_GUILD_RULES ||
    env.SESSION_SECRET
  ) {
    throw Error("隔离服务禁止使用外部凭据");
  }
  const testPort = env.LOCAL_TEST_REDIS_PORT ?? "56380";
  if (mode === "test" && !["56380", "56501", "56511"].includes(testPort))
    throw Error("请核对缓存测试端口");
  const password = env.LOCAL_REDIS_PASSWORD;
  if (!password || !/^[a-f0-9]{48}$/i.test(password)) throw Error("请核对本地缓存配置");
  return {
    mode,
    ...(authMode === "discord-test"
      ? { createAdapter: testApplication(env, origin, redirectUri) }
      : {}),
    oauth: { mode: authMode, clientId: env.DISCORD_CLIENT_ID || "100000000000000001", redirectUri },
    host,
    port: Number(port),
    origin,
    database: dbConfig(env),
    redis: { host: "127.0.0.1", port: mode === "test" ? Number(testPort) : 56379, password },
  };
}

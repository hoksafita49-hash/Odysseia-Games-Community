import type { AuthStore, WebAuthBridge } from "@odysseia/core/server";

type Rules = Array<{ guildId: string; roleIds: string[] }>;
export function id(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[1-9]\d{0,19}$/.test(value) &&
    BigInt(value) <= 18446744073709551615n
  );
}
export function validRules(input: unknown): input is Rules {
  return (
    Array.isArray(input) &&
    input.length > 0 &&
    input.every(
      (v: unknown) =>
        typeof v === "object" &&
        v !== null &&
        "guildId" in v &&
        id(v.guildId) &&
        "roleIds" in v &&
        Array.isArray(v.roleIds) &&
        v.roleIds.length > 0 &&
        v.roleIds.every(id) &&
        Object.keys(v).length === 2,
    )
  );
}
interface Options {
  kind: "discord";
  key: Uint8Array;
  store: AuthStore;
  clientSecret: string;
  config: {
    clientId: string;
    redirectUri: string;
    appOrigin: string;
    loopback: true;
    rules: Rules;
    policyVersion: number;
    developerId?: string;
  };
}
function isBridge(value: unknown): value is WebAuthBridge {
  if (!value || typeof value !== "object" || !("kind" in value) || value.kind !== "discord")
    return false;
  return ["begin", "finish", "session", "complete", "inspect", "logout"].every(
    (key) => typeof Reflect.get(value, key) === "function",
  );
}

// 隔离启动按需加载认证实现。
// 配置必须从服务端进程读取。只保留构造闭包，禁止将密钥放入可序列化的配置对象。
export function testApplication(env: NodeJS.ProcessEnv, appOrigin: string, redirectUri: string) {
  const {
    DISCORD_CLIENT_ID: clientId,
    DISCORD_CLIENT_SECRET: clientSecret,
    DEVELOPER_DISCORD_ID: developerId,
    SESSION_SECRET: secret,
  } = env;
  const policyVersion = Number(env.AUTH_POLICY_VERSION);
  let rules: unknown;
  try {
    rules = JSON.parse(env.DISCORD_GUILD_RULES ?? "null");
  } catch {
    throw Error("服务器和身份组配置无效");
  }
  if (
    env.NODE_ENV !== "development" ||
    env.AUTH_MODE !== "discord-test" ||
    !id(clientId) ||
    clientId.length < 17 ||
    !clientSecret?.trim() ||
    !secret ||
    !/^[0-9a-f]{64}$/i.test(secret) ||
    !validRules(rules) ||
    !Number.isSafeInteger(policyVersion) ||
    policyVersion < 1 ||
    (developerId && !id(developerId))
  )
    throw Error("独立应用配置不完整");
  const config: Options["config"] = {
    clientId,
    redirectUri,
    appOrigin,
    loopback: true,
    rules,
    policyVersion,
    ...(developerId ? { developerId } : {}),
  };
  return async (store: AuthStore | undefined) => {
    if (!store) throw Error("缺少认证存储");
    const moduleId: string = "@odysseia/auth";
    const provider: unknown = await import(moduleId);
    if (
      !provider ||
      typeof provider !== "object" ||
      !("createWebOAuth" in provider) ||
      typeof provider.createWebOAuth !== "function"
    )
      throw Error("认证模块未接入");
    const options: Options = {
      kind: "discord",
      clientSecret,
      key: Buffer.from(secret, "hex"),
      config,
      store,
    };
    const adapter: unknown = provider.createWebOAuth(options);
    if (!isBridge(adapter)) throw Error("认证桥接不匹配");
    return adapter;
  };
}

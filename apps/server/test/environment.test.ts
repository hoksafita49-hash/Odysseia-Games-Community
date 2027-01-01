import type { WebAuthBridge } from "@odysseia/core/server";
import { beforeEach, expect, it, vi } from "vitest";
import { startSevenFriends, startSixFriends, verifyCommunity } from "../src/community.js";
import type { Config } from "../src/config.js";
import { connectServices, type Services } from "../src/services.js";

const f = vi.hoisted(() => {
  const production = "https://games.example.invalid";
  return {
    production,
    policy: vi.fn(),
    socket: vi.fn(),
    pool: vi.fn(),
    client: vi.fn(),
    oauth: vi.fn(),
    listen: vi.fn(),
    schema: vi.fn(),
    seven: vi.fn(),
    catalog: "six" as "six" | "seven",
    entry: vi.fn(),
    rooms: vi.fn(),
    wrongDb: false,
    services: [] as Services[],
    redis: new Map<string, string>(),
  };
});
vi.mock("@odysseia/bot/authorization", () => ({
  privatePolicy: f.policy,
  discordSocket: f.socket,
}));
vi.mock("@odysseia/auth", () => ({ createCommunityOAuth: f.oauth }));
vi.mock("@odysseia/database", () => ({
  openPool: f.pool,
  createAuthStore: () => ({}),
  purgeExpiredAuth: async () => {},
}));
vi.mock("@odysseia/database/rooms", () => ({ roomJournal: f.rooms }));
vi.mock("@odysseia/database/party", async (load) => ({
  ...(await load<typeof import("@odysseia/database/party")>()),
  checkPartySchema: f.schema,
  checkProductionSevenSchema: f.seven,
}));
vi.mock("@redis/client", () => ({ createClient: f.client }));
vi.mock("../src/friend-entry.js", () => ({ friendEntry: f.entry }));
vi.mock("../src/discord-socket.js", () => ({ listenDiscord: vi.fn() }));
const web = vi.hoisted(() => vi.fn(() => ({})));
vi.mock("../src/web-area-port.js", () => ({ webAreaPort: web }));
vi.mock("../src/index.js", () => ({
  buildServer(config: Config, services: Services, adapter: WebAuthBridge) {
    expect(verifyCommunity(config, services, adapter)).toBe(true);
    expect(services.catalog).toBe(f.catalog);
    expect(() => connectServices(config, "seven")).toThrow("临时");
    expect(services).not.toHaveProperty("environment");
    expect(() => connectServices(config, "six")).toThrow("存储");
    f.services.push(services);
    return {
      ready: async () => {},
      listen: f.listen,
      close: services.close,
      server: { listening: false, address: () => ({ address: config.host, port: config.port }) },
    };
  },
}));

const secrets = {
  clientSecret: "synthetic",
  sessionSecret: "a".repeat(64),
  postgresPassword: "b".repeat(48),
  redisPassword: "c".repeat(48),
};
const stop = async () => {};
function policy() {
  const guildId = "222";
  return {
    origin: f.production,
    applicationId: "1".repeat(18),
    guildId,
    policyVersion: 1,
    rules: [{ guildId, roleIds: ["77"] }],
    areas: { allowed: () => false },
    entryRevision: () => "normal",
    tableAllowed: { gamesFor: () => ["x1", "d1", "m1", "m2", "fuse", "fog"] },
  };
}
beforeEach(() => {
  vi.clearAllMocks();
  f.services.length = 0;
  f.redis.clear();
  f.wrongDb = false;
  f.catalog = "six";
  f.policy.mockImplementation(policy);
  f.socket.mockReturnValue("合成进程通道");
  f.entry.mockReturnValue({});
  f.oauth.mockImplementation(() => ({ kind: "discord" }));
  f.rooms.mockImplementation(() => ({}));
  f.pool.mockImplementation((options) => ({ options, end: async () => {} }));
  // 真实 partyDbConfig 的逐连接校验只接收合成查询行。
  f.schema.mockImplementation(async ({ options }) =>
    options.onConnect({
      query: async () => ({
        rows: [
          {
            database: f.wrongDb ? "odysseia_party_test" : options.database,
            username: "odysseia",
            login: "odysseia",
            schema: "public",
            version: 180000,
          },
        ],
      }),
    }),
  );
  // 沿用正式服务的短期键，不向其他键空间回退。
  f.client.mockImplementation(() => ({
    on() {},
    isOpen: false,
    isReady: true,
    connect: async () => {},
    ping: async () => "PONG",
    set(key: string, value: string) {
      f.redis.set(key, value);
      return "OK";
    },
    get: (key: string) => f.redis.get(key) ?? null,
    getDel(key: string) {
      const value = f.redis.get(key);
      f.redis.delete(key);
      return value ?? null;
    },
  }));
});

it("环境参数、非四项输入或缺少停流回调时，不读取授权或连接服务", async () => {
  await expect(startSixFriends({ ...secrets, environment: "production" }, stop)).rejects.toThrow();
  for (const invalid of [undefined, null, "trial", "production", { environment: "production" }]) {
    await expect(Reflect.apply(startSixFriends, null, [secrets, stop, invalid])).rejects.toThrow();
  }
  await expect(Reflect.apply(startSixFriends, null, [secrets])).rejects.toThrow();
  await expect(startSixFriends({ ...secrets, sessionSecret: "" }, stop)).rejects.toThrow();
  for (const fn of [f.policy, f.socket, f.pool, f.client, f.oauth, f.listen])
    expect(fn).not.toHaveBeenCalled();
});

it("直接构造相同的正式地址不能替代一次性宿主装配", () => {
  const config: Config = {
    mode: "community",
    host: "127.0.0.1",
    port: 3061,
    origin: f.production,
    oauth: {
      clientId: "1".repeat(18),
      mode: "discord-production",
      redirectUri: `${f.production}/api/v1/auth/discord/callback`,
    },
    database: { host: "127.0.0.1", port: 55581, database: "odysseia_production" },
    redis: { host: "127.0.0.1", port: 56581, password: secrets.redisPassword },
  };
  expect(() => connectServices(config, "six")).toThrow("存储");
  expect(() => connectServices({ ...config, mode: "development" }, "six")).toThrow("存储");
  expect(f.pool).not.toHaveBeenCalled();
  expect(f.client).not.toHaveBeenCalled();
});

it("拒绝其他来源、跨服角色拼接、失效身份和旧授权结构", async () => {
  for (const change of [
    { environment: "trial" },
    { origin: "https://other.invalid" },
    { origin: undefined },
    { origin: `${f.production}/` },
    { guildId: "111" },
    { policyVersion: 0 },
    { applicationId: "x" },
    { areas: {} },
    { entryRevision: undefined },
    { tableAllowed: undefined },
    { rules: [...policy().rules, { guildId: "111", roleIds: ["77"] }] },
  ]) {
    f.policy.mockReturnValueOnce({ ...policy(), ...change });
    await expect(startSixFriends(secrets, stop)).rejects.toThrow();
  }
  expect(f.pool).not.toHaveBeenCalled();
  expect(f.listen).not.toHaveBeenCalled();
});

it("实际连接拒绝临时库时不监听", async () => {
  f.wrongDb = true;
  await expect(startSixFriends(secrets, stop)).rejects.toThrow("装配失败");
  expect(f.schema).toHaveBeenCalledWith(f.pool.mock.results[0]?.value);
  expect(f.listen).not.toHaveBeenCalled();
});

it("正式六款使用唯一代码授权、固定回调和存储，保留已签发的正式短期键", async () => {
  f.redis.set("invite:x", "其他");
  f.redis.set("friend:x", "其他");
  const handle = await startSixFriends(secrets, stop);
  try {
    const { origin, rules, guildId } = policy();
    expect(f.policy.mock.calls).toEqual([[]]);
    expect(f.socket.mock.calls).toEqual([[]]);
    expect(web.mock.calls).toEqual([[guildId]]);
    expect(f.entry).toHaveBeenCalledWith(expect.objectContaining({ origin, guildId }));
    expect(f.listen).toHaveBeenCalledWith({ host: "127.0.0.1", port: 3061 });
    expect(f.pool.mock.calls[0]?.[0]).toMatchObject({
      host: "127.0.0.1",
      port: 55581,
      database: "odysseia_production",
    });
    expect(f.client.mock.calls[0]?.[0].socket).toMatchObject({ host: "127.0.0.1", port: 56581 });
    expect(f.oauth.mock.calls[0]?.[0].config).toMatchObject({
      appOrigin: origin,
      redirectUri: `${origin}/api/v1/auth/discord/callback`,
      rules,
    });
    const db = f.pool.mock.results[0]?.value;
    expect(f.rooms).toHaveBeenCalledWith(db);
    expect(f.schema).toHaveBeenCalledWith(db);
    const current = f.services[0];
    if (!current?.invitations || !current.entryStore) throw Error("缺少邀请存储");
    expect(await current.invitations.lookup("x")).toBeNull();
    expect(await current.entryStore.read("x")).toBeNull();
    await current.invitations.save("x", "新建");
    await current.entryStore.put("x", "新建", 60);
    expect(f.redis.get("production:invite:x")).toBe("新建");
    expect(f.redis.get("production:friend:x")).toBe("新建");
    expect(await current.invitations.consume("x")).toBe("新建");
    expect(await current.entryStore.consume("x")).toBe("新建");
    expect(f.redis.get("invite:x")).toBe("其他");
    expect(f.redis.get("friend:x")).toBe("其他");
  } finally {
    await handle.stop();
  }
});

it("七款独立装配只读核验 008，沿用相同授权、回调和存储", async () => {
  f.catalog = "seven";
  const handle = await startSevenFriends(secrets, stop);
  try {
    const db = f.pool.mock.results[0]?.value;
    const { origin, rules, guildId } = policy();
    expect(f.seven).toHaveBeenCalledWith(db);
    expect(f.schema).not.toHaveBeenCalled();
    expect(f.rooms).toHaveBeenCalledWith(db, "seven");
    expect(f.pool.mock.calls[0]?.[0]).toMatchObject({
      database: "odysseia_production",
      port: 55581,
    });
    expect(f.entry).toHaveBeenCalledWith(
      expect.objectContaining({ catalog: "seven", guildId, origin }),
    );
    expect(f.oauth.mock.calls[0]?.[0].config).toMatchObject({
      appOrigin: origin,
      redirectUri: `${origin}/api/v1/auth/discord/callback`,
      rules,
    });
    expect(f.listen).toHaveBeenCalledWith({ host: "127.0.0.1", port: 3061 });
  } finally {
    await handle.stop();
  }
});

it("七款拒绝在输入中选择目录，未完成 008 时不启动服务", async () => {
  await expect(startSevenFriends({ ...secrets, catalog: "seven" }, stop)).rejects.toThrow();
  expect(f.pool).not.toHaveBeenCalled();
  f.seven.mockRejectedValueOnce(Error("缺少 008"));
  await expect(startSevenFriends(secrets, stop)).rejects.toThrow("装配失败");
  expect(f.seven).toHaveBeenCalledOnce();
  expect(f.schema).not.toHaveBeenCalled();
  expect(f.listen).not.toHaveBeenCalled();
});

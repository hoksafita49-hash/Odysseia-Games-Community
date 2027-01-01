import { Writable } from "node:stream";
import { webPaths } from "@odysseia/core";
import { expect, it, vi } from "vitest";
import { callback, prepareSixFriends, site } from "../src/community.js";
import { readConfig } from "../src/config.js";
import { sessionChecks } from "../src/session-checks.js";

const identity = vi.hoisted(() => ({
  origin: "https://games.example.invalid",
  applicationId: "100000000000000001",
  guildId: "101",
  rules: [{ guildId: "101", roleIds: ["102"] }],
  policyVersion: 1,
  areas: { allowed: () => true },
  entryRevision: () => "normal",
  tableAllowed: { gamesFor: () => ["x1", "d1", "m1", "m2", "fuse", "fog"] },
}));
vi.mock("@odysseia/bot/authorization", () => ({
  privatePolicy: () => identity,
  discordSocket: () => "合成目录",
}));
vi.mock("../src/discord-socket.js", () => ({ listenDiscord: async () => async () => {} }));
vi.mock("../src/web-area-port.js", () => ({ webAreaPort: () => ({ visible: async () => [] }) }));
const close = vi.hoisted(() => vi.fn(async () => {}));
const opened = vi.hoisted(() => vi.fn());
const auth = vi.hoisted(() => vi.fn());
const withNotifications = vi.hoisted(() => vi.fn(() => true));
vi.mock("../src/services.js", () => ({
  InvitationNotSent: class extends Error {},
  connectServices(config: unknown) {
    opened(config);
    return {
      catalog: "six",
      entryStore: {},
      check: async () => {},
      close,
      auth: {},
      sessionChecks: withNotifications() ? sessionChecks() : undefined,
      invitations: {},
      rooms: { load: async () => [] },
    };
  },
}));
vi.mock("@odysseia/auth", () => ({
  createCommunityOAuth(options: { config: unknown }) {
    auth(options.config);
    return {
      kind: "discord",
      finish: async () => ({ decision: { ok: false, code: "CANCELLED" } }),
      logout: async () => {},
    };
  },
}));

const params = {
  clientSecret: "test-only",
  sessionSecret: "c".repeat(64),
  postgresPassword: "a".repeat(48),
  redisPassword: "b".repeat(48),
};

it("正式装配不得改写原本机入口或从外部另选主机、库和开发者", () => {
  expect(() => readConfig({ NODE_ENV: "community" })).toThrow();
  expect(() => readConfig({ NODE_ENV: "development", AUTH_MODE: "discord-production" })).toThrow();
  for (const override of [
    { host: "0.0.0.0" },
    { database: "odysseia_dev" },
    { developerId: "1" },
    { redirectUri: site },
    { privateBetaDiscordIds: ["100000000000000002"] },
    { rules: [] },
    { rules: [{ guildId: "2", roleIds: [] }] },
    { redisPassword: params.postgresPassword },
    { policyVersion: 0 },
  ])
    expect(() => prepareSixFriends({ ...params, ...override })).toThrow();
});

it("正式装配缺少会话失效通知时拒绝就绪，不监听且释放专库连接", async () => {
  close.mockClear();
  withNotifications.mockReturnValueOnce(false);
  const { app } = await prepareSixFriends(params)();
  try {
    await expect(app.ready()).rejects.toThrow("缺少会话失效通知");
    expect(app.server.listening).toBe(false);
  } finally {
    await app.close();
  }
  expect(close).toHaveBeenCalledOnce();
});

it("六款正式服务使用回环专库与代码内身份组，预会话、取消回调和注销均只发安全 Cookie", async () => {
  close.mockClear();
  const input = structuredClone(params);
  const start = prepareSixFriends(input);
  input.redisPassword = "";
  const { app, host, port } = await start();
  try {
    expect([host, port]).toEqual(["127.0.0.1", 3061]);
    expect(opened).toHaveBeenCalledWith(
      expect.objectContaining({
        database: expect.objectContaining({ host, port: 55581, database: "odysseia_production" }),
        redis: expect.objectContaining({ host, port: 56581 }),
      }),
    );
    expect(auth).toHaveBeenCalledWith({
      clientId: identity.applicationId,
      policyVersion: 1,
      rules: identity.rules,
      appOrigin: site,
      redirectUri: callback,
    });
    await expect(start()).rejects.toThrow();
    const bootstrap = (origin: string) =>
      app.inject({
        method: "POST",
        url: webPaths.bootstrap,
        headers: { origin },
      });
    expect((await bootstrap("http://127.0.0.1:5173")).statusCode).toBe(401);
    const pre = await bootstrap(site);
    expect(pre.statusCode).toBe(200);
    const token = pre.cookies[0]?.value;
    if (!token) throw Error("预会话未签发");
    const cookies = { od_pre: token };
    const denied = await app.inject({
      method: "GET",
      cookies,
      url:
        webPaths.callback +
        "?error=access_denied&iss=https%3A%2F%2Fdiscord.com&state=" +
        "s".repeat(43),
    });
    expect(denied.statusCode).toBe(303);
    expect(denied.headers.location).toBe(`${site}/`);
    const out = await app.inject({
      method: "POST",
      url: webPaths.logout,
      cookies,
      headers: { origin: site, "x-csrf-token": pre.json().csrfToken },
    });
    expect(out.statusCode).toBe(200);
    expect(out.cookies).toHaveLength(3);
    expect(denied.cookies[0]?.name).toBe("od_notice");
    for (const c of [...pre.cookies, ...denied.cookies, ...out.cookies]) {
      expect(c).toMatchObject({ path: "/", secure: true, httpOnly: true });
      expect(String(c.sameSite).toLowerCase()).toBe("lax");
      expect(c.domain).toBeUndefined();
    }
    expect(app.server.listening).toBe(false);
  } finally {
    await app.close();
  }
  expect(close).toHaveBeenCalledOnce();
});

it("正式服务将日志写入运行器隔离流，不污染 READY 协议", async () => {
  let marker = false;
  const sink = new Writable({
    write(chunk, _encoding, done) {
      if (String(chunk).includes("probe-community-log")) marker = true;
      done();
    },
  });
  const previous = Object.getOwnPropertyDescriptor(process, "stdout");
  if (!previous) throw Error("缺少标准输出");
  const start = prepareSixFriends(params);
  async function isolated(descriptor: PropertyDescriptor) {
    Object.defineProperty(process, "stdout", { configurable: true, value: sink });
    try {
      return await start();
    } finally {
      Object.defineProperty(process, "stdout", descriptor);
    }
  }
  try {
    const { app } = await isolated(previous);
    try {
      await app.ready();
      app.log.info("probe-community-log");
      expect(marker).toBe(true);
      expect(app.server.listening).toBe(false);
    } finally {
      await app.close();
    }
  } finally {
    sink.end();
  }
});

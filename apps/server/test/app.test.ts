import { createServer, type Socket } from "node:net";
import { Writable } from "node:stream";
import type { AuthAdapter } from "@odysseia/core/server";
import { expect, it } from "vitest";
import { buildServer, readConfig } from "../src/index.js";
import { connectServices } from "../src/services.js";

const env = {
  NODE_ENV: "test",
  LOCAL_PG_PASSWORD: "a".repeat(48),
  LOCAL_REDIS_PASSWORD: "b".repeat(48),
};
const adapter: AuthAdapter = {
  kind: "fixture",
  async session() {
    return {
      ok: true,
      identity: {
        discordId: "9007199254740993",
        displayName: "测试用户",
        avatarUrl: null,
        guildId: "100",
        roleIds: ["300"],
        policyVersion: 1,
      },
      target: "invite",
    };
  },
};
const healthy = { async check() {}, async close() {} };

it("只在测试环境接受替身，拒绝错误环境、非本地来源和端口", async () => {
  for (const patch of [
    { NODE_ENV: "staging" },
    { NODE_ENV: "production" },
    { PORT: "8x" },
    { HOST: "0.0.0.0" },
    { APP_ORIGIN: "https://outside.invalid" },
    { LOCAL_REDIS_PASSWORD: "" },
    { DISCORD_CLIENT_SECRET: "unexpected" },
  ]) {
    expect(() => readConfig({ ...env, ...patch })).toThrow();
  }
  const config = readConfig({ ...env, NODE_ENV: "development" });
  expect(() => buildServer(config, healthy, adapter)).toThrow();
});

it("对外永不返回外部异常、会话凭据或链接，日志只留白名单字段", async () => {
  let logs = "";
  const stream = new Writable({
    write(chunk, _encoding, done) {
      logs += chunk.toString();
      done();
    },
  });
  const app = buildServer(
    readConfig(env),
    healthy,
    {
      kind: "fixture",
      async session() {
        throw Error("sensitive-detail");
      },
    },
    stream,
  );
  try {
    const response = await app.inject({
      url: "/api/v1/session?state=sensitive-query",
      headers: {
        "x-request-id": "sensitive-id",
        authorization: "sensitive-header",
        cookie: "sensitive-cookie",
      },
    });
    expect(response.statusCode).toBe(503);
    expect(response.json().error.code).toBe("AUTH_UNAVAILABLE");
    expect(response.headers["x-request-id"]).toBe(response.json().requestId);
    expect(response.headers["x-request-id"]).not.toBe("sensitive-id");
    expect(response.headers["cache-control"]).toBe("no-store");
    const missing = await app.inject({ url: "/sensitive-path" });
    expect(missing.statusCode).toBe(404);
    expect(logs).toContain(response.json().requestId);
    expect(logs + response.body + missing.body).not.toContain("sensitive-");
  } finally {
    await app.close();
  }
});

it("无认证适配器时拒绝，隔离身份只返回公开字段", async () => {
  const config = readConfig(env);
  const app = buildServer(config, healthy);
  try {
    expect((await app.inject("/api/v1/session")).statusCode).toBe(401);
  } finally {
    await app.close();
  }
  const testApp = buildServer(config, healthy, adapter);
  try {
    const res = await testApp.inject("/api/v1/session");
    expect(res.json()).toStrictEqual({
      version: 1,
      requestId: expect.any(String),
      ok: true,
      user: { displayName: "测试用户", avatarUrl: null },
      returnTo: "/invite",
    });
  } finally {
    await testApp.close();
  }
});

it("真实端口启动，依赖异常时存活但未就绪，关闭后停止监听", async () => {
  let disposed = false;
  const app = buildServer(readConfig(env), {
    async check() {
      throw Error("private");
    },
    async close() {
      disposed = true;
    },
  });
  const url = await app.listen({ port: 0, host: "127.0.0.1" });
  try {
    expect((await fetch(`${url}/health`)).status).toBe(200);
    const ready = await fetch(`${url}/ready`);
    expect(ready.status).toBe(503);
    expect(await ready.text()).not.toContain("private");
  } finally {
    await app.close();
  }
  expect(app.server.listening).toBe(false);
  expect(disposed).toBe(true);
});

it("异常编码的未知路径也不回显邀请或查询参数", async () => {
  const app = buildServer(readConfig(env), healthy);
  try {
    const response = await app.inject({ url: "/sensitive-invite/%XX?code=sensitive-code" });
    expect(response.body).not.toContain("sensitive-");
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.headers["referrer-policy"]).toBe("no-referrer");
    expect(response.headers["x-request-id"]).toBe(response.json().requestId);
    expect(response.json().error.code).toBe("BAD_REQUEST");
    expect(response.json().requestId).toEqual(expect.any(String));
  } finally {
    await app.close();
  }
});
it("实际存储连接保留目录，供启动和恢复核对四款或六款专库", async () => {
  const config = readConfig(env);
  const four = connectServices(config);
  const six = connectServices(config, "six");
  try {
    expect([four.catalog, six.catalog]).toEqual(["four", "six"]);
  } finally {
    await Promise.all([four.close(), six.close()]);
  }
});
it("缓存仅接受 TCP 而不握手时，就绪探测有界失败并可关闭", async () => {
  let accepted: Socket | undefined;
  const stall = createServer((socket) => {
    accepted = socket;
    socket.resume();
  });
  await new Promise<void>((resolve) => stall.listen(0, "127.0.0.1", resolve));
  const address = stall.address();
  if (!address || typeof address === "string") throw Error("无监听端口");
  const config = readConfig(env);
  config.redis.port = address.port;
  const resources = connectServices(config);
  const app = buildServer(config, resources);
  const request = app.inject("/ready").then((res) => res.statusCode);
  try {
    expect(
      await Promise.race([
        request,
        new Promise((resolve) => setTimeout(() => resolve("未及时返回"), 4000).unref()),
      ]),
    ).toBe(503);
    expect(accepted).toBeDefined();
  } finally {
    accepted?.destroy();
    stall.close();
    await app.close();
  }
}, 8000);

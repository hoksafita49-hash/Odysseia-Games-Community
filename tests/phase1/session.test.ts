import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { Writable } from "node:stream";
import type { AuthAdapter, AuthDecision, DiscordIdentity } from "@odysseia/core/server";
import { test } from "vitest";

// 用对应包的自引用解析公开 exports，禁止直接导入 src。
const server: typeof import("@odysseia/server") = createRequire(
  new URL("../../apps/server/package.json", import.meta.url),
)("@odysseia/server");
const core: typeof import("@odysseia/core/server") = createRequire(
  new URL("../../packages/core/package.json", import.meta.url),
)("@odysseia/core/server");

function isolation() {
  return {
    NODE_ENV: "test",
    LOCAL_PG_PASSWORD: randomBytes(24).toString("hex"),
    LOCAL_REDIS_PASSWORD: randomBytes(24).toString("hex"),
  };
}

const identity: DiscordIdentity = {
  discordId: "9007199254740993",
  guildId: "101",
  roleIds: ["201"],
  policyVersion: 1,
  displayName: "雾港巡航员_测试昵称".repeat(3),
  avatarUrl: null,
};
const success: AuthDecision = { ok: true, identity, target: "invite" };

// 这些是送到 HTTP 层的决定，资格计算另由认证模块的隔离适配器验证。
const refusals = [
  ["CANCELLED", 400, "已取消授权"],
  ["UNAUTHORIZED", 401, "请先登录"],
  ["SESSION_EXPIRED", 401, "登录已失效，请重新登录"],
  ["BANNED", 403, "账号已被封禁"],
  ["ROLE_REQUIRED", 403, "未满足指定服务器的身份组要求"],
  ["RATE_LIMITED", 429, "请求过于频繁，请稍后重试"],
  ["AUTH_UNAVAILABLE", 503, "暂时无法核验资格，请稍后重试"],
] as const;

const services = { async check() {}, async close() {} };
const env = isolation();
const config = server.readConfig(env);
const fixture: AuthAdapter = {
  kind: "fixture",
  async session() {
    return success;
  },
};
const marker = randomBytes(32).toString("base64url");
const samples = Object.fromEntries(
  ["a", "b", "c", "d"].map((id) => [id, `od_session=${id}${marker.slice(1)}`]),
) as Record<"a" | "b" | "c" | "d", string>;

test("隔离环境拒绝外部配置，开发环境禁用替身，测试环境拒绝真实适配器", () => {
  for (const patch of [
    { NODE_ENV: "production" },
    { NODE_ENV: "" },
    { HOST: "0.0.0.0" },
    { APP_ORIGIN: "http://localhost:5173" },
    ...[
      "DATABASE_URL",
      "REDIS_URL",
      "SESSION_SECRET",
      "DISCORD_CLIENT_SECRET",
      "DISCORD_BOT_TOKEN",
    ].map((key) => ({ [key]: marker })),
  ]) {
    assert.throws(() => server.readConfig({ ...env, ...patch }));
  }
  assert.equal(config.database.database, "odysseia_test");
  assert.equal(config.database.host, "127.0.0.1");
  assert.equal(config.redis.host, "127.0.0.1");
  const dev = server.readConfig({ ...env, NODE_ENV: "development" });
  assert.notEqual(dev.redis.port, config.redis.port);
  assert.notEqual(dev.database.port, config.database.port);
  assert.throws(() => server.buildServer(dev, services, fixture));
  assert.throws(() => server.buildServer(config, services, { ...fixture, kind: "discord" }));
});

test("只接收 v1 站内意图，身份、房号、回调和访问证明不得由页面指定", () => {
  for (const destination of ["home", "invite"]) {
    const input = { version: 1, destination };
    assert.deepEqual(core.parseLoginRequest(input), input);
    for (const key of [
      "roleIds",
      "accountId",
      "roomId",
      "seat",
      "returnTo",
      "invitationRef",
      "state",
    ]) {
      assert.equal(core.parseLoginRequest({ ...input, [key]: marker }), null);
    }
  }
  for (const destination of [
    "https://outside.invalid",
    "//outside.invalid",
    "/invite",
    "invite?room=1",
    null,
    {},
  ]) {
    assert.equal(core.parseLoginRequest({ version: 1, destination }), null);
    assert.equal(core.returnPath(destination), "/");
  }
  assert.equal(core.parseLoginRequest({ version: 2, destination: "home" }), null);
});

function probe(adapter?: AuthAdapter) {
  let logs = "";
  const stream = new Writable({
    write(chunk, _enc, done) {
      logs += chunk.toString();
      done();
    },
  });
  const app = server.buildServer(config, services, adapter, stream);
  const ids = new Set<string>();
  async function request(cookie: string, status: number, expected: object) {
    const response = await app.inject({
      url: `/api/v1/session?state=${marker}&code=${marker}`,
      headers: {
        cookie,
        authorization: marker,
        "x-request-id": marker,
        "x-user-id": identity.discordId,
      },
    });
    const id = response.headers["x-request-id"];
    assert.ok(typeof id === "string" && id.length > 0 && id !== marker && !ids.has(id));
    ids.add(id);
    assert.equal(response.statusCode, status);
    assert.equal(response.headers["cache-control"], "no-store");
    assert.equal(response.headers["referrer-policy"], "no-referrer");
    assert.ok(
      !response.body.includes(marker) && !JSON.stringify(response.headers).includes(marker),
    );
    assert.deepEqual(response.json(), { version: 1, requestId: id, ...expected });
  }
  async function close() {
    await app.close();
    assert.ok(
      !logs.includes(marker.slice(1)) &&
        !logs.includes(identity.discordId) &&
        !logs.includes(identity.displayName),
    );
    for (const id of ids) assert.ok(logs.includes(id));
  }
  return { request, close };
}

const unauthorized = {
  ok: false,
  error: { code: "UNAUTHORIZED", status: 401, message: "请先登录" },
};
test("默认拒绝，客户端声明及模拟 Cookie 均不产生身份", async (t) => {
  const api = probe();
  t.onTestFinished(api.close);
  await api.request(`session=${marker}`, 401, unauthorized);
});

for (const [code, status, message] of refusals) {
  test(`会话投影 · ${code} · ${status}`, async (t) => {
    const api = probe({
      kind: "fixture",
      async session() {
        return { ok: false, code };
      },
    });
    t.onTestFinished(api.close);
    await api.request(`session=${marker}`, status, { ok: false, error: { code, status, message } });
  });
}
test("并行本人请求按 Cookie 隔离，异常脱敏，下一请求仍可恢复", async (t) => {
  const other: AuthDecision = {
    ok: true,
    target: "home",
    identity: { ...identity, discordId: "9007199254740992", displayName: "测试乙" },
  };
  const api = probe({
    kind: "fixture",
    async session({ cookie }) {
      const raw = "oauth" in config ? `od_session=${cookie}` : cookie;
      if (raw === samples.a) return success;
      if (raw === samples.b) return other;
      if (raw === samples.c) throw Error(marker);
      return { ok: false, code: "UNAUTHORIZED" };
    },
  });
  t.onTestFinished(api.close);
  const first = () =>
    api.request(samples.a, 200, {
      ok: true,
      user: { displayName: identity.displayName, avatarUrl: null },
      returnTo: "/invite",
    });
  await Promise.all([
    first(),
    api.request(samples.b, 200, {
      ok: true,
      user: { displayName: "测试乙", avatarUrl: null },
      returnTo: "/",
    }),
    api.request(samples.c, 503, {
      ok: false,
      error: { code: "AUTH_UNAVAILABLE", status: 503, message: "暂时无法核验资格，请稍后重试" },
    }),
    api.request(samples.d, 401, unauthorized),
  ]);
  await first();
});

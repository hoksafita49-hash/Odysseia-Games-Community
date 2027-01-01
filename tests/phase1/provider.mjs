import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { Writable } from "node:stream";
import { openPool } from "@odysseia/database";
import { buildServer, connectServices, readConfig } from "@odysseia/server";
import { authorized } from "./issuer.mjs";
import { checkBrowsers } from "./redirect.mjs";

// 仅由恢复脚本在单独子进程执行。连接参数只取已核定的隔离配置。
assert.match(process.env.QA_PROJECT ?? "", /^odysseia-qa11-[a-f0-9]{16}$/);
const test = readConfig(process.env);
assert.ok(test.mode === "test" && test.oauth.mode === "isolated");
assert.ok(
  test.database.database === "odysseia_test" &&
    test.database.host === "127.0.0.1" &&
    test.database.port === 55511 &&
    test.redis.host === "127.0.0.1" &&
    test.redis.port === 56511,
);
const random = () => randomBytes(32).toString("hex");
const secret = random();
const access = random();
const profile = "独立装配验证";
const id = "9007199254740997";
const env = {
  ...process.env,
  NODE_ENV: "development",
  AUTH_MODE: "discord-test",
  PORT: "3000",
  DISCORD_REDIRECT_URI: test.oauth.redirectUri,
  DISCORD_CLIENT_ID: test.oauth.clientId,
  DISCORD_CLIENT_SECRET: secret,
  SESSION_SECRET: random(),
  DISCORD_GUILD_RULES: JSON.stringify([{ guildId: "101", roleIds: ["201"] }]),
  AUTH_POLICY_VERSION: "1",
};
assert.throws(() => readConfig({ ...env, NODE_ENV: "test" }));
assert.throws(() => readConfig({ ...env, AUTH_MODE: "isolated" }));
const config = { ...readConfig(env), database: test.database, redis: test.redis };
const basic = `Basic ${Buffer.from(`${test.oauth.clientId}:${secret}`).toString("base64")}`;
const challenges = new Map();
let exchanges = 0;
function challenge(raw) {
  const params = new URL(raw).searchParams;
  assert.ok(
    params.get("redirect_uri") === test.oauth.redirectUri &&
      params.get("client_id") === test.oauth.clientId,
  );
  assert.equal(params.get("code_challenge_method"), "S256");
  const code = random();
  assert.ok(params.get("state") && params.get("code_challenge"));
  challenges.set(code, params.get("code_challenge"));
  return authorized(params.get("state"), code);
}
// 正式分支捕获 fetch。只提供进程内响应，绝不回退到网络。
globalThis.fetch = async (url, options) => {
  const api = "https://discord.com/api";
  if (url === `${api}/oauth2/token`) {
    const form = new URLSearchParams(options.body);
    const code = form.get("code");
    assert.ok(
      options.headers.Authorization === basic &&
        form.get("redirect_uri") === test.oauth.redirectUri,
    );
    assert.ok(
      challenges.has(code) &&
        createHash("sha256").update(form.get("code_verifier")).digest("base64url") ===
          challenges.get(code),
    );
    challenges.delete(code);
    exchanges++;
    return Response.json({
      access_token: access,
      scope: "identify guilds.members.read",
      expires_in: 7200,
      token_type: "Bearer",
    });
  }
  assert.ok(options.headers.Authorization === `Bearer ${access}`);
  if (url === `${api}/v10/users/@me`) return Response.json({ id, username: profile });
  if (url === `${api}/v10/users/@me/guilds/101/member`) return Response.json({ roles: ["201"] });
  throw Error("未约定的上游请求");
};

process.env.NODE_ENV = "development";
const services = connectServices(config);
const pool = openPool(test.database);
const count = async () =>
  (await pool.query("SELECT id FROM account WHERE discord_id=$1", [id])).rowCount;
let app;
try {
  await services.check();
  assert.equal(await count(), 0);
  const adapter = await config.createAdapter(services.auth);
  assert.equal(adapter.kind, "discord");
  const silent = new Writable({
    write(_chunk, _encoding, done) {
      done();
    },
  });
  app = buildServer(config, services, adapter, silent);
  assert.equal((await app.inject("/ready")).statusCode, 200);
  await checkBrowsers(app, { provider: true, challenge, profile, select: async () => {} });
  assert.equal(exchanges, process.argv.includes("--chromium") ? 1 : 2);
  assert.equal(challenges.size, 0);
  assert.equal(await count(), 1);
  console.log("正式适配器动态装配、模式互斥、独立上游、页面重载、注销和单一账户通过");
} finally {
  if (app) await app.close();
  else await services.close();
  await pool.end();
}

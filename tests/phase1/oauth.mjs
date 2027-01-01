import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { Writable } from "node:stream";
import { createWebOAuth, parseCallback } from "@odysseia/auth";
import { webPaths as path } from "@odysseia/core";
import { openPool } from "@odysseia/database";
import { buildServer, connectServices, readConfig } from "@odysseia/server";
import { authorized as authorizedCallback, cancelled, verifyIssuers } from "./issuer.mjs";
import { checkBrowsers } from "./redirect.mjs";

assert.match(process.env.QA_PROJECT ?? "", /^odysseia-qa11-[a-f0-9]{16}$/);
const config = readConfig(process.env);
assert.ok(
  config.mode === "test" &&
    config.oauth.mode === "isolated" &&
    config.database.port === 55511 &&
    config.redis.port === 56511,
);
const origin = "http://127.0.0.1:5173";
const callback = "http://127.0.0.1:3000/api/v1/auth/discord/callback";
const id = "9007199254740995";
const random = () => randomBytes(32).toString("base64url");
const access = random();
const issuerId = `8${id}`;
const privateValues = [access, id, issuerId];
let issuerProbe = false;
const logs = [];
const stream = new Writable({
  write(chunk, _encoding, done) {
    logs.push(chunk.toString());
    done();
  },
});
const db = openPool(config.database);
const services = connectServices(config);
let mode = "A",
  now = Date.now(),
  exchanges = 0,
  profile = "测试甲";
const challenges = new Map();
let verifierCase = "正确";
let rejectedProofs = 0;

// 唯一的上游是进程内样本。只处理已知端点，不发送网络请求。
async function transport(url, options) {
  const api = "https://discord.com/api";
  if (url === `${api}/oauth2/token`) {
    exchanges++;
    const form = new URLSearchParams(options.body);
    const challenge = challenges.get(form.get("code"));
    const basic = options.headers.Authorization;
    assert.ok(
      basic.startsWith("Basic ") &&
        Buffer.from(basic.slice(6), "base64").toString().startsWith(`${config.oauth.clientId}:`),
    );
    assert.equal(form.get("redirect_uri"), callback);
    assert.equal(form.get("grant_type"), "authorization_code");
    const digest = (value) => createHash("sha256").update(value).digest("base64url");
    assert.ok(challenge && digest(form.get("code_verifier")) === challenge);
    // 在隔离上游边界分别替换和移除验证值。三次独立授权均先确认原始 S256 正确。
    if (verifierCase === "错误") form.set("code_verifier", random());
    if (verifierCase === "缺失") form.delete("code_verifier");
    if (!form.has("code_verifier") || digest(form.get("code_verifier")) !== challenge) {
      rejectedProofs++;
      return Response.json({ error: "invalid_grant" }, { status: 400 });
    }
    if (mode === "限流")
      return new Response(null, { status: 429, headers: { "retry-after": "2" } });
    return Response.json({
      access_token: access,
      scope: "identify guilds.members.read",
      expires_in: 7200,
      token_type: "Bearer",
    });
  }
  if (options.headers.Authorization !== `Bearer ${access}`) throw Error("凭据不匹配");
  if (url === `${api}/v10/users/@me`)
    return Response.json({ id: issuerProbe ? issuerId : id, username: profile });
  if (mode === "不可用") return new Response(null, { status: 503 });
  const guild = ["101", "102"].find((g) => url === `${api}/v10/users/@me/guilds/${g}/member`);
  if (!guild) throw Error("未约定的上游请求");
  const roles = { A: [["201"], []], B: [[], ["202"]], 错组: [["202"], ["201"]], 无组: [[], []] };
  return Response.json({ roles: roles[mode][guild === "101" ? 0 : 1] });
}
const race = process.argv.includes("--race");
const bridge = createWebOAuth({
  kind: "fixture",
  key: randomBytes(32),
  store: services.auth,
  now: () => now,
  transport,
  config: {
    loopback: true,
    clientId: config.oauth.clientId,
    redirectUri: callback,
    appOrigin: origin,
    policyVersion: 1,
    // 隔离授权逐次切换身份组，要求即时复核。双页竞态沿用普通准入。
    ...(race ? {} : { qualificationMaxSeconds: 0 }),
    rules: [
      { guildId: "101", roleIds: ["201"] },
      { guildId: "102", roleIds: ["202"] },
    ],
  },
});
let finishes = 0;
const app = buildServer(
  config,
  services,
  {
    ...bridge,
    finish(input) {
      finishes++;
      return bridge.finish(input);
    },
  },
  stream,
);
function request(url, cookies = {}, headers = {}, payload) {
  return app.inject({
    url,
    method: payload ? "POST" : "GET",
    cookies,
    headers,
    ...(payload ? { payload } : {}),
  });
}
async function bootstrap() {
  const res = await request(path.bootstrap, {}, { origin }, {});
  assert.equal(res.statusCode, 200);
  const pre = res.cookies.find((c) => c.name === "od_pre");
  assert.ok(pre?.httpOnly);
  const csrf = res.json().csrfToken;
  privateValues.push(pre.value, csrf);
  return { cookies: { od_pre: pre.value }, headers: { origin, "x-csrf-token": csrf } };
}
const post = (client, url, body = {}, headers = {}) =>
  request(url, client.cookies, { ...client.headers, ...headers }, body);
const home = { version: 1, destination: "home" };
async function begin(client, invite = false) {
  const headers = {};
  if (invite) {
    const locator = random();
    const ref = (await post(client, path.locate, { version: 1, locator })).json().invitationRef;
    assert.ok(ref && ref !== locator);
    privateValues.push(locator, ref);
    headers["x-invitation-ref"] = ref;
  }
  const response = await post(
    client,
    path.begin,
    invite ? { version: 1, destination: "invite" } : home,
    headers,
  );
  assert.equal(response.statusCode, 200);
  const attempt = challenge(response.json().authorizationUrl);
  return invite ? { ...attempt, invitationRef: headers["x-invitation-ref"] } : attempt;
}
function challenge(raw) {
  const url = new URL(raw);
  assert.equal(url.origin + url.pathname, "https://discord.com/oauth2/authorize");
  const p = url.searchParams;
  assert.ok(p.get("redirect_uri") === callback && p.get("response_type") === "code");
  assert.deepEqual(p.get("scope").split(" ").sort(), ["guilds.members.read", "identify"]);
  assert.equal(p.get("code_challenge_method"), "S256");
  const code = random(),
    state = p.get("state");
  assert.ok(state && p.get("code_challenge"));
  challenges.set(code, p.get("code_challenge"));
  privateValues.push(state, code);
  return authorizedCallback(state, code);
}
const forwarded = {
  host: "outside.invalid",
  forwarded: "host=outside.invalid;proto=https",
  "x-forwarded-host": "outside.invalid",
  "x-forwarded-proto": "https",
};
async function finish(client, params, destination = "/") {
  const res = await request(
    `${path.callback}?${new URLSearchParams(params)}`,
    client.cookies,
    forwarded,
  );
  assert.equal(res.statusCode, 303);
  assert.ok(res.headers.location === origin + destination, "回跳目标不干净或不受信");
  assert.equal(res.headers["cache-control"], "no-store");
  assert.equal(res.headers["referrer-policy"], "no-referrer");
  assert.equal(res.body, "");
  const cookie = res.cookies.find((c) => c.name === "od_session" && c.value);
  if (cookie) {
    assert.ok(
      cookie.httpOnly && cookie.sameSite === "Lax" && cookie.path === "/" && !cookie.domain,
    );
    privateValues.push(cookie.value);
  }
  return {
    session: cookie?.value,
    notice: res.cookies.find((c) => c.name === "od_notice")?.value.split(".")[0],
  };
}
async function deny(client, params, reason, expectedCalls = 1) {
  const start = finishes;
  const result = await finish(client, params);
  assert.equal(finishes - start, expectedCalls);
  assert.ok(!result.session);
  assert.equal(result.notice, reason);
}
const count = async () =>
  Number((await db.query("SELECT count(*) AS n FROM account WHERE discord_id=$1", [id])).rows[0].n);
const session = async (value) => request(path.session, { od_session: value });
async function run() {
  await services.check();
  // 独立身份保证先前的发行方正例不掩盖后续拒绝和 PKCE 的零建户检查。
  issuerProbe = true;
  await verifyIssuers({
    db,
    bootstrap,
    begin,
    finish,
    parseCallback,
    counters: () => ({ finishes, exchanges }),
    read: async (client, cookie) => {
      const res = await request(path.session, {
        ...client.cookies,
        ...(cookie ? { od_session: cookie } : {}),
      });
      if (res.statusCode === 200)
        assert.ok(res.json().ok && res.json().user.displayName === profile);
      return res.statusCode;
    },
  });
  issuerProbe = false;
  const afterIssuers = exchanges;
  const a = await bootstrap(),
    b = await bootstrap();
  assert.equal(
    (await request(path.bootstrap, {}, { origin: "https://outside.invalid" }, {})).statusCode,
    401,
  );
  for (const url of [path.locate, path.begin, path.restore, path.logout]) {
    for (const headers of [
      { origin },
      { ...a.headers, origin: "https://outside.invalid" },
      b.headers,
    ]) {
      assert.equal((await request(url, a.cookies, headers, home)).statusCode, 401);
    }
  }
  assert.equal(
    (await post(a, path.begin, { ...home, returnTo: "https://outside.invalid" })).statusCode,
    400,
  );
  const attempt = await begin(a);
  await deny(b, attempt, "UNAUTHORIZED");
  await deny(a, cancelled(attempt), "CANCELLED");
  await deny(a, attempt, "UNAUTHORIZED");
  const expired = await begin(a);
  now += 301000;
  await deny(a, expired, "UNAUTHORIZED");
  const mixed = await begin(a);
  await deny(a, { ...mixed, error: "access_denied" }, "UNAUTHORIZED", 0);
  await deny(a, [...Object.entries(mixed), ["state", mixed.state]], "UNAUTHORIZED", 0);
  assert.equal(exchanges, afterIssuers);
  for (const [scenario, error] of [
    ["无组", "ROLE_REQUIRED"],
    ["错组", "ROLE_REQUIRED"],
    ["不可用", "AUTH_UNAVAILABLE"],
    ["限流", "RATE_LIMITED"],
  ]) {
    mode = scenario;
    await deny(a, await begin(a), error);
  }
  mode = "A";
  const before = exchanges;
  await deny(a, await begin(a), "RATE_LIMITED");
  assert.equal(exchanges, before);
  assert.equal(await count(), 0);
  now += 2100;
  console.log(
    "来源与 CSRF、串浏览器、取消、过期、重放、混参、错组、无组、不可用和限流通过，失败零建户",
  );

  const states = new Set();
  const initialExchanges = exchanges;
  for (const scenario of ["错误", "缺失"]) {
    verifierCase = scenario;
    const pre = await bootstrap();
    const attempt = await begin(pre);
    states.add(attempt.state);
    await deny(pre, attempt, "UNAUTHORIZED");
    assert.equal(await count(), 0);
    assert.equal(exchanges, initialExchanges + states.size);
    assert.equal(rejectedProofs, states.size);
  }
  verifierCase = "正确";
  const { invitationRef: ref, ...valid } = await begin(b, true);
  states.add(valid.state);
  assert.equal(states.size, 3);
  const success = await finish(b, valid, "/invite");
  assert.ok(success.session);
  assert.equal(exchanges, initialExchanges + 3);
  assert.equal(rejectedProofs, 2);
  console.log("I7 隔离 Basic 与 S256，错误、缺失、正确各一次独立换码，无降级重试通过");
  await deny(b, valid, "UNAUTHORIZED");
  assert.equal(await count(), 1);
  const authorized = { ...b, cookies: { ...b.cookies, od_session: success.session } };
  const results = [];
  assert.equal(
    (await post(a, path.begin, { version: 1, destination: "invite" }, { "x-invitation-ref": ref }))
      .statusCode,
    403,
  );
  // 认证层对五类无证明样本执行同一投影。房间服务由拒绝回调代替。
  for (const scenario of ["未知", "过期", "撤销", "无权", "已满"]) {
    let checked = false;
    const proof = await bridge.invite(
      { cookie: success.session, requestId: "qa" },
      async (key, user) => {
        checked = Boolean(key) && user === id;
        return false;
      },
    );
    assert.ok(checked, scenario);
    assert.deepEqual(proof, {
      version: 1,
      requestId: "qa",
      ok: false,
      error: { code: "ROOM_UNAVAILABLE", status: 403, message: "邀请不可用或无权加入" },
    });
  }
  // HTTP 层分别测试真实定位、已消费、随机、格式无效和空引用。
  for (const candidate of [ref, ref, random(), "invalid", null]) {
    const denied = await post(
      authorized,
      path.restore,
      { version: 1 },
      candidate ? { "x-invitation-ref": candidate } : {},
    );
    const { requestId, ...body } = denied.json();
    assert.ok(requestId === denied.headers["x-request-id"]);
    assert.equal(denied.statusCode, 403);
    assert.deepEqual(body, {
      version: 1,
      ok: false,
      error: { code: "ROOM_UNAVAILABLE", status: 403, message: "邀请不可用或无权加入" },
    });
    results.push(denied.body.length);
  }
  assert.equal(new Set(results).size, 1);
  assert.equal(
    (await post(b, path.begin, { version: 1, destination: "invite" }, { "x-invitation-ref": ref }))
      .statusCode,
    403,
  );
  const first = await session(success.session);
  assert.deepEqual(first.json(), {
    ok: true,
    version: 1,
    requestId: first.headers["x-request-id"],
    user: { displayName: profile, avatarUrl: null },
    returnTo: "/",
  });
  mode = "无组";
  assert.equal((await session(success.session)).json().error.code, "ROLE_REQUIRED");
  mode = "B";
  profile = "测试甲改名";
  const second = await finish(authorized, await begin(authorized));
  assert.ok(second.session && second.session !== success.session);
  assert.equal((await session(success.session)).statusCode, 401);
  assert.equal((await session(second.session)).json().user.displayName, profile);
  assert.equal(await count(), 1);
  const current = { ...b, cookies: { ...b.cookies, od_session: second.session } };
  assert.equal((await post(current, path.logout, {}, a.headers)).statusCode, 401);
  assert.equal((await session(second.session)).statusCode, 200);
  assert.equal((await post(current, path.logout)).statusCode, 200);
  assert.equal((await session(second.session)).statusCode, 401);
  const parallel = await begin(a);
  const replies = await Promise.all([finish(a, parallel), finish(a, parallel)]);
  assert.equal(replies.filter((r) => r.session).length, 1);
  assert.equal(replies.filter((r) => r.notice === "UNAUTHORIZED").length, 1);
  const old = replies.find((r) => r.session).session;
  await db.query("UPDATE account SET banned_until=now()+interval '1 minute' WHERE discord_id=$1", [
    id,
  ]);
  await deny(a, await begin(a), "BANNED");
  await db.query("UPDATE account SET banned_until=NULL WHERE discord_id=$1", [id]);
  assert.equal((await session(old)).statusCode, 401);
  console.log(
    "S256 换码样本、受信 303、无证统一反馈、跨服改名同户、撤组、轮换、注销、并发消费、封禁与旧 Cookie 通过",
  );
  profile = "雾港巡航员_测试昵称".repeat(3);
  await checkBrowsers(app, {
    challenge,
    profile,
    select: async (value) => {
      now += 2100;
      mode = value;
      await db.query(
        "UPDATE account SET banned_until=CASE WHEN $2 THEN now()+interval '1 minute' ELSE NULL END WHERE discord_id=$1",
        [id, value === "封禁"],
      );
    },
  });
  assert.ok(
    logs.length > 0 && privateValues.every((value) => !logs.join("").includes(value)),
    "日志泄露测试标记",
  );
  console.log("服务端日志脱敏通过");
}
try {
  if (race) {
    await services.check();
    const { runRaces } = await import("./race.mjs");
    await runRaces({
      app,
      challenge,
      session,
      channel: process.argv.includes("--chromium") ? undefined : "chrome",
      advance: (minutes) => {
        now += minutes * 60000;
      },
      ban: (flag) =>
        db.query(
          "UPDATE account SET banned_until=CASE WHEN $2 THEN now()+interval '1 minute' ELSE NULL END WHERE discord_id=$1",
          [id, flag],
        ),
    });
    console.log("I1 会话竞态通过");
  } else await run();
} finally {
  await app.close();
  await db.end();
}

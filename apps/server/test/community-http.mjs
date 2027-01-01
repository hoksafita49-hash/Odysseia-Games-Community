// 仅供社区内测双层代理的独立合成验收。导入本文件不会启动监听。
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import cookie from "@fastify/cookie";
import { createWebOAuth } from "@odysseia/auth";
import { webPaths as api } from "@odysseia/core";
import Fastify from "fastify";
import { registerWeb } from "../dist/web.js";

const site = "https://games.example.invalid";
const clientId = "100000000000000001";
const userId = "18446744073709551615";
const redirectUri = site + api.callback;
const digest = (value, encoding = "hex") => createHash("sha256").update(value).digest(encoding);

function loginCase(scenario) {
  const invite = scenario === "invite";
  const allowed = invite || scenario === "home";
  const expectedDigest = digest("a".repeat(43));
  const account = { accountId: "fixture", authVersion: 1, banned: false };
  const events = [];
  const statuses = [];
  let transaction, session, pending, challenge;
  let issued = false;
  const store = {
    async insertTransaction(value) {
      events.push("begin");
      transaction = value;
    },
    async consumeTransaction(state, pre) {
      if (!transaction || transaction.stateHash !== state || transaction.preSessionHash !== pre)
        return null;
      const current = transaction;
      transaction = undefined;
      return current;
    },
    async account(id) {
      return issued && id === userId ? account : null;
    },
    async issue(input) {
      events.push("issue");
      if (issued || input.discordId !== userId || input.expected !== null || input.previousHash)
        throw Error("意外的会话签发");
      issued = true;
      session = {
        ...account,
        sessionId: input.session.sessionHash,
        discordId: userId,
        ...input.session,
      };
      return session;
    },
    async read(hash) {
      return session?.sessionHash === hash ? session : null;
    },
    async rotate() {
      throw Error("短流程不应续签");
    },
    async revoke(hash) {
      if (!session || session.sessionHash !== hash) throw Error("注销目标不符");
      events.push("logout");
      session = undefined;
      return { sessionId: hash, sessionHash: hash };
    },
  };

  // 只接收认证包通过隔离传输发出的请求，不转发到外部。
  const access = randomBytes(32).toString("base64url");
  async function transport(url, options) {
    if (url === "https://discord.com/api/oauth2/token") {
      const form = new URLSearchParams(String(options.body));
      const verifier = form.get("code_verifier");
      if (
        options.method !== "POST" ||
        form.get("grant_type") !== "authorization_code" ||
        form.get("code") !== "sample-code" ||
        form.get("redirect_uri") !== redirectUri ||
        !verifier ||
        digest(verifier, "base64url") !== challenge
      )
        throw Error("合成授权码或回调绑定不符");
      events.push("exchange");
      return Response.json({
        access_token: access,
        token_type: "Bearer",
        expires_in: 3600,
        scope: "identify guilds.members.read",
      });
    }
    if (options.headers.Authorization !== `Bearer ${access}`) throw Error("合成授权不符");
    switch (url) {
      case "https://discord.com/api/v10/users/@me":
        events.push("identify");
        return Response.json({ id: userId, username: "隔离玩家" });
      case "https://discord.com/api/v10/users/@me/guilds/111/member":
        events.push("first");
        if (scenario === "nonmember") return new Response(null, { status: 404 });
        return Response.json({ roles: [scenario === "role" ? "22" : "11"] });
      case "https://discord.com/api/v10/users/@me/guilds/222/member":
        events.push("second");
        if (scenario === "nonmember") return new Response(null, { status: 404 });
        return Response.json({ roles: ["11"] });
      default:
        throw Error("未知合成请求");
    }
  }

  const invitations = {
    async save(key, value) {
      if (!invite || value !== expectedDigest || pending) throw Error("邀请定位不符");
      events.push("locate");
      pending = key;
    },
    async lookup(key) {
      return pending === key ? expectedDigest : null;
    },
    async consume(key) {
      if (pending !== key) return null;
      pending = undefined;
      events.push("consume");
      return expectedDigest;
    },
  };
  async function join(value, handle, identity) {
    events.push("join");
    return (
      invite &&
      value === expectedDigest &&
      session?.sessionHash === digest(handle) &&
      identity.discordId === userId &&
      identity.guildId === "111" &&
      identity.roleIds.length === 1 &&
      identity.roleIds[0] === "11"
    );
  }
  const auth = createWebOAuth({
    kind: "fixture",
    store,
    transport,
    key: randomBytes(32),
    config: {
      clientId,
      appOrigin: site,
      redirectUri,
      policyVersion: 1,
      rules: [
        { guildId: "111", roleIds: ["11"] },
        { guildId: "222", roleIds: ["22"] },
      ],
    },
  });
  const app = Fastify({ logger: false, forceCloseConnections: true });
  app.register(cookie);
  app.addHook("onSend", async (req, reply, body) => {
    const path = req.routeOptions.url;
    if (path === api.begin && reply.statusCode === 200) {
      const url = new URL(JSON.parse(body).authorizationUrl);
      challenge = url.searchParams.get("code_challenge");
    }
    if (path === api.callback) {
      assert.ok(reply.getHeader("location") === site + (invite ? "/invite" : "/"), "回跳目标不符");
    }
    statuses.push([path, reply.statusCode]);
    return body;
  });
  registerWeb(
    app,
    {
      mode: "community",
      origin: site,
      oauth: { clientId, redirectUri, mode: "discord-production" },
    },
    { invitations },
    auth,
    join,
  );

  function verify() {
    const status = allowed ? 200 : 403;
    assert.deepEqual(
      statuses,
      [
        [api.bootstrap, 200],
        ...(invite
          ? [
              [api.locate, 200],
              [api.restore, 401],
            ]
          : []),
        [api.begin, 200],
        [api.callback, 303],
        [api.session, status],
        ...(invite
          ? [
              [api.bootstrap, 200],
              [api.restore, 200],
              [api.restore, 403],
            ]
          : []),
        [api.logout, 200],
      ],
      "HTTP 登录流程不符",
    );
    assert.deepEqual(
      events,
      [
        ...(invite ? ["locate"] : []),
        "begin",
        "exchange",
        "identify",
        ...(!allowed ? ["first", "second"] : []),
        ...(allowed ? ["first", "issue"] : []),
        ...(invite ? ["consume", "join"] : []),
        ...(allowed ? ["logout"] : []),
      ],
      "合成身份、会话或邀请调用顺序不符",
    );
    assert.ok(!transaction && !session && !pending && issued === allowed, "合成状态未收齐");
  }
  return { app, verify, statuses };
}

export async function withLoginCase(scenario, run) {
  if (
    process.env.NODE_ENV !== "test" ||
    !["home", "invite", "nonmember", "role"].includes(scenario) ||
    typeof run !== "function"
  )
    throw Error("仅允许隔离登录验收");
  const { app, verify, statuses } = loginCase(scenario);
  try {
    await app.listen({ host: "127.0.0.1", port: 0 });
    const address = app.server.address();
    assert.ok(
      address && address.address === "127.0.0.1" && address.port > 0 && address.port !== 3061,
      "监听地址不符合隔离要求",
    );
    const result = await run(address.port);
    verify();
    return result;
  } catch {
    // 只记录集成边界的应答顺序。动态 URL、上游错误和消息正文均不进入回执。
    const codes = statuses.map(([, status]) => status).slice(0, 10);
    console.error("本机已应答状态", codes.join("/") || "无");
    throw Error("合成登录验收未完成");
  } finally {
    await app.close();
    assert.equal(app.server.listening, false);
    assert.equal(app.server.address(), null);
  }
}

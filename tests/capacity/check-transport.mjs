// 纯离线替身。所有传输都由本文件提供，禁止创建真实客户端、监听和接触数据服务。
import assert from "node:assert/strict";
import { test } from "node:test";
import { protection } from "./monitor.mjs";
import { pickSeat } from "./play.mjs";
import { isolation, localTarget, transport } from "./transport.mjs";

test("隔离需要 Linux、仅回环、干净环境和输入管道，不能指定目标", () => {
  const env = {
    ODYSSEIA_CAPACITY_QA: "isolated",
    ODYSSEIA_PARTY_QA: "temporary",
    NODE_ENV: "development",
  };
  const lo = [
    { address: "127.0.0.1", internal: true },
    { address: "::1", internal: true },
  ];
  const good = { platform: "linux", devices: ["lo"], interfaces: { lo }, env, pipe: true };
  isolation(good);
  for (const bad of [
    { platform: "win32" },
    { pipe: false },
    { devices: ["lo", "eth0"] },
    { interfaces: { lo, eth0: [] } },
    { interfaces: { lo: [{ address: "127.0.0.1", internal: false }] } },
    { interfaces: { lo: [{ address: "::1", internal: true }] } },
    { env: {} },
    ...[
      "PGHOST",
      "PGPORT",
      "DISCORD_CLIENT_ID",
      "SESSION_SECRET",
      "HTTP_PROXY",
      "https_proxy",
      "REDIS_URL",
      "LOCAL_PG_PASSWORD",
      "ODYSSEIA_PARTY_INVITE",
      "BOT_TOKEN",
      "NODE_OPTIONS",
    ].map((key) => ({ env: { ...env, [key]: "untrusted" } })),
  ])
    assert.throws(() => isolation({ ...good, ...bad }));
  assert.equal(localTarget("http://127.0.0.1:39123"), 39123);
  for (const target of [
    "http://localhost:39123",
    "http://127.0.0.1:55561",
    "http://127.0.0.1:56561",
    "https://127.0.0.1:39123",
    "http://127.0.0.1:39123/",
    "http://127.0.0.1:99999",
    "http://127.0.0.1:39123" + "@invalid.test",
  ])
    assert.throws(() => localTarget(target));
});

const paths = {
  session: "/me",
  bootstrap: "/csrf",
  begin: "/begin",
  callback: "/callback",
  locate: "/locate",
  restore: "/restore",
};
const front = { target: "http://127.0.0.1:39001" };
const next = "http://127.0.0.1:39002";

test("原席只沿用本人的会话，重取预会话，首次与恢复均不跟随回调跳转", async () => {
  const seen = [];
  const http = transport({
    paths,
    async send(port, { url, method, headers }) {
      seen.push([port, method, url.split("?")[0]]);
      const cookies = [];
      if (url.startsWith(paths.callback)) {
        cookies.push(
          { name: "od_session", value: "test-session" },
          { name: "od_pre", value: "old" },
        );
        return { statusCode: 303, headers: { location: "https://invalid.test/" }, cookies };
      }
      if (url === paths.bootstrap) {
        assert.equal(headers.cookie, "od_session=test-session; od_pre=old");
        cookies.push({ name: "od_pre", value: "new" });
      }
      if (url === paths.session)
        assert.equal(headers.cookie, "od_session=test-session; od_pre=new");
      return {
        statusCode: 200,
        cookies,
        json: () => ({ status: "ready", csrfToken: "fresh", user: { displayName: "合成席" } }),
      };
    },
    async peer({ app }) {
      await assert.rejects(app.inject({ method: "GET", url: "https://invalid.test/" }));
      await assert.rejects(app.inject({ method: "POST", url: paths.callback }));
      await app.inject({ method: "GET", url: `${paths.callback}?example` });
      return { socket: { io: { engine: { transport: { name: "websocket" } } } } };
    },
    io(target, options) {
      assert.equal(target, next);
      assert.deepEqual(options.transports, ["websocket"]);
      assert.deepEqual(options.auth, { csrfToken: "fresh", catalog: "six" });
      assert(!options.autoConnect && !options.reconnection);
      assert.equal(options.extraHeaders.Cookie, "od_session=test-session; od_pre=new");
      return "new";
    },
  });
  await http.ready(front.target);
  const p = await http.peer(
    { front, origin: "http://127.0.0.1:5173", plan: { identities: [{ username: "合成席" }] } },
    0,
  );
  await assert.rejects(p.resume("https://invalid.test/"));
  assert.equal((await p.resume(next)).socket, "new");
  assert.deepEqual(seen, [
    [39001, "GET", "/ready"],
    [39001, "GET", "/callback"],
    [39002, "POST", "/csrf"],
    [39002, "GET", "/me"],
  ]);
  assert.equal(http.report().requests, 4);
  assert.equal(http.report().errors, 0);
  assert.equal(http.report().failureRate, 0);
  assert(!JSON.stringify(http.report()).includes("test-session"));
});

test("大厅档从首页直接登录，不索要入桌凭证，首个同步须为本机启用的完整目录和空座", async () => {
  const calls = [],
    offers = [{ game: "x1" }];
  let enabled = true;
  const app = transport({
    paths,
    send: async (_, req) => {
      calls.push(req.url);
      assert.equal(req.headers["x-invitation-ref"], undefined);
      const callback = req.url.startsWith("/callback?");
      return {
        statusCode: callback ? 303 : 200,
        cookies: callback ? [{ name: "od_session", value: "mock" }] : [],
        headers: { location: "http://127.0.0.1:5173/" },
        json: () => ({
          csrfToken: "synthetic",
          user: { displayName: "合成席" },
          authorizationUrl: "synthetic",
        }),
      };
    },
    io(target, options) {
      assert.equal(target, front.target);
      assert.deepEqual(options.auth, { csrfToken: "synthetic", catalog: "six" });
      return {
        io: { engine: { transport: { name: "websocket" } } },
        connect() {
          this.connected = true;
        },
        timeout() {
          return this;
        },
        async emitWithAck(event, c) {
          assert(this.attached && this.connected && event === "room:command" && c.type === "sync");
          return {
            ok: true,
            room: null,
            scope: "full",
            offers,
            viaDiscord: true,
            webLobby: enabled,
            roomSocial: true,
          };
        },
      };
    },
  });
  const login = () =>
    app.peer(
      {
        front,
        origin: "http://127.0.0.1:5173",
        webLobby: true,
        offers,
        plan: { game: "x1", identities: [{ username: "合成席" }] },
        issue: () => "http://127.0.0.1:3000/callback?synthetic",
      },
      0,
      {
        push(s) {
          s.attached = true;
        },
      },
    );
  await login();
  assert.deepEqual(calls, ["/csrf", "/begin", "/callback?synthetic", "/me", "/csrf"]);
  enabled = false;
  await assert.rejects(login());
});

test("异常状态立即终止，样本不含原始响应", async () => {
  const http = transport({ paths, send: async () => ({ statusCode: 503 }) });
  await assert.rejects(http.ready(front.target));
  assert.equal(http.report().errors, 1);
  assert.equal(http.report().failureRate, 1);
  assert.deepEqual(http.report().status, { 503: 1 });
});

test("保护阈值使用堆硬上限、容器限额、CPU 连续两窗与毫秒分位", () => {
  const s = {
    cpu: 92,
    heapUsed: 10,
    heapTotal: 11,
    heapLimit: 100,
    memoryUsed: 84,
    memoryLimit: 100,
    ackMs: { p99: 1999 },
    loopP99Ms: 499,
    failures: 0,
    unexpectedDisconnects: 0,
  };
  assert.equal(protection(s), null);
  assert.equal(protection(s, s), "cpu");
  for (const [key, delta] of Object.entries({
    operation: { unexpectedDisconnects: 1 },
    heap: { heapUsed: 85 },
    memory: { memoryUsed: 85 },
    loop: { loopP99Ms: 500 },
    latency: { ackMs: { p99: 2000 } },
  }))
    assert.equal(protection({ ...s, ...delta }), key);
  assert.equal(protection({ ...s, failures: 1 }), "operation");
  assert.equal(protection({ ...s, watchInvalid: 1 }), "operation");
  assert.equal(protection({ ...s, watchDisconnects: 1 }), "operation");
  assert.equal(protection({ ...s, watchAckMs: { p99: 2000 } }), "latency");
});

test("持续局只取当事席合法动作，已锁定与其他席静候服务端", () => {
  const choose = (game, view) =>
    pickSeat(
      { game, self: 1, frame: { view } },
      {
        sichuanRules: { defaultSwap: (hand) => hand.slice(0, 3), defaultMissing: () => 2 },
      },
    );
  assert.equal(choose("d1", { phase: "double", self: { choice: false } }), undefined);
  assert.deepEqual(choose("d1", { phase: "rob", actor: 1 }), { type: "rob", yes: false });
  assert.deepEqual(choose("d1", { phase: "play", actor: 1, table: {} }), { type: "pass" });
  assert.deepEqual(choose("x1", { legal: [{ from: "a1", to: "b1" }] }), {
    type: "move",
    from: "a1",
    to: "b1",
  });
  assert.equal(choose("m2", { stage: "declare", mine: { locked: 0 } }), undefined);
  assert.deepEqual(
    choose("m2", { stage: "exchange", mine: { hand: { concealed: [1, 2, 3, 7] } } }),
    { kind: "swap", tiles: [1, 2, 3] },
  );
  const pass = { kind: "respond", choice: { kind: "pass" } };
  assert.equal(choose("m1", { stage: "response", mine: { actions: [pass] } }), pass);
  assert.deepEqual(choose("m2", { stage: "response", mine: { responses: [pass.choice] } }), pass);
  assert.equal(choose("fog", { game: { actor: 2, legal: ["play"] } }), undefined);
  assert.deepEqual(choose("fog", { game: { actor: 1, legal: ["cut"] } }), { type: "cut", slot: 1 });
  const insert = { type: "reinsert", position: 4 };
  assert.equal(choose("fuse", { actor: 1, self: { actions: [insert] } }), insert);
});

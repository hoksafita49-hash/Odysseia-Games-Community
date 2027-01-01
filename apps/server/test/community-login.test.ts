import { createHash, randomBytes, randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { readFileSync } from "node:fs";
import cookie from "@fastify/cookie";
import { createWebOAuth } from "@odysseia/auth";
import { webPaths as api } from "@odysseia/core";
import { roomEvents } from "@odysseia/core/room";
import type {
  AccountSnapshot,
  AuthStore,
  OAuthTransaction,
  StoredSession,
} from "@odysseia/core/server";
import type { RoomChange, RoomJournal } from "@odysseia/database/rooms";
import { reduceXiangqiAct, type XiangqiFrame, xiangqi } from "@odysseia/xiangqi";
import Fastify from "fastify";
import { expect, it, onTestFinished, vi } from "vitest";
import { readConfig } from "../src/config.js";
import { friendEntry, type PrivateDirectory } from "../src/friend-entry.js";
import { type FreeFactory, mountRooms } from "../src/realtime.js";
import type { Services } from "../src/services.js";
import { sessionChecks } from "../src/session-checks.js";
import { registerWeb } from "../src/web.js";
import { entryMemory } from "./entry-memory.js";

type Binding = { fetch(request: Request): Promise<Response> };
type Worker<E> = { fetch(request: Request, env: E): Promise<Response> };
const edge = "../../../deploy/community";
const {
  default: pages,
  site,
}: { default: Worker<{ COMMUNITY_OPEN: string; INTERNAL: Binding }>; site: string } = await import(
  `${edge}/pages/_worker.js`
);
const origin: Worker<{ GAME: Binding }> = (await import(`${edge}/origin.js`)).default;

const callback = site + api.callback;
const clientId = "100000000000000001";
const userId = "18446744073709551615";
const guestId = "18446744073709551614";

function fixture(matches: boolean, seats: 1 | 2 = 1, qualificationMaxSeconds = 7200) {
  let tx: OAuthTransaction | null = null;
  let order = 0n;
  // 与存储端同序。撤权即移除可读会话，只留同户首次重新授权所需的前序判据。
  const withdrawn = new Map<
    string,
    Pick<StoredSession, "sessionId" | "discordId" | "accountId" | "authVersion" | "idleUntil"> & {
      order: bigint;
    }
  >();
  const sessions = new Map<string, StoredSession>();
  const successors = new Map<string, string>();
  const accounts = new Map<string, AccountSnapshot>();
  const checks = sessionChecks();
  let authTime: number | undefined;
  const store: AuthStore = {
    async insertTransaction(value) {
      tx = { ...value, authorizationOrder: String(++order) };
    },
    async consumeTransaction(state, pre) {
      if (tx?.stateHash !== state || tx.preSessionHash !== pre) return null;
      const current = tx;
      tx = null;
      return current;
    },
    async account(id) {
      return accounts.get(id) ?? null;
    },
    async issue({ discordId, session, previousHash, expected, authorizationOrder }) {
      const priorSession =
        previousHash === undefined
          ? undefined
          : (sessions.get(previousHash) ?? withdrawn.get(previousHash));
      if (previousHash !== undefined) {
        const prior = withdrawn.get(previousHash);
        if (prior) {
          if (
            prior.discordId !== discordId ||
            prior.idleUntil <= Date.now() ||
            !expected ||
            expected.banned ||
            prior.accountId !== expected.accountId ||
            prior.authVersion !== expected.authVersion ||
            !authorizationOrder ||
            BigInt(authorizationOrder) <= prior.order
          )
            return "SESSION_EXPIRED";
          withdrawn.delete(previousHash);
        } else if (sessions.get(previousHash)?.discordId !== discordId) return "SESSION_EXPIRED";
        sessions.delete(previousHash);
        successors.set(previousHash, session.sessionHash);
        checks.invalidate(previousHash);
      }
      const account = {
        accountId: discordId === userId ? "fixture" : "guest",
        authVersion: 1,
        banned: false,
      };
      accounts.set(discordId, account);
      const row = {
        ...account,
        sessionId: priorSession?.sessionId ?? randomUUID(),
        discordId,
        ...session,
      };
      sessions.set(session.sessionHash, row);
      return row;
    },
    async read(key) {
      return sessions.get(key) ?? null;
    },
    async rotate() {
      throw Error("短流程不应续签");
    },
    async revokeUpstream(key) {
      const row = sessions.get(key);
      if (!row || Math.min(row.expiresAt, row.idleUntil) <= Date.now()) return false;
      const { sessionId, discordId, accountId, authVersion, idleUntil } = row;
      sessions.delete(key);
      withdrawn.set(key, {
        sessionId,
        discordId,
        accountId,
        authVersion,
        idleUntil,
        order: ++order,
      });
      checks.invalidate(key);
      return true;
    },
    async revoke(hash) {
      // 和专库一致，显式注销可从旧值追到重签或续签后的当前记录。
      let key = hash;
      for (const [from, to] of successors) if (from === key) key = to;
      const removed = sessions.get(key) ?? withdrawn.get(key);
      if (!removed) return null;
      withdrawn.delete(key);
      sessions.delete(key);
      checks.invalidate(key);
      return { sessionId: removed.sessionId, sessionHash: key };
    },
  };
  const member = { unavailable: false, roles: matches ? ["11"] : ["22"] };
  const guestGrant = { code: "guest-code", access: "guest", seconds: 3600 };
  const transport = vi.fn(async (url: string, options: RequestInit) => {
    switch (url) {
      case "https://discord.com/api/oauth2/token": {
        const form = new URLSearchParams(String(options.body));
        if (form.get("redirect_uri") !== callback || !form.get("code_verifier"))
          throw Error("换码参数错误");
        return Response.json({
          access_token:
            seats === 2 && form.get("code") === guestGrant.code ? guestGrant.access : "sample",
          token_type: "Bearer",
          expires_in: form.get("code") === guestGrant.code ? guestGrant.seconds : 3600,
          scope: "identify guilds.members.read",
        });
      }
      case "https://discord.com/api/v10/users/@me":
        if (
          seats === 2 &&
          new Headers(options.headers).get("authorization") === `Bearer ${guestGrant.access}`
        )
          return Response.json({ id: guestId, username: "隔离棋友" });
        return Response.json({ id: userId, username: "隔离玩家" });
      case "https://discord.com/api/v10/users/@me/guilds/111/member":
        return member.unavailable
          ? new Response(null, { status: 503 })
          : Response.json({ roles: member.roles });
      case "https://discord.com/api/v10/users/@me/guilds/222/member":
        return Response.json({ roles: ["11"] });
      default:
        throw Error("未知上游请求");
    }
  });
  const key = randomBytes(32);
  // 仅续签用例推进认证钟，不改棋钟或密文绑定的截止。短流程仍禁止轮换。
  function enableRenewal(at?: number) {
    authTime = at;
    let rotations = 0;
    store.rotate = async (hash, next) => {
      const row = sessions.get(hash);
      const account = row && accounts.get(row.discordId);
      if (
        !row ||
        !account ||
        account.banned ||
        account.accountId !== row.accountId ||
        account.authVersion !== row.authVersion ||
        Math.min(row.idleUntil, row.expiresAt, next.idleUntil) <= (at ?? Date.now()) ||
        next.expiresAt > row.expiresAt ||
        sessions.has(next.sessionHash) ||
        successors.has(next.sessionHash)
      )
        return false;
      sessions.delete(hash);
      sessions.set(next.sessionHash, { ...row, ...next });
      successors.set(hash, next.sessionHash);
      checks.invalidate(hash);
      rotations++;
      return true;
    };
    return () => rotations;
  }
  const adapter = (policyVersion = 1, firstRole = "11") =>
    createWebOAuth({
      kind: "fixture",
      now: () => authTime ?? Date.now(),
      key,
      store,
      transport,
      config: {
        appOrigin: site,
        redirectUri: callback,
        clientId,
        policyVersion,
        qualificationMaxSeconds,
        qualificationRefreshSeconds: 60,
        rules: [
          { guildId: "111", roleIds: [firstRole] },
          { guildId: "222", roleIds: ["22"] },
        ],
      },
    });
  return {
    adapter,
    enableRenewal,
    store,
    member,
    guestGrant,
    sessionChecks: checks,
    sessions,
    transport,
    readSession: store.read,
    read: vi.spyOn(store, "read"),
    issue: vi.spyOn(store, "issue"),
  };
}

function invitationPort() {
  const pending = new Map<string, string>();
  const invitations = {
    save: vi.fn(async (key: string, digest: string) => {
      pending.set(key, digest);
    }),
    lookup: async (key: string) => pending.get(key) ?? null,
    consume: vi.fn(async (key: string) => {
      const digest = pending.get(key) ?? null;
      pending.delete(key);
      return digest;
    }),
  };
  return {
    invitations,
    join: vi.fn<NonNullable<Parameters<typeof registerWeb>[4]>>(async () => true),
    renew: vi.fn<NonNullable<Parameters<typeof registerWeb>[5]>>(),
  };
}

// 只挂载真实 HTTP 路由，不调用生产启动器，不替换认证决策或修改运行环境。
function mount(auth: ReturnType<typeof createWebOAuth>, port: ReturnType<typeof invitationPort>) {
  const app = Fastify();
  app.register(cookie);
  const verify = registerWeb(
    app,
    {
      mode: "community",
      host: "127.0.0.1",
      port: 3061,
      origin: site,
      oauth: { mode: "discord-production", clientId, redirectUri: callback },
      database: {},
      redis: { host: "127.0.0.1", port: 56581, password: "unused" },
    },
    { check: async () => {}, close: async () => {}, invitations: port.invitations },
    auth,
    port.join,
    port.renew,
  );
  return { app, verify };
}

function browser(h: ReturnType<typeof fixture>) {
  const port = invitationPort();
  let auth = h.adapter();
  let { app, verify } = mount(auth, port);
  const target: Binding = {
    async fetch(req) {
      if (req.method !== "POST" && req.method !== "GET") throw Error("非预期的请求方法");
      const url = new URL(req.url);
      const res = await app.inject({
        method: req.method,
        url: url.pathname + url.search,
        headers: Object.fromEntries(req.headers),
        ...(req.body ? { payload: await req.text() } : {}),
      });
      const headers = new Headers();
      for (const [name, value] of Object.entries(res.headers)) {
        if (value !== undefined)
          for (const line of [value].flat()) headers.append(name, String(line));
      }
      return new Response(res.body, { status: res.statusCode, headers });
    },
  };
  const jar = new Map<string, string>();
  let csrf = "";
  async function visit(
    path: string,
    method: "GET" | "POST" = "GET",
    body?: object,
    ref?: string,
    cookies = jar,
  ) {
    const headers = new Headers({ cookie: [...cookies.values()].join("; ") });
    if (method === "POST") headers.set("origin", site);
    if (csrf && method === "POST") headers.set("x-csrf-token", csrf);
    if (body) headers.set("content-type", "application/json");
    if (ref) headers.set("x-invitation-ref", ref);
    const req = new Request(site + path, {
      method,
      headers,
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    // 并发注销和恢复邀请各自只能回源一次。
    const GAME = { fetch: vi.fn(target.fetch) };
    const INTERNAL: Binding = { fetch: (req) => origin.fetch(req, { GAME }) };
    const response = await pages.fetch(req, { COMMUNITY_OPEN: "approved", INTERNAL });
    expect(GAME.fetch.mock.calls.length).toBe(1);
    expect(GAME.fetch.mock.calls[0]?.[0].url).toBe(`http://127.0.0.1:3061${path}`);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const names = response.headers.getSetCookie().map((line) => {
      const [pair = "", ...flags] = line.split("; ");
      const [name = "", value] = pair.split("=");
      expect(flags.map((f) => f.toLowerCase())).toEqual(
        expect.arrayContaining(["secure", "httponly", "samesite=lax", "path=/"]),
      );
      expect(line).not.toMatch(/;\s*domain=/i);
      if (value) cookies.set(name, pair);
      else cookies.delete(name);
      return name;
    });
    return { response, names: names.sort() };
  }
  const external = vi.fn(() => {
    throw Error("不允许外部请求");
  });
  vi.stubGlobal("fetch", external);
  onTestFinished(async () => {
    vi.unstubAllGlobals();
    const listening = app.server.listening;
    await app.close();
    expect(listening).toBe(false);
    expect(external).not.toHaveBeenCalled();
  });
  async function restart(version: number, firstRole = "11") {
    expect(app.server.listening).toBe(false);
    await app.close();
    csrf = "";
    auth = h.adapter(version, firstRole);
    ({ app, verify } = mount(auth, port));
    return auth;
  }
  async function bootstrap() {
    const pre = await visit(api.bootstrap, "POST");
    expect(pre.response.status).toBe(200);
    expect(pre.names).toEqual(["od_pre"]);
    const data = await pre.response.json();
    expect(data.restoreWithSession).toBe(true);
    csrf = data.csrfToken;
  }
  async function login(ref?: string, code = "sample-code") {
    await bootstrap();
    const begin = await visit(
      api.begin,
      "POST",
      { version: 1, destination: ref ? "invite" : "home" },
      ref,
    );
    expect(begin.response.status).toBe(200);
    const url = new URL((await begin.response.json()).authorizationUrl);
    expect(url.origin + url.pathname).toBe("https://discord.com/oauth2/authorize");
    expect(url.searchParams.get("redirect_uri")).toBe(
      "https://games.example.invalid/api/v1/auth/discord/callback",
    );
    if (ref) expect(url.href).not.toContain(ref);
    const query = new URLSearchParams({
      code,
      state: url.searchParams.get("state") ?? "",
      iss: "https://discord.com",
    });
    const back = await visit(`${api.callback}?${query}`);
    expect(back.response.status).toBe(303);
    if (!ref) expect(back.response.headers.get("location")).toBe(`${site}/`);
    return back;
  }
  return {
    visit,
    login,
    restart,
    jar,
    bootstrap,
    ...port,
    handshake: () => ({ auth, verify, csrf, cookie: [...jar.values()].join("; ") }),
  };
}

it.each([
  ["同服命中", 200, null],
  ["身份组跨服", 403, "ROLE_REQUIRED"],
] as const)("内测登录经过 Pages、内部服务和回环注入（%s）", async (_, status, denial) => {
  const h = fixture(!denial);
  const { visit, login, jar } = browser(h);
  const back = await login();
  expect(back.names).toEqual(denial ? ["od_notice"] : ["od_notice", "od_session"]);
  expect(h.issue).toHaveBeenCalledTimes(denial ? 0 : 1);
  expect(h.sessions.size).toBe(denial ? 0 : 1);
  const { response } = await visit(api.session);
  expect(response.status).toBe(status);
  const result = await response.json();
  if (denial) expect(result).toMatchObject({ ok: false, error: { code: denial } });
  else
    expect(result).toEqual({
      version: 1,
      requestId: expect.any(String),
      ok: true,
      returnTo: "/",
      user: { displayName: "隔离玩家", avatarUrl: null },
    });
  const previous = jar.get("od_session");
  const out = await visit(api.logout, "POST");
  expect(out.response.status).toBe(200);
  expect(out.names).toEqual(["od_notice", "od_pre", "od_session"]);
  expect(jar.size).toBe(0);
  expect(h.sessions.size).toBe(0);
  // 即使其他标签页仍带着注销前的 Cookie，也不能再读到本人信息。
  if (previous) jar.set("od_session", previous);
  expect((await visit(api.session)).response.status).toBe(401);
});

it("同密钥同策略重启沿用会话，存储或上游短暂失败可恢复", async () => {
  const h = fixture(true);
  const { login, visit, restart, jar } = browser(h);
  await login();
  const prior = jar.get("od_session");
  expect(prior).toBeTruthy();
  await restart(1);
  expect((await visit(api.session)).response.status).toBe(200);
  for (const fail of [
    () => h.read.mockRejectedValueOnce(Error("模拟存储故障")),
    () => h.transport.mockResolvedValueOnce(new Response(null, { status: 503 })),
  ]) {
    await restart(1); // 冷启动必须重新取得资格，才能覆盖上游故障。
    fail();
    const { response, names } = await visit(api.session);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: "AUTH_UNAVAILABLE" } });
    expect(names).toEqual([]);
    expect((await visit(api.session)).response.status).toBe(200);
  }
  expect(jar.get("od_session")).toBe(prior);
  expect(h.issue).toHaveBeenCalledTimes(1);
});

it("升级策略后旧会话提示重新登录，新授权替换旧会话且不复活旧端", async () => {
  const h = fixture(true);
  const { login, visit, restart, jar } = browser(h);
  await login();
  const old = jar.get("od_session");
  if (!old) throw Error("未签发首个会话");
  await restart(2);
  h.transport.mockClear();
  const { response, names } = await visit(api.session);
  expect({ status: response.status, body: await response.json() }).toMatchObject({
    status: 401,
    body: { error: { code: "SESSION_EXPIRED" } },
  });
  expect(names).toEqual([]);
  expect(h.transport).not.toHaveBeenCalled();
  expect((await login()).names).toEqual(["od_notice", "od_session"]);
  expect(h.issue).toHaveBeenCalledTimes(2);
  expect(h.transport.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
    "/api/oauth2/token",
    "/api/v10/users/@me",
    "/api/v10/users/@me/guilds/111/member",
  ]);
  expect(h.sessions.size).toBe(1);
  expect(jar.get("od_session")).not.toBe(old);
  expect((await visit(api.session)).response.status).toBe(200);
  jar.set("od_session", old);
  expect((await visit(api.session)).response.status).toBe(401);
});

it("改用同服另一身份组后即使策略号没变，旧会话也不可续用，新登录重新验组", async () => {
  const h = fixture(true);
  const { login, visit, restart, jar } = browser(h);
  await login();
  const auth = await restart(1, "33");
  h.transport.mockClear();
  const { response, names } = await visit(api.session);
  expect(response.status).toBe(401);
  expect(names).toEqual([]);
  const cookie = jar.get("od_session")?.split("=")[1];
  expect(cookie).toBeTruthy();
  const code = "SESSION_EXPIRED";
  expect(await response.json()).toMatchObject({ error: { code } });
  expect(await auth.originalSeat({ cookie, requestId: "sample" })).toEqual({
    decision: { ok: false, code },
  });
  expect(h.transport).not.toHaveBeenCalled();
  expect((await login()).names).toEqual(["od_notice"]);
  expect(h.issue).toHaveBeenCalledTimes(1);
  expect((await visit(api.session)).response.status).toBe(403);
  h.member.roles = ["33"];
  expect((await login()).names).toEqual(["od_notice", "od_session"]);
  expect((await visit(api.session)).response.status).toBe(200);
});

it.each([
  ["ROLE_REQUIRED", 403],
  ["AUTH_UNAVAILABLE", 503],
] as const)("旧策略会话不能遮住本次回调的 %s，迟到提示也不能覆盖后继", async (code, status) => {
  const h = fixture(true);
  const { login, visit, restart, jar } = browser(h);
  await login();
  const old = jar.get("od_session");
  if (!old) throw Error("未签发首个会话");
  const auth = await restart(2);
  if (code === "ROLE_REQUIRED") h.member.roles = [];
  else h.transport.mockResolvedValueOnce(new Response(null, { status: 503 }));
  expect((await login()).names).toEqual(["od_notice"]);
  const notice = jar.get("od_notice");
  if (!notice) throw Error("缺少失败通知");
  expect(jar.get("od_session")).toBe(old);
  expect(h.issue).toHaveBeenCalledTimes(1);
  const denied = await visit(api.session);
  expect(denied.names).toEqual([]);
  expect({ status: denied.response.status, body: await denied.response.json() }).toMatchObject({
    status,
    body: { ok: false, error: { code } },
  });
  expect(await auth.originalSeat({ cookie: old.split("=")[1], requestId: "sample" })).toEqual({
    decision: { ok: false, code: "SESSION_EXPIRED" },
  });
  h.member.roles = ["11"];
  expect((await login()).names).toEqual(["od_notice", "od_session"]);
  const successor = jar.get("od_session");
  expect(successor).toBeTruthy();
  expect(successor).not.toBe(old);
  // 模拟同一预会话的失败通知迟于成功响应到达。
  jar.set("od_notice", notice);
  const current = await visit(api.session);
  expect(current.response.status).toBe(200);
  expect(current.names).toEqual([]);
  expect(jar.get("od_session")).toBe(successor);
  expect(h.sessions.size).toBe(1);
  // 另一个预会话不能沿用通知，也不能通过旧会话恢复。
  jar.delete("od_pre");
  jar.set("od_session", old);
  await visit(api.bootstrap, "POST");
  const stale = await visit(api.session);
  expect(stale.names).toEqual([]);
  expect(stale.response.status).toBe(401);
  expect(await stale.response.json()).toMatchObject({ error: { code: "SESSION_EXPIRED" } });
});

it.each([true, false])(
  "未登录受邀者沿用原引用，同服身份组命中 %s 时按资格决定是否入席",
  async (eligible) => {
    const h = fixture(eligible);
    const { visit, bootstrap, login, jar, invitations, join } = browser(h);
    const locator = randomBytes(24).toString("base64url");
    // 对齐 gateway.restore 的合并核验路径。片段留在网页，仅首次定位提交一次。
    await bootstrap();
    const located = await visit(api.locate, "POST", { version: 1, locator });
    expect(located.response.status).toBe(200);
    const { invitationRef: ref } = await located.response.json();
    expect(ref).toMatch(/^[\w-]{43}$/);
    const restore = async () => (await visit(api.restore, "POST", undefined, ref)).response;
    const guest = await restore();
    expect(guest.status).toBe(401);
    expect(guest.headers.get("x-session-checked")).toBe("1");
    expect(await guest.json()).toMatchObject({ error: { code: "UNAUTHORIZED" } });
    expect(invitations.consume).not.toHaveBeenCalled();
    const back = await login(ref);
    expect(back.response.headers.get("location")).toBe(eligible ? `${site}/invite` : `${site}/`);
    expect(back.names).toEqual(eligible ? ["od_notice", "od_session"] : ["od_notice"]);
    expect(invitations.save).toHaveBeenCalledOnce();
    expect(invitations.consume).not.toHaveBeenCalled();
    expect(join).not.toHaveBeenCalled();
    await bootstrap();
    const result = await restore();
    if (!eligible) {
      expect(result.status).toBe(401);
      expect((await visit(api.session)).response.status).toBe(403);
      expect(h.issue).not.toHaveBeenCalled();
      expect(invitations.consume).not.toHaveBeenCalled();
      expect(join).not.toHaveBeenCalled();
      return;
    }
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ ok: true, version: 1 });
    expect(invitations.consume).toHaveBeenCalledOnce();
    expect(join).toHaveBeenCalledWith(
      createHash("sha256").update(locator).digest("hex"),
      jar.get("od_session")?.split("=")[1],
      expect.objectContaining({ discordId: userId, guildId: "111", roleIds: ["11"] }),
    );
    const reread = await visit(api.session);
    expect(reread.response.status).toBe(200);
    expect(await reread.response.json()).toMatchObject({
      ok: true,
      returnTo: "/",
      user: { displayName: "隔离玩家" },
    });
    await bootstrap();
    const duplicate = await restore();
    expect(duplicate.status).toBe(403);
    expect(await duplicate.json()).toMatchObject({ error: { code: "ROOM_UNAVAILABLE" } });
    expect(join).toHaveBeenCalledOnce();
  },
);

// 以事件替身和内存房间验证真实握手、命令分发及象棋裁决，不开监听。
class Peer extends EventEmitter {
  readonly conn = new EventEmitter();
  private online = true;
  get connected() {
    if (this.online) this.emit("checked");
    return this.online;
  }
  constructor(
    readonly request: { headers: { cookie: string } },
    readonly handshake: {
      auth: { csrfToken: string; takeover?: boolean; invitationIntent?: string; receipt?: unknown };
    },
  ) {
    super();
  }
  disconnect() {
    this.online = false;
    this.emit("disconnect");
  }
  send(input: unknown) {
    return new Promise<unknown>((resolve, reject) => {
      if (!this.emit(roomEvents.command, input, resolve)) reject(Error("未登记命令处理器"));
    });
  }
}
let authorize: (peer: Peer, next: (error?: Error) => void) => void;
let accept: (peer: Peer) => void;
vi.mock("socket.io", () => ({
  Server: class {
    engine = { close() {} };
    use(fn: typeof authorize) {
      authorize = fn;
    }
    on(event: string, fn: typeof accept) {
      expect(event).toBe("connection");
      accept = fn;
    }
    disconnectSockets() {}
  },
}));

async function onlineChess() {
  // 这一组专测上游明确失权和故障的处理，禁用成功资格复用。
  const h = fixture(true, 1, 0);
  const page = browser(h);
  await page.login();
  const gate = await chessGate(h, page);
  const online = await gate.connect();
  expect(gate.proof).not.toHaveBeenCalled();
  return { h, page, ...gate, online };
}

async function attachChess(
  h: ReturnType<typeof fixture>,
  page: ReturnType<typeof browser>,
  factory: FreeFactory,
  rooms: RoomJournal,
  discord?: Services["discord"],
) {
  const { verify, auth } = page.handshake();
  const app = Fastify();
  app.register(cookie);
  onTestFinished(async () => {
    await app.close();
  });
  const gate = mountRooms(
    app,
    readConfig({
      NODE_ENV: "test",
      LOCAL_PG_PASSWORD: "a".repeat(48),
      LOCAL_REDIS_PASSWORD: "b".repeat(48),
    }),
    {
      auth: h.store,
      sessionChecks: h.sessionChecks,
      check: async () => {},
      close: async () => {},
      rooms,
      ...(discord ? { discord } : {}),
    },
    auth,
    undefined,
    factory,
  );
  page.renew.mockImplementation(gate.renew);
  gate.initialize(verify);
  await app.ready();
  expect(app.server.listening).toBe(false);
  async function connect(
    { cookie: header, csrf } = page.handshake(),
    takeover = false,
    invitationIntent?: string,
    receipt?: unknown,
  ) {
    const peer = new Peer(
      { headers: { cookie: header } },
      {
        auth: {
          csrfToken: csrf,
          takeover,
          ...(invitationIntent ? { invitationIntent } : {}),
          ...(receipt !== undefined ? { receipt } : {}),
        },
      },
    );
    await new Promise<void>((resolve, reject) =>
      authorize(peer, (e) => (e ? reject(e) : resolve())),
    );
    const initial = once(peer, roomEvents.state);
    accept(peer);
    return { peer, initial: await initial };
  }
  return { connect, join: gate.join };
}

async function chessGate(h: ReturnType<typeof fixture>, page: ReturnType<typeof browser>) {
  const proof = vi.spyOn(page.handshake().auth, "originalSeat");
  const room = {
    game: "x1",
    roomId: "test-room",
    readyEpoch: 1,
    gameId: "test-game",
    phase: "playing",
    self: 0,
  } as const;
  const ctx = { now: 0, random: () => 0 };
  let state = xiangqi.init(
    { gameId: room.gameId, ruleVersion: "X1", clock: "standard" },
    ctx,
  ).state;
  const command = vi.fn<ReturnType<FreeFactory>["command"]>(async (player, input, current) => {
    if (!current() || player.id !== "fixture") throw Error("非当前连接");
    const next = reduceXiangqiAct(state, { ...room, mode: "free", seat: room.self }, input, {
      ...ctx,
      now: 1,
    });
    if (!next) return { ok: false, code: "BAD_COMMAND" };
    state = next.state;
    return { ok: true, room };
  });
  const runtime: ReturnType<FreeFactory> = {
    start: async () => {},
    pause: async () => {},
    pulse: async () => {},
    presence: async () => {},
    joinDigest: async () => false,
    onChange: () => {},
    view: () => room,
    publishableView: () => room,
    command,
  };
  const gate = await attachChess(h, page, () => runtime, {
    load: async () => [],
    save: async () => {},
    receipt: async () => null,
  });
  async function connect(session = page.handshake()) {
    const { peer, initial } = await gate.connect(session);
    expect(initial).toEqual([room]);
    return peer;
  }
  const ids = { roomId: room.roomId, gameId: room.gameId };
  const move = {
    ...ids,
    type: "act",
    actionId: "move",
    expectedVersion: state.version,
    action: { type: "move", from: "h2", to: "e2" },
  };
  return {
    proof,
    command,
    connect,
    runtime,
    ids,
    move,
    version: () => state.version,
  };
}

it.each(["ROLE_REQUIRED", "AUTH_UNAVAILABLE"] as const)("在线象棋资格复核（%s）", async (code) => {
  const { h, page, proof, command, connect, online, ids, move, version } = await onlineChess();
  if (code === "ROLE_REQUIRED") h.member.roles = [];
  else h.member.unavailable = true;
  const { response } = await page.visit(api.session);
  expect(response.status).toBe(code === "ROLE_REQUIRED" ? 403 : 503);
  expect(await response.json()).toMatchObject({ error: { code } });
  h.transport.mockClear();
  expect(await online.send({ ...ids, type: "again", readyEpoch: 1, actionId: "again" })).toEqual({
    ok: false,
    code: "UNAUTHORIZED",
  });
  expect(command).not.toHaveBeenCalled();
  if (code === "ROLE_REQUIRED") expect(h.transport).not.toHaveBeenCalled();
  else
    expect(h.transport.mock.calls.some(([url]) => url.endsWith("/guilds/111/member"))).toBe(true);
  h.transport.mockClear();
  // 记录当前分发边界。普通撤组或查询失败没有使本地会话失效，在局动作仍到达象棋规则。
  expect(await online.send(move)).toMatchObject({ ok: true });
  expect(version()).toBeGreaterThan(move.expectedVersion);
  expect(h.transport).not.toHaveBeenCalled();
  expect(command).toHaveBeenCalledOnce();
  online.disconnect();
  const limited = await connect();
  expect(await limited.send({ ...ids, type: "again", readyEpoch: 1, actionId: "blocked" })).toEqual(
    { ok: false, code: "UNAUTHORIZED" },
  );
  expect(command).toHaveBeenCalledOnce();
  limited.disconnect();
  expect(proof).toHaveBeenCalledOnce();
  h.member.unavailable = false;
  h.member.roles = ["11"];
  const current = await connect();
  expect(current.connected).toBe(true);
  // 对照：会话失效后，即使连接未断，也必须在进入房间前拒绝后续动作。
  expect((await page.visit(api.logout, "POST")).response.status).toBe(200);
  expect(
    await current.send({
      ...move,
      expectedVersion: version(),
      actionId: "after-logout",
      action: { type: "resign" },
    }),
  ).toEqual({ ok: false, code: "UNAUTHORIZED" });
  expect(command).toHaveBeenCalledOnce();
  current.disconnect();
});

it("原席已通过握手但尚未上线，确认撤权立即取消登记", async () => {
  const { h, page, proof, runtime, online } = await onlineChess();
  online.disconnect();
  h.member.roles = [];
  const { cookie: header, csrf } = page.handshake();
  const pending = new Peer({ headers: { cookie: header } }, { auth: { csrfToken: csrf } });
  const frame = vi.fn();
  pending.on(roomEvents.state, frame);
  await new Promise<void>((resolve, reject) =>
    authorize(pending, (error) => (error ? reject(error) : resolve())),
  );
  expect(proof).toHaveBeenCalledOnce();
  const presence = vi.spyOn(runtime, "presence");
  const revoke = h.store.revokeUpstream;
  if (!revoke) throw Error("缺少撤销入口");
  h.store.revokeUpstream = async (key) => {
    accept(pending);
    await new Promise<void>((done) => setImmediate(done));
    return revoke(key);
  };
  h.transport.mockResolvedValueOnce(new Response(null, { status: 401 }));
  expect((await page.visit(api.session)).response.status).toBe(401);
  expect(pending.connected).toBe(false);
  expect(presence).not.toHaveBeenCalled();
  expect(frame).not.toHaveBeenCalled();
});

async function guestConfirmation(type: "ready" | "again", host: Peer, guest: Peer) {
  const { roomId, readyEpoch } = await chessRoom(host);
  const ready = { type: "ready", ready: true, roomId, readyEpoch, gameId: null };
  let confirm:
    | typeof ready
    | { type: "again"; roomId: string; gameId: string | null; readyEpoch: number };
  if (type === "again") {
    await chessRoom(host, { ...ready, actionId: randomUUID() });
    const started = await chessRoom(guest, { ...ready, actionId: randomUUID() });
    const ended = await chessRoom(host, {
      type: "act",
      roomId,
      gameId: started.gameId,
      actionId: randomUUID(),
      expectedVersion: 1,
      action: { type: "resign" },
    });
    expect(ended).toMatchObject({
      phase: "finished",
      summary: "本局落败",
      gameId: started.gameId,
    });
    confirm = { type, roomId, gameId: ended.gameId, readyEpoch: ended.readyEpoch };
  } else confirm = ready;
  await chessRoom(guest, { ...confirm, actionId: randomUUID() });
  return confirm;
}

it.each([
  ["ready", "撤权"],
  ["ready", "注销"],
  ["ready", "续签落库时注销"],
  ["again", "续签落库时注销"],
  ["ready", "重签后注销"],
  ["again", "重签后注销"],
] as const)("%s 后棋友%s，重新接管不继承旧意向", async (type, cause) => {
  const { h, host, guest, page, connect } = await fullChess(undefined, 0);
  const confirm = await guestConfirmation(type, host, guest);
  const request = (readyEpoch: number) => ({ ...confirm, readyEpoch, actionId: randomUUID() });
  const before = await chessRoom(guest);
  expect(before).toMatchObject({ members: [{ ready: false }, { ready: true }] });
  if (cause === "续签落库时注销") {
    const old = [...h.sessions.values()].find((s) => s.accountId === "guest");
    if (!old) throw Error("缺少受邀席会话");
    h.enableRenewal(old.idleUntil - 15 * 60_000 + 1);
    const rotate = h.store.rotate;
    h.store.rotate = async (...args) => {
      const stored = await rotate(...args);
      expect(stored).toBe(true);
      expect((await page.visit(api.logout, "POST")).response.status).toBe(200);
      return stored;
    };
    const reply = await page.visit(api.session);
    expect(reply.response.status).toBe(401);
    expect(reply.names).toEqual([]);
    expect([...h.sessions.values()].map((s) => s.accountId)).toEqual(["fixture"]);
  } else if (cause === "重签后注销") {
    // 另一浏览器单独登录及退出不影响原席。原浏览器多次重签后才注销。
    const original = new Map(page.jar);
    page.jar.clear();
    await page.login(undefined, "guest-code");
    expect((await page.visit(api.logout, "POST")).response.status).toBe(200);
    expect(guest.connected).toBe(true);
    expect(await chessRoom(guest)).toEqual(before);
    for (const entry of original) page.jar.set(...entry);
    for (let i = 0; i < 2; i++) {
      const signed = await page.login(undefined, "guest-code");
      expect(signed.names).toContain("od_session");
    }
    expect(guest.connected).toBe(true);
    expect((await page.visit(api.logout, "POST")).response.status).toBe(200);
  } else if (cause === "注销") {
    expect((await page.visit(api.logout, "POST")).response.status).toBe(200);
  } else {
    h.transport.mockResolvedValueOnce(new Response(null, { status: 401 }));
    expect((await page.visit(api.session)).response.status).toBe(401);
  }
  expect(guest.connected).toBe(false);
  await page.login(undefined, "guest-code");
  const current = await connect(true);
  const after = await chessRoom(current);
  expect(after.readyEpoch).toBe(before.readyEpoch + 1);
  expect(after).toMatchObject({ members: [{ ready: false }, { ready: false }] });
  expect(await host.send(request(before.readyEpoch))).toEqual({ ok: false, code: "STALE" });
  expect(await chessRoom(host, request(after.readyEpoch))).toMatchObject({
    phase: type === "ready" ? "waiting" : "finished",
  });
  expect(await chessRoom(current, request(after.readyEpoch))).toMatchObject({ phase: "playing" });
  current.disconnect();
  host.disconnect();
});

it("在线象棋成员查询 401 后旧端停止收发，同户新授权续接原席", async () => {
  const { h, page, proof, command, connect, online, runtime, move, version } = await onlineChess();
  const stale = page.handshake();
  // 只模拟当前摘要失效。另一个浏览器重新登录，残留 Cookie 换签顺序由存储专项验证。
  const revoke = vi.fn(async (hash: string) => h.sessions.delete(hash));
  h.store.revokeUpstream = revoke;
  h.transport.mockClear();
  h.transport
    .mockResolvedValueOnce(Response.json({ id: userId, username: "隔离玩家" }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }));
  const { response, names } = await page.visit(api.session);
  expect(response.status).toBe(401);
  expect(await response.json()).toMatchObject({ error: { code: "SESSION_EXPIRED" } });
  expect(names).toEqual([]);
  expect(h.transport.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
    "/api/v10/users/@me",
    "/api/v10/users/@me/guilds/111/member",
  ]);
  expect(revoke.mock.calls.length).toBe(1);
  expect(h.sessions.size).toBe(0);

  // 旧连接尚未断开时也不能读房或落子，下一次房间变更只断开，不交付投影。
  expect(online.connected).toBe(true);
  for (const input of [{ type: "sync" }, move])
    expect(await online.send(input)).toEqual({ ok: false, code: "UNAUTHORIZED" });
  expect(command).not.toHaveBeenCalled();
  expect(version()).toBe(move.expectedVersion);
  const sent = vi.fn();
  online.on(roomEvents.state, sent);
  const closed = once(online, "disconnect");
  runtime.onChange(["fixture"]);
  await closed;
  expect(online.connected).toBe(false);
  expect(sent).not.toHaveBeenCalled();

  page.jar.clear();
  expect((await page.login()).names).toEqual(["od_notice", "od_session"]);
  h.transport.mockClear();
  h.read.mockClear();
  await expect(connect(stale)).rejects.toThrow("未授权");
  expect(h.read.mock.calls.length).toBe(1);
  expect(h.read.mock.calls[0]?.[0] === revoke.mock.calls[0]?.[0]).toBe(true);
  expect(h.transport.mock.calls.length).toBe(0);
  expect(proof.mock.calls.length).toBe(0);
  const current = await connect();
  expect(await current.send(move)).toMatchObject({ ok: true });
  expect(version()).toBe(move.expectedVersion + 1);
  expect(command).toHaveBeenCalledOnce();
  current.disconnect();
});

function signalOnce() {
  const events = new EventEmitter();
  return { promise: once(events, "ready"), resolve: () => events.emit("ready") };
}

it.each(["推送", "同步"])("本地身份读取未返回时已注销，象棋旧端不接收%s", async (path) => {
  const { h, page, online, runtime, command } = await onlineChess();
  const started = signalOnce();
  const resume = signalOnce();
  h.read.mockImplementationOnce(async (key) => {
    const earlier = await h.readSession(key);
    started.resolve();
    await resume.promise;
    return earlier;
  });
  const sync = path === "同步";
  const done = sync
    ? online.send({ type: "sync" })
    : Promise.race([
        once(online, "disconnect").then(() => "断开"),
        once(online, roomEvents.state).then(() => "错误交付"),
      ]);
  if (!sync) runtime.onChange(["fixture"]);
  try {
    await started.promise;
    expect((await page.visit(api.logout, "POST")).response.status).toBe(200);
    expect(h.sessions.size).toBe(0);
  } finally {
    resume.resolve();
  }
  expect(await done).toEqual(sync ? { ok: false, code: "UNAUTHORIZED" } : "断开");
  expect(command).not.toHaveBeenCalled();
  if (online.connected) online.disconnect();
});

// 复用实际房间。单席在局夹具不会触发全桌 eligible 或空房同步。
async function chessLobby(
  queued?: () => void,
  guestSeconds = 3600,
  maxAge?: number,
  discord?: Services["discord"],
) {
  const h = fixture(true, 2, maxAge);
  h.guestGrant.seconds = guestSeconds;
  const page = browser(h);
  const changes: RoomChange[] = [];
  const rooms: RoomJournal = {
    async load() {
      return [];
    },
    async save(change) {
      changes.push(structuredClone(change));
    },
    async receipt(owner, actionId) {
      return (
        changes.flatMap((c) => c.receipts).find((r) => r.owner === owner && r.actionId === actionId)
          ?.digest ?? null
      );
    },
  };
  const runtime = "../four/runtime.mjs";
  const { launchRooms, launchPort } = await import(runtime);
  const plan = {
    game: "x1",
    count: 2,
    input: (gameId: string) => ({ gameId, ruleVersion: "X1", clock: "standard" }),
  };
  const factory: FreeFactory = launchRooms(
    plan,
    launchPort(plan, await import("@odysseia/xiangqi")),
  );
  const observed: FreeFactory = (...args) => {
    const room = factory(...args);
    if (queued) {
      const join = room.joinDigest.bind(room);
      vi.spyOn(room, "joinDigest").mockImplementation((...input) => {
        const result = join(...input);
        queued();
        return result;
      });
    }
    return room;
  };
  const gate = await attachChess(h, page, observed, rooms, discord);
  page.join.mockImplementation(gate.join);
  const connect = async (
    takeover = false,
    input = page.handshake(),
    invitationIntent?: string,
    receipt?: unknown,
  ) => (await gate.connect(input, takeover, invitationIntent, receipt)).peer;
  return { h, page, changes, rooms, connect };
}

it("私服象棋先组齐再登录，个人查座、双方准备落子和短断恢复不重复外呼", async () => {
  const guildId = "111";
  const channelId = "700";
  let serial = 0;
  let index: PrivateDirectory | undefined;
  let revision: string | null = "normal";
  const entry = friendEntry({
    entryRevision: () => revision,
    origin: site,
    guildId,
    allowed: (channel) => channel === channelId,
    store: entryMemory(Date.now, async (id) =>
      id === userId ? "fixture" : id === guestId ? "guest" : null,
    ),
  });
  const { page, connect, h } = await chessLobby(undefined, undefined, undefined, {
    entry,
    async listen(directory) {
      index = directory;
      return async () => {
        index = undefined;
      };
    },
  });
  // 只替换 Discord 消息收发、存储和传输，使用实际账号映射、房间目录和入座队列。
  function request(actorId: string, op: string, fields: Record<string, string> = {}) {
    if (!index) throw Error("未接入本机房间服务");
    return entry.request(
      { guildId, channelId, actorId, op, interactionId: String(++serial), ...fields },
      index,
    );
  }
  async function enter(link: string | undefined, code: string) {
    if (!link) throw Error("未取得本人房间入口");
    const locator = new URLSearchParams(new URL(link).hash.slice(1)).get("locator");
    await page.bootstrap();
    const located = await page.visit(api.locate, "POST", { version: 1, locator });
    expect(located.response.status).toBe(200);
    const ref = (await located.response.json()).invitationRef;
    const back = await page.login(ref, code);
    expect(back.response.headers.get("location")).toBe(site + "/invite");
    h.transport.mockClear();
    await page.bootstrap();
    const check = await page.visit(api.session, "GET", undefined, "seat");
    const { invitationIntent } = await check.response.json();
    expect(invitationIntent).toMatch(/^[\w-]{43}$/);
    const peer = await connect(false, page.handshake(), invitationIntent);
    expect(await peer.send({ type: "sync" })).toMatchObject({
      ok: true,
      room: null,
      viaDiscord: true,
    });
    const restore = await page.visit(api.restore, "POST", undefined, ref + "." + invitationIntent);
    expect(restore.response.status).toBe(200);
    expect(h.transport).not.toHaveBeenCalled();
    return peer;
  }

  const open = await request(userId, "create", { game: "x1" });
  expect(open.team?.memberIds).toEqual([userId]);
  const offer = await request(userId, "invite", { targetId: guestId });
  expect(offer).toMatchObject({ status: "invited", members: 1, capacity: 2 });
  expect(offer.link).toBeUndefined();
  const joined = await request(guestId, "join");
  expect(joined.team).toMatchObject({ hostId: userId, memberIds: [userId, guestId] });
  expect(await request(userId, "mine")).toMatchObject({ members: 2, online: 0, playing: 0 });
  expect(await h.store.account(userId)).toBeNull();
  expect(await h.store.account(guestId)).toBeNull();
  const host = await enter(open.link, "sample-code");
  const waiting = await chessRoom(host);
  expect(waiting).toMatchObject({ self: 0, locator: null, gameId: null });
  expect(waiting).toMatchObject({ members: [{ online: true }, { online: false }] });
  page.jar.clear();
  const guest = await enter(joined.link, "guest-code");
  const room = await chessRoom(guest);
  expect(room).toMatchObject({ roomId: waiting.roomId, self: 1, locator: null });
  expect(await request(userId, "mine")).toMatchObject({ members: 2, capacity: 2, waiting: 1 });
  const { roomId, readyEpoch } = room;
  const ready = () => ({
    type: "ready",
    ready: true,
    roomId,
    gameId: null,
    readyEpoch,
    actionId: randomUUID(),
  });
  await chessRoom(host, ready());
  revision = null;
  expect(await guest.send(ready())).toEqual({ ok: false, code: "ROOM_UNAVAILABLE" });
  expect(await chessRoom(host, { ...ready(), ready: false })).toMatchObject({ gameId: null });
  revision = "open:after";
  await chessRoom(host, ready());
  const { frame, gameId } = await chessRoom(guest, ready());
  if (!frame || !gameId) throw Error("好友桌未开局");
  revision = null;
  const red = frame.view.red === 0 ? host : guest;
  expect(
    await red.send({
      type: "act",
      roomId,
      gameId,
      expectedVersion: 1,
      actionId: randomUUID(),
      action: { type: "move", from: "b2", to: "e2" },
    }),
  ).toMatchObject({ ok: true, room: { gameId, stateVersion: 2 } });
  guest.disconnect();
  await page.bootstrap();
  const resumed = await connect();
  expect(await chessRoom(resumed)).toMatchObject({ roomId, gameId, self: 1, stateVersion: 2 });
  expect(await request(guestId, "mine")).toMatchObject({ playing: 1, waiting: 0, online: 2 });
  expect(h.transport).not.toHaveBeenCalled();
  host.disconnect();
  resumed.disconnect();
});

// 复用隔离握手与实际空房同步，只核上游调用。这里的单桌工厂不验证正式四桌的限流回包。
it.each(["首服", "次服", "次服限流"])("入厅分段核验与退避（%s）", async (mode) => {
  const start = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(start);
  onTestFinished(() => {
    clock.mockRestore();
  });
  const { h, page, changes, connect } = await chessLobby(
    undefined,
    undefined,
    mode === "次服限流" ? 1 : undefined,
  );
  const me = "/api/v10/users/@me";
  const first = `${me}/guilds/111/member`;
  const second = `${me}/guilds/222/member`;
  const round = mode === "首服" ? [me, first] : [me, first, second];
  const send = h.transport.getMockImplementation();
  if (!send) throw Error("缺少合成上游");
  let limited = false;
  if (mode !== "首服") h.member.roles = [];
  h.transport.mockImplementation(async (url, options) => {
    if (new URL(url).pathname !== second) return send(url, options);
    return limited
      ? Response.json({ retry_after: 287 }, { status: 429 })
      : Response.json({ roles: ["22"] });
  });
  function check(paths: string[]) {
    expect(h.transport.mock.calls.map(([url]) => new URL(url).pathname)).toEqual(paths);
    h.transport.mockClear();
  }

  expect((await page.login()).names).toEqual(["od_notice", "od_session"]);
  check(["/api/oauth2/token", ...round]);
  const issued = h.sessions.values().next().value;
  expect((await page.visit(api.session)).response.status).toBe(200);
  check([]);
  await page.bootstrap();
  check([]);

  if (mode === "次服限流") {
    clock.mockReturnValue(start + 1000); // 首次资格到期才请求上游。
    limited = true;
    await expect(connect()).rejects.toThrow("未授权");
    check(round);
    limited = false;
    expect(h.sessions.size).toBe(1);
    // 故意在截止前一毫秒再次提交握手，验证服务端连前置本人请求也不会重复。
    clock.mockReturnValue(start + 287_999);
    await page.bootstrap();
    await expect(connect()).rejects.toThrow("未授权");
    check([]);
    clock.mockReturnValue(start + 288_000);
    await page.bootstrap();
    check([]);
  }

  const peer = await connect();
  check(mode === "次服限流" ? round : []);
  expect(await peer.send({ type: "sync" })).toEqual({ ok: true, room: null, scope: "full" });
  check([]);
  expect(h.issue.mock.calls.length).toBe(1);
  expect(h.sessions.size).toBe(1);
  expect(h.sessions.values().next().value === issued).toBe(true);
  expect(changes).toHaveLength(0);
  peer.disconnect();
});

async function invitedChess(queued?: () => void, guestSeconds = 3600, maxAge?: number) {
  const { h, page, changes, rooms, connect } = await chessLobby(queued, guestSeconds, maxAge);
  await page.login();
  const host = await connect();
  const created = await chessRoom(host, {
    type: "create",
    mode: "free",
    game: "x1",
    preset: "standard",
    actionId: randomUUID(),
  });
  // 房主已独立握手。受邀席从空白 Cookie 开始，后面只对受邀席重新授权。
  const hostJar = new Map(page.jar);
  page.jar.clear();
  await page.bootstrap();
  const located = await page.visit(api.locate, "POST", { version: 1, locator: created.locator });
  const ref = (await located.response.json()).invitationRef;
  expect(located.response.status).toBe(200);
  await page.login(ref, "guest-code");
  return { h, page, changes, rooms, host, connect, ref, hostJar };
}

async function fullChess(guestSeconds?: number, maxAge?: number) {
  const { h, page, changes, rooms, host, connect, ref, hostJar } = await invitedChess(
    undefined,
    guestSeconds,
    maxAge,
  );
  expect((await page.visit(api.restore, "POST", undefined, ref)).response.status).toBe(200);
  const guest = await connect();
  return { h, page, changes, rooms, host, guest, connect, hostJar };
}

async function chessRoom(peer: Peer, input: object = { type: "sync" }) {
  const reply = await peer.send(input);
  expect(reply).toMatchObject({
    ok: true,
    room: { game: "x1", roomId: expect.any(String), readyEpoch: expect.any(Number) },
  });
  return (
    reply as {
      room: {
        roomId: string;
        locator: string | null;
        gameId: string | null;
        readyEpoch: number;
        epoch: number;
        version: number;
        frame?: XiangqiFrame & { clock: { deadline: number | null } };
      };
    }
  ).room;
}

it("推送暂不可用只通知原连接重连，不判定撤权", async () => {
  const { h, online, runtime } = await onlineChess();
  h.transport.mockClear();
  vi.spyOn(runtime, "publishableView").mockImplementationOnce(() => {
    throw Error("模拟临时读取异常");
  });
  const ended = once(online, "room:ended");
  runtime.onChange(["fixture"]);
  expect(await ended).toEqual(["unavailable"]);
  expect(online.connected).toBe(false);
  expect(h.transport).not.toHaveBeenCalled();
});

it("回执只在本人新连接的首次同步读取，接管、撤权各自通知原端，绝不重发操作", async () => {
  const { h, page, changes, rooms, guest, connect } = await fullChess();
  const { roomId, readyEpoch } = await chessRoom(guest);
  const actionId = randomUUID();
  await chessRoom(guest, {
    type: "ready",
    roomId,
    readyEpoch,
    actionId,
    ready: true,
    gameId: null,
  });
  const other = changes.find((c) => c.receipts[0]?.owner === "fixture")?.receipts[0]?.actionId;
  if (!other) throw Error("缺少房主的建房回执");
  const lookup = vi.spyOn(rooms, "receipt");
  h.transport.mockClear();
  const messages: unknown[][] = [];
  guest.on("room:ended", (...args) => messages.push(args));
  const resume = async (receipt: unknown) => connect(true, page.handshake(), undefined, receipt);
  const first = await resume(actionId);
  expect(messages).toEqual([["takeover"]]);
  const sync = { type: "sync" };
  expect(await first.send(sync)).toMatchObject({
    ok: true,
    receipt: "confirmed",
    room: { roomId },
  });
  expect(lookup.mock.calls).toEqual([["guest", actionId]]);
  expect(await first.send(sync)).not.toHaveProperty("receipt");
  const next = await resume(other);
  expect(await next.send(sync)).toMatchObject({ ok: true, receipt: "missing", room: { roomId } });
  expect(lookup.mock.calls).toEqual([
    ["guest", actionId],
    ["guest", other],
  ]);
  const malformed = await resume({ owner: "fixture", actionId: other });
  expect(await malformed.send(sync)).not.toHaveProperty("receipt");
  expect(lookup).toHaveBeenCalledTimes(2);
  lookup.mockRejectedValueOnce(Error("回执存储暂不可用"));
  const retry = await resume(actionId);
  const state = await retry.send(sync);
  expect(state).toMatchObject({ ok: true, room: { roomId } });
  expect(state).not.toHaveProperty("receipt");
  expect(changes.filter((c) => c.receipts.some((r) => r.actionId === actionId))).toHaveLength(1);
  expect(h.transport).not.toHaveBeenCalled();
  retry.on("room:ended", (...args) => messages.push(args));
  expect((await page.visit(api.logout, "POST")).response.status).toBe(200);
  expect(messages).toEqual([["takeover"], ["revoked"]]);
});

it("象棋双席连续两局将死，短断、换端、跨空闲期限操作及离席新建均不重复外呼", async () => {
  const checkmate = readFileSync(
    new URL("../../../tests/free-v2-08/checkmate.txt", import.meta.url),
    "utf8",
  )
    .trim()
    .split(/\s+/);
  expect(checkmate).toHaveLength(23);
  let now = Date.now();
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  onTestFinished(() => {
    clock.mockRestore();
  });
  const { host, guest, hostJar, page, h, connect, changes } = await fullChess();
  const rotations = h.enableRenewal();
  h.transport.mockClear();
  let visitor = guest;
  let room = await chessRoom(host);
  const { roomId } = room;
  // 首局前保持在线等候。两盘用同一条棋谱，不同局色先从各自首帧取得。
  now += 14 * 60_000 + 30_000;
  for (const first of [true, false]) {
    const { gameId: previous, readyEpoch } = room;
    const intent = first ? { type: "ready", ready: true } : { type: "again" };
    const confirm = () => ({
      ...intent,
      roomId,
      gameId: previous,
      readyEpoch,
      actionId: randomUUID(),
    });
    expect((await chessRoom(host, confirm())).gameId).toBe(previous);
    room = await chessRoom(visitor, confirm());
    const { gameId, frame } = room;
    if (!gameId || !frame) throw Error("缺少新局棋盘");
    expect(gameId).not.toBe(previous);
    const red = frame.view.red;
    for (const [ply, move] of checkmate.entries()) {
      now += 40_000;
      if (first && (ply === 6 || ply === 12)) {
        const takeover = ply === 12;
        if (!takeover) visitor.disconnect();
        await page.bootstrap();
        const prior = visitor;
        visitor = await connect(takeover);
        expect(prior.connected).toBe(false);
        expect(await chessRoom(visitor)).toMatchObject({
          roomId,
          gameId,
          self: 1,
          stateVersion: ply + 1,
        });
      }
      const player = ply % 2 === red ? host : visitor;
      const reply = await player.send({
        type: "act",
        roomId,
        gameId,
        actionId: randomUUID(),
        expectedVersion: ply + 1,
        action: { type: "move", from: move.slice(0, 2), to: move.slice(2) },
      });
      const next =
        ply + 1 === checkmate.length
          ? { phase: "finished" }
          : { phase: "playing", stateVersion: ply + 2 };
      expect(reply).toMatchObject({ ok: true, room: { gameId, ...next } });
      if (reply && typeof reply === "object" && "renew" in reply && reply.renew === true) {
        const cookies = player === host ? hostJar : page.jar;
        expect(
          (await page.visit(api.session, "GET", undefined, undefined, cookies)).response.status,
        ).toBe(200);
      }
    }
    for (const [seat, peer] of [host, visitor].entries()) {
      room = await chessRoom(peer);
      expect(room).toMatchObject({
        gameId,
        phase: "finished",
        summary: seat === red ? "本局获胜" : "本局落败",
      });
    }
    const move = expect.objectContaining({ kind: "act", gameId });
    expect(changes.filter(({ event }) => move.asymmetricMatch(event))).toHaveLength(23);
  }
  expect(rotations()).toBe(4);
  for (const peer of [visitor, host])
    expect(
      await peer.send({ type: "leave", roomId, gameId: room.gameId, actionId: randomUUID() }),
    ).toMatchObject({ ok: true, room: null });
  const next = await chessRoom(host, {
    type: "create",
    mode: "free",
    game: "x1",
    preset: "standard",
    actionId: randomUUID(),
  });
  expect(next.roomId).not.toBe(roomId);
  expect(h.transport).not.toHaveBeenCalled();
  visitor.disconnect();
  host.disconnect();
}, 60_000);

async function guestMove(guestSeconds?: number) {
  const table = await playedChess(guestSeconds);
  const { red, host, guest, move, guestTurn } = table;
  if (red === host) await chessRoom(host, move(3, "e2", "b2"));
  const old = red === guest ? move(3, "e2", "b2") : move(4, "g7", "h9");
  return { ...table, old, ...(await guestTurn(old)) };
}

it.each(["注销", "换签"])("象棋双席查回执期间%s，旧连接不能落子，新连接可续走", async (change) => {
  const {
    h,
    page,
    changes,
    rooms,
    host,
    guest,
    connect,
    old,
    sameGame: original,
    advanced,
  } = await guestMove();
  const count = changes.length;
  const started = signalOnce();
  const resume = signalOnce();
  const receipt = rooms.receipt.bind(rooms);
  vi.spyOn(rooms, "receipt").mockImplementationOnce(async (id, key) => {
    if (id !== "guest" || key !== old.actionId) throw Error("查询与受邀席不符");
    started.resolve();
    await resume.promise;
    return receipt(id, key);
  });
  const done = Promise.race([guest.send(old), once(guest, "disconnect")]);
  try {
    await Promise.race([
      started.promise,
      done.then(() => {
        throw Error("未等待回执查询");
      }),
    ]);
    if (change === "注销") {
      expect((await page.visit(api.logout, "POST")).response.status).toBe(200);
    } else {
      expect((await page.login(undefined, "guest-code")).names).toEqual([
        "od_notice",
        "od_session",
      ]);
    }
    const previous = h.issue.mock.calls[1]?.[0].session.sessionHash;
    if (!previous) throw Error("缺少旧会话");
    expect(h.sessions.has(previous)).toBe(false);
    expect(guest.connected).toBe(true);
  } finally {
    resume.resolve();
  }
  const denied = await done;
  expect(changes.length).toBe(count);
  expect(await receipt("guest", old.actionId)).toBeNull();
  expect(denied).toEqual({ ok: false, code: "UNAUTHORIZED" });
  expect(await chessRoom(host)).toMatchObject(original);
  if (change === "注销") await page.login(undefined, "guest-code");
  const current = await connect(true);
  expect(guest.connected).toBe(false);
  expect(await chessRoom(current)).toMatchObject({ ...original, self: 1 });
  const fresh = { ...old, actionId: randomUUID() };
  expect(await chessRoom(current, fresh)).toMatchObject(advanced);
  expect(await chessRoom(host)).toMatchObject(advanced);
  expect(await receipt("guest", fresh.actionId)).toEqual(expect.any(String));
  expect(await receipt("guest", old.actionId)).toBeNull();
  host.disconnect();
  current.disconnect();
});

it.each([
  ["ready", "上游换签"],
  ["again", "上游换签"],
  ["ready", "终检换签"],
  ["again", "终检换签"],
  ["ready", "终检注销"],
  ["again", "终检注销"],
  ["ready", "自然到期"],
  ["again", "自然到期"],
] as const)(
  "象棋双席 %s 全桌复核等待期间棋友%s，原确认无写入，新确认仅开一局",
  async (type, change) => {
    const advance = change === "自然到期" ? sessionClock() : undefined;
    const logout = change === "终检注销";
    const { h, page, changes, rooms, host, guest, connect } = await fullChess(
      advance ? 30 : undefined,
      0, // 保留上游在途换签、撤权与终检的调度点。
    );
    const confirm = await guestConfirmation(type, host, guest);
    const { roomId } = confirm;
    const before = await chessRoom(host);
    expect(before).toMatchObject({
      phase: type === "again" ? "finished" : "waiting",
      gameId: confirm.gameId,
      members: [
        { seat: 0, ready: false, online: true },
        { seat: 1, ready: true, online: true },
      ],
    });
    const count = changes.length;
    const oldPush = vi.fn();
    const hostPush = vi.fn();
    guest.on(roomEvents.state, oldPush);
    host.on(roomEvents.state, hostPush);
    const old = { ...confirm, actionId: randomUUID() };
    const barrier = new EventEmitter();
    const signal = AbortSignal.timeout(3000);
    const waiting = once(barrier, "waiting", { signal });
    const checked = once(barrier, "checked", { signal });
    const upstream = h.transport.getMockImplementation();
    if (!upstream) throw Error("缺少合成上游");
    const checks = { host: 0, guest: 0 };
    const wait = async () => {
      const release = once(barrier, "release", { signal });
      barrier.emit("waiting");
      await release;
    };
    // 全桌成员资格通过后才进入本地终检。房主读库未返回，棋友已用旧会话通过终检。
    const local = change !== "上游换签";
    const read = h.readSession;
    let hold = false;
    h.read.mockImplementation(async (key) => {
      const row = await read(key);
      if (hold && row?.accountId === "fixture") {
        hold = false;
        await wait();
      }
      return row;
    });
    h.transport.mockImplementation(async (url, options) => {
      if (url.endsWith("/guilds/111/member")) {
        if (new Headers(options.headers).get("authorization") === "Bearer guest") {
          if (++checks.guest === 1)
            guest.once("checked", () => {
              if (local) guest.once("checked", () => barrier.emit("checked"));
              else barrier.emit("checked");
            });
        } else if (++checks.host === 2) {
          // 房主先单独复核，第二次才是全桌复核。
          if (local)
            host.once("checked", () => {
              hold = true;
            });
          else await wait();
        }
      }
      return upstream(url, options);
    });
    const pending = host.send(old);
    try {
      await Promise.race([
        Promise.all([waiting, checked]),
        pending.then(() => {
          throw Error("未完成双席核验便提前返回");
        }),
      ]);
      expect(checks).toEqual({ host: 2, guest: 1 });
      const previous = h.issue.mock.calls[1]?.[0].session.sessionHash;
      if (!previous || !h.sessions.has(previous)) throw Error("棋友旧会话缺失");
      if (advance) {
        advance(h, "guest");
      } else if (logout) {
        expect((await page.visit(api.logout, "POST")).response.status).toBe(200);
        expect(h.sessions.size).toBe(1);
      } else {
        expect((await page.login(undefined, "guest-code")).names).toEqual([
          "od_notice",
          "od_session",
        ]);
        expect(h.issue.mock.calls[2]?.[0].previousHash === previous).toBe(true);
        expect(h.sessions.size).toBe(2);
      }
      expect(h.sessions.has(previous)).toBe(!!advance);
      expect(host.connected).toBe(true);
      expect(guest.connected).toBe(!logout);
    } finally {
      barrier.emit("release");
    }
    const denied = await pending;
    // 本人的授权仍有效。房间尚不可开始时只能撤回提交锁，不能让客户端退出登录。
    expect(denied).toEqual({ ok: false, code: "ROOM_UNAVAILABLE" });
    expect(host.connected).toBe(true);
    expect(checks).toEqual({ host: 2, guest: logout || advance ? 1 : 2 });
    h.transport.mockImplementation(upstream);
    h.read.mockImplementation(read);
    const after = await chessRoom(host);
    if (logout) {
      expect(after).toMatchObject({
        roomId,
        gameId: before.gameId,
        readyEpoch: before.readyEpoch + 1,
        members: [
          { ready: false, online: true },
          { ready: false, online: false },
        ],
      });
      expect(changes.slice(count)).toMatchObject([{ event: { kind: "presence" }, receipts: [] }]);
      expect(hostPush.mock.calls).toMatchObject([[after]]);
    } else {
      expect(after).toEqual(before);
      expect(changes).toHaveLength(count);
      expect(hostPush).not.toHaveBeenCalled();
      expect(await guest.send({ type: "sync" })).toEqual({ ok: false, code: "UNAUTHORIZED" });
    }
    expect(oldPush.mock.calls.length).toBe(0);
    expect(await rooms.receipt("fixture", old.actionId)).toBeNull();

    if (advance) page.jar.delete("od_session");
    if (logout || advance) await page.login(undefined, "guest-code");
    const replacement = await connect(true);
    expect(guest.connected).toBe(false);
    if (logout) {
      expect(await host.send(old)).toEqual({ ok: false, code: "STALE" });
      const renewed = { ...confirm, readyEpoch: after.readyEpoch, actionId: randomUUID() };
      await chessRoom(replacement, renewed);
      expect(changes.slice(count + 1)).toMatchObject([
        { event: { kind: "presence" }, receipts: [] },
        { event: { kind: type }, receipts: [{ owner: "guest", actionId: renewed.actionId }] },
      ]);
      expect(hostPush).toHaveBeenCalledTimes(3);
      hostPush.mockClear();
    }
    const confirmed = await chessRoom(host);
    expect(confirmed).toEqual({
      ...before,
      version: before.version + (logout ? 3 : 0),
      readyEpoch: after.readyEpoch,
    });
    expect(await chessRoom(replacement)).toMatchObject({
      ...confirmed,
      self: 1,
      ...(type === "again" ? { summary: "本局获胜" } : {}),
    });
    const fresh = { ...confirm, readyEpoch: confirmed.readyEpoch, actionId: randomUUID() };
    const startAt = changes.length;
    const newPush = vi.fn();
    replacement.on(roomEvents.state, newPush);
    const started = await chessRoom(host, fresh);
    expect(started).toMatchObject({
      roomId,
      phase: "playing",
      self: 0,
      version: confirmed.version + 1,
      epoch: before.epoch + 1,
      stateVersion: 1,
      gameId: expect.any(String),
    });
    expect(started.gameId).not.toBe(before.gameId);
    const next = {
      roomId,
      gameId: started.gameId,
      epoch: started.epoch,
      stateVersion: 1,
      frame: { view: { line: [], turn: "red" } },
    };
    expect(await chessRoom(replacement)).toMatchObject({ ...next, self: 1 });
    expect(await chessRoom(host, fresh)).toMatchObject({ ...next, self: 0 });
    expect(changes.length).toBe(startAt + 1);
    expect(hostPush.mock.calls).toMatchObject([[{ ...next, self: 0 }]]);
    expect(newPush.mock.calls).toMatchObject([[{ ...next, self: 1 }]]);
    expect(oldPush.mock.calls.length).toBe(0);
    expect(changes[startAt]?.event).toMatchObject({
      kind: type,
      game: "x1",
      gameId: started.gameId,
      seq: 1,
    });
    expect(changes[startAt]?.receipts).toMatchObject([
      { owner: "fixture", actionId: fresh.actionId },
    ]);
    expect(await rooms.receipt("fixture", old.actionId)).toBeNull();
  },
);

it.each([
  ["撤组", 403, "ROOM_UNAVAILABLE"],
  ["会话换签", 401, "SESSION_EXPIRED"],
  ["更换身份组策略", 401, "SESSION_EXPIRED"],
] as const)("象棋准入变更（%s）后，最多保留原局且不能重复兑邀", async (change, status, code) => {
  const h = fixture(true, 1, change === "撤组" ? 0 : undefined);
  const page = browser(h);
  const locator = randomBytes(24).toString("base64url");
  async function locate() {
    await page.bootstrap();
    const { response } = await page.visit(api.locate, "POST", { version: 1, locator });
    expect(response.status).toBe(200);
    const ref: unknown = (await response.json()).invitationRef;
    if (typeof ref !== "string" || !/^[\w-]{43}$/.test(ref)) throw Error("未取得有效邀请引用");
    return ref;
  }
  let ref = await locate();
  const back = await page.login(ref);
  expect(back.response.headers.get("location")).toBe(`${site}/invite`);
  const old = page.jar.get("od_session");
  const initialHash = h.issue.mock.calls[0]?.[0].session.sessionHash;
  if (!old || !initialHash) throw Error("未签发初始会话");
  let successor: string | undefined;
  if (change === "撤组") h.member.roles = [];
  else if (change === "会话换签") {
    await page.login(ref);
    successor = page.jar.get("od_session");
    if (!successor || successor === old) throw Error("未换签后继会话");
    page.jar.set("od_session", old);
  } else {
    // 身份组规则按启动快照生效。重建预会话并重新定位，排除旧 CSRF 和引用错绑导致的拒绝。
    await page.restart(1, "33");
    ref = await locate();
  }

  const { connect, proof, command, version, move } = await chessGate(h, page);
  h.transport.mockClear();
  h.read.mockClear();
  if (change === "撤组") {
    const original = await connect();
    expect(await original.send({ type: "create" })).toEqual({ ok: false, code: "UNAUTHORIZED" });
    original.disconnect();
  } else await expect(connect()).rejects.toThrow("未授权");
  expect(h.read.mock.calls[0]?.[0] === initialHash).toBe(true);
  expect(proof.mock.calls.length).toBe(change === "撤组" ? 1 : 0);
  const restore = () => page.visit(api.restore, "POST", undefined, ref);
  for (let attempt = 0; attempt < 2; attempt++) {
    h.read.mockClear();
    const { response, names } = await restore();
    expect(h.read.mock.calls[0]?.[0] === initialHash).toBe(true);
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ ok: false, error: { code } });
    expect(response.headers.get("x-session-checked")).toBe(status === 401 ? "1" : null);
    expect(names).toEqual([]);
  }
  expect(command).not.toHaveBeenCalled();
  expect(version()).toBe(move.expectedVersion);
  expect(page.invitations.consume.mock.calls.length).toBe(0);
  expect(page.join.mock.calls.length).toBe(0);
  if (change !== "撤组") expect(h.transport.mock.calls.length).toBe(0);
  if (change === "更换身份组策略") return;

  // 同一原始引用仍在。重新获准或改用后继会话后，只有一次入席机会。
  h.member.roles = ["11"];
  if (successor) page.jar.set("od_session", successor);
  expect((await restore()).response.status).toBe(200);
  const duplicate = await restore();
  expect(duplicate.response.status).toBe(403);
  expect(await duplicate.response.json()).toMatchObject({ error: { code: "ROOM_UNAVAILABLE" } });
  expect(page.join.mock.calls.length).toBe(1);
  expect(page.join.mock.calls[0]?.[0] === createHash("sha256").update(locator).digest("hex")).toBe(
    true,
  );
  const current = await connect();
  expect(await current.send(move)).toMatchObject({ ok: true });
  expect(version()).toBe(move.expectedVersion + 1);
  expect(command).toHaveBeenCalledOnce();
  current.disconnect();
});

async function playedChess(guestSeconds?: number, maxAge?: number) {
  const table = await fullChess(guestSeconds, maxAge);
  const { host, guest } = table;
  const { roomId, readyEpoch } = await chessRoom(host);
  const ready = { type: "ready", ready: true, roomId, readyEpoch, gameId: null };
  await chessRoom(host, { ...ready, actionId: randomUUID() });
  const { gameId, epoch, frame } = await chessRoom(guest, { ...ready, actionId: randomUUID() });
  if (!gameId || !frame) throw Error("象棋未开局");
  const [red, black] = frame.view.red === 0 ? [host, guest] : [guest, host];
  const move = (expectedVersion: number, from: string, to: string) => ({
    type: "act",
    roomId,
    gameId,
    actionId: randomUUID(),
    expectedVersion,
    action: { type: "move", from, to },
  });
  await chessRoom(red, move(1, "b2", "e2"));
  await chessRoom(black, move(2, "h9", "g7"));

  async function guestTurn(next: ReturnType<typeof move>) {
    const before = await chessRoom(guest);
    if (!before.frame?.clock.deadline) throw Error("缺少在局棋钟");
    const { board, line, turn, legal, clocks } = before.frame.view;
    const idle = turn === "red" ? "black" : "red";
    expect(legal).toContainEqual({ from: next.action.from, to: next.action.to });
    const sameGame = {
      roomId,
      gameId,
      epoch,
      phase: "playing",
      stateVersion: next.expectedVersion,
      frame: {
        clock: { deadline: before.frame.clock.deadline },
        view: { board, line, turn, clocks: { [idle]: clocks[idle] } },
      },
    };
    const advanced = {
      roomId,
      gameId,
      epoch,
      stateVersion: next.expectedVersion + 1,
      frame: {
        view: { line: [...line, { from: next.action.from, to: next.action.to }], turn: idle },
      },
    };
    return { sameGame, advanced, version: before.version };
  }
  return { ...table, red, black, move, guestTurn };
}

// 固定授权和房间共同使用的墙钟，只在指定的异步边界推进。计时器仍由实际事件循环驱动。
function sessionClock() {
  const now = vi.spyOn(Date, "now").mockReturnValue(Date.now());
  onTestFinished(() => {
    now.mockRestore();
  });
  return (h: ReturnType<typeof fixture>, account: string, offset = 0) => {
    const row = [...h.sessions.values()].find((s) => s.accountId === account);
    if (!row) throw Error("测试会话缺失");
    now.mockReturnValue(Math.min(row.idleUntil, row.expiresAt) + offset);
  };
}

it.each([-1, 0, 1])("象棋查回执跨越会话自然截止 %i 毫秒，按写入前的身份裁决", async (offset) => {
  const advance = sessionClock();
  const { h, host, guest, old, changes, rooms, advanced, sameGame } = await guestMove(60);
  const count = changes.length;
  const receipt = rooms.receipt.bind(rooms);
  const previous = vi.spyOn(rooms, "receipt").mockImplementationOnce(async (id, key) => {
    const saved = await receipt(id, key);
    advance(h, "guest", offset);
    return saved;
  });
  const result = await guest.send(old);
  expect(previous).toHaveBeenCalledOnce();
  if (offset < 0) {
    expect(result).toMatchObject({ ok: true, room: advanced });
    expect(await receipt("guest", old.actionId)).toEqual(expect.any(String));
  } else {
    expect(result).toEqual({ ok: false, code: "UNAUTHORIZED" });
    expect(await receipt("guest", old.actionId)).toBeNull();
  }
  expect(changes).toHaveLength(count + Number(offset < 0));
  expect(await chessRoom(host)).toMatchObject(offset < 0 ? advanced : sameGame);
  guest.disconnect();
  host.disconnect();
});

it.each(["同步", "推送"])("象棋本地读取期间空闲截止，旧端不得接收%s", async (path) => {
  const advance = sessionClock();
  const { h, online, runtime, command } = await onlineChess();
  const record = [...h.sessions.values()][0];
  if (!record || record.idleUntil >= record.expiresAt) throw Error("缺少独立空闲截止");
  h.read.mockImplementationOnce(async (key) => {
    const previous = await h.readSession(key);
    advance(h, "fixture");
    return previous;
  });
  if (path === "同步") {
    expect(await online.send({ type: "sync" })).toEqual({ ok: false, code: "UNAUTHORIZED" });
  } else {
    const first = Promise.race([
      once(online, "disconnect").then(() => "断开"),
      once(online, roomEvents.state).then(() => "收到旧投影"),
    ]);
    runtime.onChange(["fixture"]);
    expect(await first).toBe("断开");
  }
  expect(command).not.toHaveBeenCalled();
  if (online.connected) online.disconnect();
});

it.each(["换签", "自然到期"])(
  "象棋已保存的落子在%s后只记一次，新连接原号重读不重复落子",
  async (mode) => {
    const advance = mode === "自然到期" ? sessionClock() : undefined;
    const { h, page, changes, rooms, host, guest, connect, old, advanced } = await guestMove(
      advance ? 60 : undefined,
    );
    const stored = signalOnce();
    const resume = signalOnce();
    const write = rooms.save.bind(rooms);
    vi.spyOn(rooms, "save").mockImplementationOnce(async (change) => {
      await write(change);
      stored.resolve();
      await resume.promise;
    });
    const received = vi.fn();
    guest.on(roomEvents.state, received);
    const done = Promise.race([guest.send(old), once(guest, "disconnect").then(() => "断开")]);
    try {
      await stored.promise;
      expect(await rooms.receipt("guest", old.actionId)).toEqual(expect.any(String));
      if (advance) {
        advance(h, "guest");
        page.jar.delete("od_session");
      }
      await page.login(undefined, "guest-code");
    } finally {
      resume.resolve();
    }
    const result = await done;
    if (result !== "断开") expect(result).toEqual({ ok: false, code: "UNAUTHORIZED" });
    expect(await chessRoom(host)).toMatchObject(advanced);
    const current = await connect(true);
    const count = changes.length;
    expect(await chessRoom(current, old)).toMatchObject(advanced);
    expect(changes).toHaveLength(count);
    const receipts = changes.flatMap((c) => c.receipts).filter((r) => r.actionId === old.actionId);
    expect(receipts).toHaveLength(1);
    expect(received).not.toHaveBeenCalled();
    current.disconnect();
    host.disconnect();
  },
);

// 经同一浏览器的 GET session 触发 inspect，不再走授权回调或主动调 rotate。
async function renewalChess(due = true) {
  const table = await guestMove();
  const { h, page } = table;
  const previous = [...h.sessions.values()].find((s) => s.accountId === "guest");
  const cookie = page.jar.get("od_session");
  if (!previous || !cookie) throw Error("缺少受邀席会话");
  const rotations = h.enableRenewal(previous.idleUntil - 15 * 60_000 + Number(due));
  const stale = page.handshake();
  const inspect = async () => {
    const { response, names } = await page.visit(api.session);
    expect(response.status).toBe(200);
    expect(names).toEqual(due ? ["od_session"] : []);
    expect(rotations()).toBe(Number(due));
    expect(h.issue.mock.calls.length).toBe(2);
    expect(h.sessions.size).toBe(2);
    expect(h.sessions.has(previous.sessionHash)).toBe(!due);
    expect(page.jar.get("od_session") !== cookie).toBe(due);
    expect(page.handshake().csrf === stale.csrf).toBe(true);
    const current = [...h.sessions.values()].find((s) => s.accountId === "guest");
    if (!current) throw Error("缺少复核后的受邀席会话");
    expect(current.expiresAt).toBe(previous.expiresAt);
    expect(current.idleUntil > previous.idleUntil).toBe(due);
  };
  return { ...table, inspect, stale };
}

function beforeReply(held: ReturnType<typeof signalOnce>, done: Promise<unknown>) {
  return Promise.race([
    held.promise,
    done.then(() => {
      throw Error("请求未到指定屏障");
    }),
  ]);
}

it.each(["重签回执前注销", "续签回执前注销", "重签交付后注销", "已重签未注销"])(
  "%s，旧页面不能消费邀请，同户独立登录仍可用",
  async (when) => {
    const logout = when !== "已重签未注销";
    const delivered = when === "重签交付后注销" || !logout;
    const h = fixture(true, 1, delivered ? 0 : 7200);
    const page = browser(h);
    await page.login();
    const independent = new Map(page.jar);
    page.jar.clear();
    await page.bootstrap();
    const locator = randomBytes(24).toString("base64url");
    const located = await page.visit(api.locate, "POST", { version: 1, locator });
    const { invitationRef: ref } = await located.response.json();
    await page.login(ref);
    const reading = signalOnce();
    const resume = signalOnce();
    const written = signalOnce();
    const reply = signalOnce();
    const account = h.store.account;
    const lookup = vi.spyOn(h.store, "account");
    // 已交付场景强制复核，停在上游成功后的第二次本地读取。
    if (delivered) lookup.mockImplementationOnce(account);
    lookup.mockImplementationOnce(async (id) => {
      const row = await account(id);
      reading.resolve();
      await resume.promise;
      return row;
    });
    async function hold<T>(write: Promise<T>) {
      const result = await write;
      written.resolve();
      await reply.promise;
      return result;
    }
    const restoring = page.visit(api.restore, "POST", undefined, ref, new Map(page.jar));
    try {
      await beforeReply(reading, restoring);
      const renew = when === "续签回执前注销";
      if (renew) {
        h.enableRenewal(Date.now() + 16 * 60_000);
        const rotate = h.store.rotate;
        h.store.rotate = (key, next) => hold(rotate(key, next));
      } else if (!delivered) {
        const issue = h.store.issue;
        h.store.issue = (input) => hold(issue(input));
      }
      const signing = renew ? page.visit(api.session) : page.login();
      if (delivered) expect((await signing).names).toContain("od_session");
      else await beforeReply(written, signing);
      if (logout) expect((await page.visit(api.logout, "POST")).response.status).toBe(200);
      resume.resolve();
      const restored = await restoring;
      reply.resolve();
      if (!delivered) expect((await signing).names).not.toContain("od_session");
      expect(restored.response.status).toBe(401);
      expect(page.invitations.consume).not.toHaveBeenCalled();
      expect(page.join).not.toHaveBeenCalled();
      expect(h.sessions.size).toBe(logout ? 1 : 2);
      if (!logout) expect((await page.visit(api.session)).response.status).toBe(200);
      const other = await page.visit(api.session, "GET", undefined, undefined, independent);
      expect(other.response.status).toBe(200);
    } finally {
      resume.resolve();
      reply.resolve();
    }
  },
);

it("另开首页和活跃续期保留原席，只有同步的空闲席按时失效", async () => {
  const start = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(start);
  onTestFinished(() => {
    clock.mockRestore();
  });
  const { h, page, host, guest, connect } = await fullChess();
  const rotations = h.enableRenewal();
  const stale = page.handshake();
  const { roomId } = await chessRoom(guest);
  h.transport.mockClear();
  const at = (minute: number) => clock.mockReturnValue(start + minute * 60_000);
  at(16);
  expect((await page.visit(api.session)).response.status).toBe(200);
  expect(rotations()).toBe(1);
  await expect(connect(true, stale)).rejects.toThrow("未授权");
  await page.bootstrap();
  await expect(connect()).rejects.toThrow("原席已在其他端连接");
  for (const minute of [16, 29, 30, 31, 45]) {
    at(minute);
    if (minute < 30) await chessRoom(host);
    if (minute === 30)
      expect(await host.send({ type: "sync" })).toMatchObject({ ok: false, code: "UNAUTHORIZED" });
    // 对照席空闲届满后会离桌。始终使用服务端给出的最新准备代次。
    const { readyEpoch } = await chessRoom(guest);
    const reply = await guest.send({
      type: "ready",
      ready: minute === 16 || minute === 30 || minute === 45,
      roomId,
      readyEpoch,
      gameId: null,
      actionId: randomUUID(),
    });
    expect(reply, String(minute)).toMatchObject({ ok: true, room: { roomId, self: 1 } });
    const due = !!reply && typeof reply === "object" && "renew" in reply && reply.renew === true;
    expect(due).toBe(minute === 45);
    if (due) expect((await page.visit(api.session)).response.status).toBe(200);
  }
  expect(rotations()).toBe(2);
  expect(h.transport).not.toHaveBeenCalled();
  expect(guest.connected).toBe(true);
  await chessRoom(guest);
  guest.disconnect();
  host.disconnect();
});

it("普通续签已写入时同户撤组，后继只保留本人原局，不能凭旧准备开新局", async () => {
  const { h, page, guest, host, old, advanced } = await renewalChess();
  const previous = page.jar.get("od_session");
  const rotate = h.store.rotate;
  h.store.rotate = async (...args) => {
    const stored = await rotate(...args);
    const restore = withdrawGuest(h);
    await page.login(undefined, "guest-code");
    restore();
    return stored;
  };
  const { response, names } = await page.visit(api.session);
  expect(response.status).toBe(403);
  expect(await response.json()).toMatchObject({ error: { code: "ROLE_REQUIRED" } });
  expect(names).toEqual(["od_session"]);
  expect(page.jar.get("od_session") !== previous).toBe(true);
  expect(await guest.send({ type: "sync" })).toMatchObject({ ok: true, scope: "original" });
  expect(await guest.send({ type: "again" })).toEqual({ ok: false, code: "UNAUTHORIZED" });
  expect(await chessRoom(guest, old)).toMatchObject({ ...advanced, self: 1 });
  expect(await chessRoom(host)).toMatchObject({ ...advanced, self: 0 });
  guest.disconnect();
  host.disconnect();
});

it("同浏览器复核剩余恰好十五分钟不续签，原连接可继续落子", async () => {
  const { guest, host, inspect, old, advanced } = await renewalChess(false);
  await inspect();
  expect(await chessRoom(guest, old)).toMatchObject({ ...advanced, self: 1 });
  expect(await chessRoom(host)).toMatchObject({ ...advanced, self: 0 });
  guest.disconnect();
  host.disconnect();
});

it.each(["身份首读", "查回执", "落子已保存"])(
  "同浏览器续签跨过%s，仍由原连接同步，显式换端重读不重复落子",
  async (phase) => {
    const { h, rooms, host, guest, changes, connect, inspect, stale, old, sameGame, advanced } =
      await renewalChess();
    const held = signalOnce();
    const resume = signalOnce();
    const count = changes.length;
    const stored = phase === "落子已保存";
    if (phase === "身份首读") {
      h.read.mockImplementationOnce(async (key) => {
        const row = await h.readSession(key);
        if (row?.accountId !== "guest") throw Error("未读到受邀席");
        held.resolve();
        await resume.promise;
        return row;
      });
    } else if (phase === "查回执") {
      const receipt = rooms.receipt.bind(rooms);
      vi.spyOn(rooms, "receipt").mockImplementationOnce(async (owner, id) => {
        if (owner !== "guest" || id !== old.actionId) throw Error("未查到指定动作");
        held.resolve();
        await resume.promise;
        return receipt(owner, id);
      });
    } else {
      const save = rooms.save.bind(rooms);
      vi.spyOn(rooms, "save").mockImplementationOnce(async (change) => {
        await save(change);
        held.resolve();
        await resume.promise;
      });
    }
    const pushed: unknown[] = [];
    guest.on(roomEvents.state, (state) => pushed.push(state));
    const done = Promise.race([guest.send(old), once(guest, "disconnect").then(() => "断开")]);
    try {
      await beforeReply(held, done);
      expect((await rooms.receipt("guest", old.actionId)) !== null).toBe(stored);
      await inspect();
    } finally {
      resume.resolve();
    }
    expect(await done).toEqual({ ok: false, code: "SESSION_CHANGED" });
    expect(guest.connected).toBe(true);
    expect(await chessRoom(guest)).toMatchObject({ ...(stored ? advanced : sameGame), self: 1 });
    if (!stored) expect(changes.length).toBe(count);
    expect((await rooms.receipt("guest", old.actionId)) !== null).toBe(stored);
    const rejected = await connect(true, stale).then(
      () => false,
      (e) => e instanceof Error && e.message === "未授权",
    );
    expect(rejected).toBe(true);
    // 原连接不需要接管。另一次显式换端后，旧连接不再收帧。
    expect(pushed).toHaveLength(Number(stored));
    if (stored) expect(pushed[0]).toMatchObject({ ...advanced, self: 1 });
    const current = await connect(true);
    expect(guest.connected).toBe(false);
    expect(await chessRoom(current)).toMatchObject({ ...(stored ? advanced : sameGame), self: 1 });
    const before = changes.length;
    expect(await chessRoom(current, old)).toMatchObject({ ...advanced, self: 1 });
    expect(changes.length).toBe(before + Number(!stored));
    expect(await chessRoom(host)).toMatchObject({ ...advanced, self: 0 });
    const receipts = changes.flatMap((c) => c.receipts).filter((r) => r.actionId === old.actionId);
    expect(receipts.length).toBe(1);
    expect(receipts[0]?.owner).toBe("guest");
    expect(pushed).toHaveLength(Number(stored));
    current.disconnect();
    host.disconnect();
  },
);

it("同浏览器旧摘要注销追及续签后继，截断同步终检但不撤销房主", async () => {
  const { h, page, host, guest, changes, connect, inspect, move, old, advanced } =
    await renewalChess();
  const started = signalOnce();
  const revoke = signalOnce();
  const remove = h.store.revoke;
  h.store.revoke = async (hash) => {
    started.resolve();
    await revoke.promise;
    return remove(hash);
  };
  // 先收到持旧 Cookie 的注销请求，等后继接管并读出同步结果后才提交删除。
  const logout = page.visit(api.logout, "POST");
  const held = signalOnce();
  const resume = signalOnce();
  try {
    await beforeReply(started, logout);
    await inspect();
    const current = await connect(true);
    expect(guest.connected).toBe(false);
    expect(await chessRoom(current, old)).toMatchObject({ ...advanced, self: 1 });
    const count = changes.length;
    h.read.mockImplementationOnce(h.readSession).mockImplementationOnce(async (key) => {
      const row = await h.readSession(key);
      if (row?.accountId !== "guest") throw Error("未读到后继会话");
      held.resolve();
      await resume.promise;
      return row;
    });
    const sync = current.send({ type: "sync" });
    await beforeReply(held, sync);
    revoke.resolve();
    expect((await logout).response.status).toBe(200);
    resume.resolve();
    expect(await sync).toEqual({ ok: false, code: "UNAUTHORIZED" });
    expect([...h.sessions.values()].map((s) => s.accountId)).toEqual(["fixture"]);
    const turn = await chessRoom(host);
    expect(turn).toMatchObject({ ...advanced, self: 0 });
    expect(changes.length).toBe(count);
    const legal = turn.frame?.view.legal?.[0];
    if (!legal) throw Error("房主没有合法应着");
    const reply = move(advanced.stateVersion, legal.from, legal.to);
    expect(await chessRoom(host, reply)).toMatchObject({ stateVersion: advanced.stateVersion + 1 });
    expect(changes[count]?.receipts[0]?.owner).toBe("fixture");
    host.disconnect();
  } finally {
    revoke.resolve();
    resume.resolve();
  }
});

it.each(["身份读取中", "等待接管", "握手断开", "自然到期"])(
  "象棋双席旧请求在%s失效，不能替换新连接",
  async (phase) => {
    const advance = phase === "自然到期" ? sessionClock() : undefined;
    const { page, h, changes, host, guest, connect } = await playedChess(advance ? 60 : undefined);
    const before = await chessRoom(guest);
    const count = changes.length;
    const { auth, cookie: header, csrf } = page.handshake();
    const delayed = new Peer(
      { headers: { cookie: header } },
      { auth: { csrfToken: csrf, takeover: true } },
    );
    const pushed = vi.fn();
    delayed.on(roomEvents.state, pushed);
    const reading = signalOnce();
    const resume = signalOnce();
    if (phase === "身份读取中") {
      // 先完成授权适配器的读取，将最后一次 identify 本地读取的旧值截留到换签后。
      const original = auth.session.bind(auth);
      vi.spyOn(auth, "session").mockImplementationOnce(async (input) => {
        const result = await original(input);
        h.read.mockImplementationOnce(async (key) => {
          const old = await h.readSession(key);
          reading.resolve();
          await resume.promise;
          return old;
        });
        return result;
      });
    }
    const permitted = new Promise<boolean>((resolve) => authorize(delayed, (err) => resolve(!err)));
    let newer: Peer;
    try {
      if (phase === "身份读取中") {
        await Promise.race([
          reading.promise,
          permitted.then(() => {
            throw Error("缺少待返回的本地读取");
          }),
        ]);
      } else expect(await permitted).toBe(true);
      if (phase === "握手断开") delayed.conn.emit("close");
      else if (advance) {
        // 另一设备独立登录，不撤销原会话。只让旧握手在被接收前自然到期。
        page.jar.clear();
        h.guestGrant.seconds = 3600;
        await page.login(undefined, "guest-code");
        expect(h.sessions.size).toBe(3);
      } else await page.login(undefined, "guest-code");
      newer = await connect(true);
      expect(guest.connected).toBe(false);
      advance?.(h, "guest");
    } finally {
      resume.resolve();
    }
    const allowed = await permitted;
    if (allowed) accept(delayed);
    expect(newer.connected).toBe(true);
    if (phase === "身份读取中") expect(allowed).toBe(false);
    if (allowed) expect(delayed.connected).toBe(false);
    expect(pushed).not.toHaveBeenCalled();
    expect(delayed.conn.listenerCount("close")).toBe(0);
    expect(changes).toHaveLength(count);
    for (const player of [host, newer]) {
      expect(await chessRoom(player)).toMatchObject({
        roomId: before.roomId,
        gameId: before.gameId,
        epoch: before.epoch,
        version: before.version,
        frame: {
          clock: { deadline: before.frame?.clock.deadline },
          view: { line: before.frame?.view.line },
        },
      });
    }
    host.disconnect();
    newer.disconnect();
  },
);

it.each(["注销", "换签", "自然到期"])(
  "象棋邀请排队期间%s，拒绝旧会话入席并保留房主准备",
  async (change) => {
    const advance = change === "自然到期" ? sessionClock() : undefined;
    const queued = signalOnce();
    const { h, page, host, rooms, changes, ref, connect } = await invitedChess(
      queued.resolve,
      advance ? 60 : undefined,
    );
    const original = await chessRoom(host);
    const started = signalOnce();
    const resume = signalOnce();
    const receipt = rooms.receipt.bind(rooms);
    vi.spyOn(rooms, "receipt").mockImplementationOnce(async (id, key) => {
      started.resolve();
      await resume.promise;
      return receipt(id, key);
    });
    const count = changes.length;
    const ready = chessRoom(host, {
      roomId: original.roomId,
      gameId: null,
      readyEpoch: original.readyEpoch,
      type: "ready",
      ready: true,
      actionId: randomUUID(),
    });
    await started.promise;
    const restoring = page.visit(api.restore, "POST", undefined, ref);
    try {
      await Promise.race([
        queued.promise,
        restoring.then(() => {
          throw Error("入席未等待原房队列");
        }),
      ]);
      if (change === "注销")
        expect((await page.visit(api.logout, "POST")).response.status).toBe(200);
      else if (advance) advance(h, "guest");
      else await page.login(undefined, "guest-code");
    } finally {
      resume.resolve();
    }
    await ready;
    const { response } = await restoring;
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "ROOM_UNAVAILABLE" } });
    expect(changes).toHaveLength(count + 1);
    expect(await chessRoom(host)).toMatchObject({
      roomId: original.roomId,
      readyEpoch: original.readyEpoch,
      locator: original.locator,
      members: [{ seat: 0, ready: true, online: true }],
    });
    if (advance) page.jar.delete("od_session");
    if (change !== "换签") await page.login(undefined, "guest-code");
    const located = await page.visit(api.locate, "POST", { version: 1, locator: original.locator });
    const fresh = (await located.response.json()).invitationRef;
    expect(fresh).not.toBe(ref);
    expect((await page.visit(api.restore, "POST", undefined, fresh)).response.status).toBe(200);
    const joined = await connect();
    expect(await chessRoom(joined)).toMatchObject({
      roomId: original.roomId,
      self: 1,
      members: [
        { seat: 0, ready: false },
        { seat: 1, ready: false },
      ],
    });
    joined.disconnect();
    host.disconnect();
  },
);

it("已授权等待接管时资格被撤销，不能挤掉仍在对局的原连接", async () => {
  const { page, host, guest } = await playedChess();
  const { auth, cookie, csrf } = page.handshake();
  const incoming = new Peer({ headers: { cookie } }, { auth: { csrfToken: csrf, takeover: true } });
  await new Promise<void>((resolve, reject) =>
    authorize(incoming, (e) => (e ? reject(e) : resolve())),
  );
  vi.spyOn(auth, "qualified").mockReturnValue(false);
  accept(incoming);
  expect(incoming.connected).toBe(false);
  expect(guest.connected).toBe(true);
  expect(await chessRoom(guest)).toMatchObject({ self: 1, phase: "playing" });
  guest.disconnect();
  host.disconnect();
});

it("已入局时成员核验受限只恢复原席，不再尝试受限请求或取得新局权限", async () => {
  const { h, page, host, guest, connect } = await playedChess(undefined, 0);
  const prior = await chessRoom(guest);
  guest.disconnect();
  const upstream = h.transport.getMockImplementation();
  if (!upstream) throw Error("缺少合成上游");
  let calls = 0;
  h.transport.mockImplementation(async (url, options) => {
    if (url.endsWith("/member")) {
      calls++;
      return Response.json({ retry_after: 264 }, { status: 429 });
    }
    return upstream(url, options);
  });
  expect((await page.visit(api.session)).response.status).toBe(429);
  const limited = calls;
  const resumed = await connect();
  expect(await resumed.send({ type: "sync" })).toMatchObject({
    ok: true,
    scope: "original",
    room: { self: 1, gameId: prior.gameId, phase: "playing" },
  });
  expect(await resumed.send({ type: "again" })).toEqual({ ok: false, code: "UNAUTHORIZED" });
  expect(calls).toBe(limited);
  resumed.disconnect();
  host.disconnect();
});

function withdrawGuest(h: ReturnType<typeof fixture>) {
  const upstream = h.transport.getMockImplementation();
  if (!upstream) throw Error("缺少合成上游");
  h.transport.mockImplementation(async (url, options) => {
    if (
      url.endsWith("/guilds/111/member") &&
      new Headers(options.headers).get("authorization") === "Bearer guest"
    )
      return Response.json({ roles: [] });
    return upstream(url, options);
  });
  return () => h.transport.mockImplementation(upstream);
}

it.each(["准备中", "对局中", "另一页登录"])("确认撤组（%s）撤回准备或仅保留原局", async (phase) => {
  const start = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(start);
  const intervals = vi.spyOn(globalThis, "setInterval");
  onTestFinished(() => {
    clock.mockRestore();
    intervals.mockRestore();
  });
  const playing = phase === "对局中";
  const { h, host, guest, connect, page } = playing ? await playedChess() : await fullChess();
  const { roomId, readyEpoch, gameId } = await chessRoom(guest);
  if (!playing)
    await chessRoom(guest, {
      type: "ready",
      ready: true,
      roomId,
      readyEpoch,
      gameId,
      actionId: randomUUID(),
    });
  const restore = withdrawGuest(h);
  clock.mockReturnValue(start + 60_000);
  const tick = intervals.mock.calls.find(([, ms]) => ms === 60_000)?.[0];
  if (typeof tick !== "function") throw Error("未注册在线复核");
  if (phase === "另一页登录") {
    const previous = new Map(page.jar);
    page.jar.clear();
    expect((await page.login(undefined, "guest-code")).names).not.toContain("od_session");
    page.jar.clear();
    for (const entry of previous) page.jar.set(...entry);
  } else tick();
  await new Promise<void>((done) => setImmediate(done));
  restore();
  if (playing) {
    expect(await guest.send({ type: "sync" })).toMatchObject({
      ok: true,
      scope: "original",
      room: { gameId },
    });
    expect(await guest.send({ type: "again" })).toEqual({ ok: false, code: "UNAUTHORIZED" });
    guest.disconnect();
  } else {
    expect(guest.connected).toBe(false);
    await page.bootstrap();
    const again = await connect();
    const room = await chessRoom(again);
    expect(room.readyEpoch).toBeGreaterThan(readyEpoch);
    expect(room).toMatchObject({ members: [{ ready: false }, { ready: false }] });
    again.disconnect();
  }
  host.disconnect();
});

it("象棋双席撤组后在线和重连均限原局，复核恢复后换签阻止旧端落子", async () => {
  const { h, page, changes, rooms, host, guest, connect, red, black, move, guestTurn } =
    await playedChess(undefined, 0);
  // 只撤受邀席的同服组。复核拒绝接管，不撤销已认证原席的在局动作。
  const restore = withdrawGuest(h);
  const { response, names } = await page.visit(api.session);
  expect(response.status).toBe(403);
  expect(await response.json()).toMatchObject({ error: { code: "ROLE_REQUIRED" } });
  expect(names).toEqual([]);
  await expect(connect(true)).rejects.toThrow("未授权");
  expect(guest.connected).toBe(true);
  await chessRoom(red, move(3, "e2", "b2"));
  await chessRoom(black, move(4, "g7", "h9"));
  if (red === host) await chessRoom(host, move(5, "g3", "g4"));
  const next = red === guest ? move(5, "g3", "g4") : move(6, "c6", "c5");
  const { sameGame, advanced } = await guestTurn(next);

  guest.disconnect();
  expect(await chessRoom(host)).toMatchObject({
    ...sameGame,
    self: 0,
    members: [{ online: true }, { online: false }],
  });
  const original = await connect();
  expect(await original.send({ type: "sync" })).toMatchObject({
    ok: true,
    scope: "original",
    room: { ...sameGame, self: 1 },
  });
  const offline = changes.length;
  for (const type of ["create", "ready", "again"]) {
    expect(await original.send({ type })).toEqual({ ok: false, code: "UNAUTHORIZED" });
  }
  expect(changes).toHaveLength(offline);
  original.disconnect();
  restore();
  const resumed = await connect();
  expect(h.issue.mock.calls.length).toBe(2);
  expect(await chessRoom(resumed)).toMatchObject({ ...sameGame, self: 1 });

  // 换签后旧连接仍在，针对当前合法着法验证拒绝没有抢占动作号。
  const count = changes.length;
  const stalePush = vi.fn();
  resumed.on(roomEvents.state, stalePush);
  expect((await page.login(undefined, "guest-code")).names).toEqual(["od_notice", "od_session"]);
  expect(resumed.connected).toBe(true);
  expect(await resumed.send(next)).toEqual({ ok: false, code: "UNAUTHORIZED" });
  expect(await rooms.receipt("guest", next.actionId)).toBeNull();
  expect(changes).toHaveLength(count);
  const current = await connect(true);
  expect(resumed.connected).toBe(false);
  expect(await chessRoom(current)).toMatchObject({ ...sameGame, self: 1 });
  expect(await chessRoom(current, next)).toMatchObject({ ...advanced, self: 1 });
  expect(await chessRoom(host)).toMatchObject({ ...advanced, self: 0 });
  expect(changes).toHaveLength(count + 1);
  expect(changes[count]?.receipts).toMatchObject([{ owner: "guest", actionId: next.actionId }]);
  expect(stalePush).not.toHaveBeenCalled();
});

it("象棋双席落子后上游撤权，同浏览器保留旧 Cookie 首次重登续走，旧端无法抢回", async () => {
  const { h, page, changes, rooms, host, guest, connect, red, move, guestTurn } = await playedChess(
    undefined,
    0,
  );
  // 无论随机分色如何，都让撤权席持有一着当前合法的棋。
  if (red === host) await chessRoom(host, move(3, "e2", "b2"));
  const next = red === guest ? move(3, "e2", "b2") : move(4, "g7", "h9");
  const { sameGame, advanced, version } = await guestTurn(next);
  const position = { ...sameGame, version };
  expect(await chessRoom(host)).toMatchObject({ ...position, self: 0 });
  const count = changes.length;
  const stale = page.handshake();
  const oldCookie = page.jar.get("od_session");
  const previous = h.issue.mock.calls[1]?.[0].session.sessionHash;
  const upstream = h.transport.getMockImplementation();
  if (!oldCookie || !previous || !upstream) throw Error("缺少受邀席授权");
  const oldAccess = `Bearer ${h.guestGrant.access}`;
  const oldPush = vi.fn();
  guest.on(roomEvents.state, oldPush);
  h.transport.mockClear();
  h.transport.mockImplementation(async (url, options) => {
    if (new Headers(options.headers).get("authorization") === oldAccess)
      return new Response(null, { status: 401 });
    return upstream(url, options);
  });
  // 401 已确认，存储尚未写完。此时本人仍持有合法手顺，旧连接也不能再读房或落子。
  const during: unknown[] = [];
  const revoke = h.store.revokeUpstream;
  if (!revoke) throw Error("缺少撤销入口");
  h.store.revokeUpstream = async (key) => {
    during.push(await guest.send({ type: "sync" }), await guest.send(next));
    return revoke(key);
  };
  const { response, names } = await page.visit(api.session);
  expect(response.status).toBe(401);
  expect(during).toEqual(Array(2).fill({ ok: false, code: "UNAUTHORIZED" }));
  expect(oldPush).not.toHaveBeenCalled();
  expect(await response.json()).toMatchObject({ error: { code: "SESSION_EXPIRED" } });
  expect(names).toEqual([]);
  expect(h.transport.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
    "/api/v10/users/@me",
  ]);
  expect(h.sessions.has(previous)).toBe(false);
  expect(h.sessions.size).toBe(1);
  expect(guest.connected).toBe(true);
  for (const input of [{ type: "sync" }, next])
    expect(await guest.send(input)).toEqual({ ok: false, code: "UNAUTHORIZED" });
  expect(await rooms.receipt("guest", next.actionId)).toBeNull();
  async function rejectOld() {
    h.read.mockClear();
    h.transport.mockClear();
    await expect(connect(true, stale)).rejects.toThrow("未授权");
    expect(h.read.mock.calls[0]?.[0] === previous).toBe(true);
    expect(h.transport.mock.calls.length).toBe(0);
  }
  await rejectOld();
  expect(await chessRoom(host)).toMatchObject({ ...position, self: 0 });
  expect(changes.length).toBe(count);

  // 不清 Cookie、不换浏览器。原访问凭据持续返回 401，同户通过新授权码取得不同凭据。
  expect(page.jar.get("od_session") === oldCookie).toBe(true);
  h.guestGrant.code = "guest-return-code";
  h.guestGrant.access = "guest-return";
  const back = await page.login(undefined, h.guestGrant.code);
  expect(back.names).toEqual(["od_notice", "od_session"]);
  expect(page.handshake().csrf === stale.csrf).toBe(true);
  expect(page.jar.get("od_session") !== oldCookie).toBe(true);
  expect(page.join.mock.calls.length).toBe(1);
  expect(h.transport.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
    "/api/oauth2/token",
    "/api/v10/users/@me",
    "/api/v10/users/@me/guilds/111/member",
  ]);
  expect(h.issue.mock.calls.length).toBe(3);
  expect(h.issue.mock.calls[2]?.[0].previousHash === previous).toBe(true);
  expect(h.sessions.has(previous)).toBe(false);
  expect(h.sessions.size).toBe(2);
  const current = await connect(true);
  expect(guest.connected).toBe(false);
  expect(await chessRoom(current)).toMatchObject({ ...position, self: 1 });
  await rejectOld();
  expect(current.connected).toBe(true);
  expect(await chessRoom(current, next)).toMatchObject({ ...advanced, self: 1 });
  expect(await chessRoom(host)).toMatchObject({ ...advanced, self: 0 });
  expect(changes.length).toBe(count + 1);
  expect(changes[count]?.receipts).toMatchObject([{ owner: "guest", actionId: next.actionId }]);
  expect(oldPush.mock.calls.length).toBe(0);
});

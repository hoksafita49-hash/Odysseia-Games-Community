// 仅一次性本机集成用例。合成上游和内存授权；仅停启专项可提供隔离房间日志。
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { createWebOAuth } from "@odysseia/auth";
import { buildServer, readConfig } from "@odysseia/server";
import { mountFour } from "../free-v2-15/mount-four.mjs";
import { authorized, callbackParams } from "../phase1/issuer.mjs";
import { freePlan, loadFreeEngine } from "./free-private.mjs";

export const fixtureGuildId = "102";
export const need = (ok, label) => {
  if (!ok) throw Error(label);
};
const opaque = () => randomBytes(32).toString("base64url");

// 每一代只接受全新授权。重建仅继承账号、房间日志和回执，不继承旧会话或授权事务。
function memory({ accounts, receipts, logs }, secondDeviceId, journal) {
  const tx = new Map(),
    sessions = new Map(),
    refs = new Map(),
    issued = new Set();
  let closed = false;
  let order = 0;
  const auth = {
    async insertTransaction(t) {
      need(!tx.has(t.stateHash), "事务重复");
      tx.set(t.stateHash, { ...t, authorizationOrder: String(++order) });
    },
    async consumeTransaction(key, pre) {
      const t = tx.get(key);
      if (!t || pre !== t.preSessionHash || t.expiresAt <= Date.now()) return null;
      tx.delete(key);
      return t;
    },
    async account(id) {
      return accounts.get(id) ?? null;
    },
    async issue({ discordId, expected, previousHash, session }) {
      const prior = accounts.get(discordId) ?? null;
      if (
        closed ||
        previousHash !== undefined ||
        (issued.has(discordId) && discordId !== secondDeviceId) ||
        prior?.banned ||
        expected !== prior ||
        sessions.has(session.sessionHash)
      )
        return "SESSION_EXPIRED";
      const a = prior ?? { accountId: randomUUID(), authVersion: 1, banned: false };
      // 仅限换端专项。房主须在另一份空白浏览器上下文重新完成一次合成授权。
      if (issued.has(discordId)) secondDeviceId = undefined;
      issued.add(discordId);
      accounts.set(discordId, a);
      sessions.set(session.sessionHash, {
        ...session,
        sessionId: session.sessionHash,
        discordId,
        accountId: a.accountId,
        authVersion: 1,
      });
      return { accountId: a.accountId, authVersion: 1, expiresAt: session.expiresAt };
    },
    async read(key) {
      const s = sessions.get(key);
      return s && Date.now() < Math.min(s.idleUntil, s.expiresAt) ? s : null;
    },
    async rotate() {
      return false;
    },
    async revoke(key) {
      return sessions.delete(key) ? { sessionId: key, sessionHash: key } : null;
    },
  };
  const invitations = {
    async save(key, value) {
      need(!refs.has(key), "邀请重复");
      refs.set(key, value);
    },
    async lookup(key) {
      return refs.get(key) ?? null;
    },
    async consume(key) {
      const v = refs.get(key);
      refs.delete(key);
      return v ?? null;
    },
  };
  const rooms = {
    async load() {
      need(!closed, "旧实例已关闭");
      if (journal) return journal.load();
      return structuredClone(
        [...logs.values()]
          .filter((rows) => rows.at(-1).members.length)
          .map((rows) => rows.at(-1).record),
      );
    },
    async receipt(owner, id, creation) {
      if (!journal) return receipts.get(owner + ":" + id) ?? null;
      need(!closed, "旧实例已关闭");
      return journal.receipt(owner, id, creation);
    },
    async save(change) {
      need(!closed, "旧实例不可写");
      // 外部日志提交成功后才更新断言用的镜像，恢复读取不回退到镜像。
      if (journal) await journal.save(change);
      const row = structuredClone(change);
      const { record, members, event, receipts: updates } = row;
      const rows = logs.get(record.id) ?? [];
      need(
        record.revision === rows.length + 1 &&
          record.snapshot.id === record.id &&
          record.snapshot.revision === record.revision &&
          record.snapshot.format === "free-v2/" + event.game,
        "分房日志不连续",
      );
      const prior = rows.at(-1);
      if (prior && prior.event.game !== event.game) {
        // 仅末席同意可切换玩法。单人原房由房主直接切换，多人还需前一笔原队确认。
        const before = prior.record.snapshot;
        const next = record.snapshot;
        const approved = before.change?.approved ?? [];
        need(
          event.kind === "change" &&
            before.gameId &&
            (before.members.length === 1 || before.change?.game === event.game) &&
            updates.length === 1 &&
            approved.length + 1 === before.members.length &&
            event.gameId === null &&
            next.gameId === null &&
            next.snapshot === null &&
            next.epoch === before.epoch + 1 &&
            !next.change &&
            !next.held.length &&
            next.members.length === before.members.length &&
            before.members.every(
              (m) =>
                m.until === null &&
                !m.offline &&
                approved.includes(m.seat) === (m.id !== updates[0].owner) &&
                next.members.some((p) => p.id === m.id && !p.ready && !p.reservation),
            ) &&
            before.members.find((m) => m.seat === before.host)?.id ===
              next.members.find((m) => m.seat === next.host)?.id,
          "同房换游戏须经原队全员确认并回到等待房",
        );
      }
      const seats = new Set(members.map((m) => m.seat));
      const owners = new Set(members.map((m) => m.id));
      need(seats.size === members.length && owners.size === members.length, "同房重复占席");
      for (const [id, others] of logs)
        if (id !== record.id)
          need(!others.at(-1).members.some((m) => owners.has(m.id)), "跨房占席");
      const keys = updates.map((r) => r.owner + ":" + r.actionId);
      need(
        new Set(keys).size === keys.length && keys.every((k) => !receipts.has(k)),
        "跨房回执冲突",
      );
      updates.forEach((r, i) => {
        receipts.set(keys[i], r.digest);
      });
      rows.push(row);
      logs.set(record.id, rows);
    },
  };
  return {
    logs,
    accounts,
    services: {
      auth,
      invitations,
      rooms,
      async check() {},
      async close() {
        closed = true;
        for (const map of [tx, sessions, refs, issued]) map.clear();
      },
    },
  };
}

// 内存房间与专库联调复用同一合成上游。没有任何网络回退。
export function syntheticIssuer(config, identities) {
  let upstream = 0;
  const grants = new Map(),
    access = new Map();
  const redirect = config.oauth.redirectUri;
  function issue(index, href) {
    const url = new URL(href),
      p = url.searchParams;
    need(
      Number.isInteger(index) &&
        identities[index] &&
        url.origin + url.pathname === "https://discord.com/oauth2/authorize" &&
        p.get("redirect_uri") === redirect &&
        p.get("client_id") === config.oauth.clientId &&
        p.get("state") &&
        p.get("code_challenge_method") === "S256",
      "合成授权入口",
    );
    const grant = authorized(p.get("state"), opaque());
    grants.set(grant.code, { proof: p.get("code_challenge"), identity: identities[index] });
    return redirect + "?" + callbackParams(grant);
  }
  async function transport(url, options) {
    upstream++;
    const base = "https://discord.com/api";
    if (url === base + "/oauth2/token") {
      const form = new URLSearchParams(options.body),
        code = form.get("code"),
        g = grants.get(code);
      grants.delete(code);
      need(
        g && g.proof === createHash("sha256").update(form.get("code_verifier")).digest("base64url"),
        "授权证明",
      );
      const token = opaque();
      access.set("Bearer " + token, g.identity);
      return Response.json({
        access_token: token,
        scope: "identify guilds.members.read",
        expires_in: 7200,
        token_type: "Bearer",
      });
    }
    const who = access.get(options.headers.Authorization);
    need(who, "合成授权失效");
    if (url === base + "/v10/users/@me") return Response.json(who);
    if (url === `${base}/v10/users/@me/guilds/${fixtureGuildId}/member`)
      return Response.json({ roles: ["202"] });
    throw Error("拒绝非合成上游");
  }
  return { issue, transport, requests: () => upstream };
}

function fixture(config, store, identities) {
  // 同时保留整个进程的累计计数，长局按上下文分开统计首次授权、后台复核和日常操作。
  const source = new AsyncLocalStorage();
  const counts = { login: 0, refresh: 0, ordinary: 0 };
  const { issue, transport, requests } = syntheticIssuer(config, identities);
  const bridge = createWebOAuth({
    kind: "fixture",
    key: randomBytes(32),
    now: Date.now,
    store,
    config: {
      loopback: true,
      clientId: config.oauth.clientId,
      appOrigin: config.origin,
      redirectUri: config.oauth.redirectUri,
      policyVersion: 1,
      rules: [{ guildId: fixtureGuildId, roleIds: ["202"] }],
    },
    transport(...args) {
      counts[source.getStore() ?? "ordinary"]++;
      return transport(...args);
    },
  });
  return {
    bridge: {
      ...bridge,
      finish: (...args) => source.run("login", () => bridge.finish(...args)),
      refreshOnline: (...args) => source.run("refresh", () => bridge.refreshOnline(...args)),
    },
    issue,
    requests,
    queries: () => ({ ...counts }),
  };
}

// 默认只开一个回环随机端口。浏览器宿主可显式传入 tests/phase1 的 loopback 和 roomUpgrade。
async function direct(app) {
  return { target: await app.listen({ host: "127.0.0.1", port: 0 }), async close() {} };
}
function checkFixture(config, bridge) {
  const host = "127.0.0.1";
  const inRange = (n, lo, hi) => Number.isInteger(n) && n >= lo && n < hi;
  if (
    config?.mode !== "test" ||
    config.host !== host ||
    config.port !== 3000 ||
    config.origin !== "http://127.0.0.1:5173" ||
    config.oauth?.mode !== "isolated" ||
    config.oauth.redirectUri !== "http://127.0.0.1:3000/api/v1/auth/discord/callback" ||
    config.createAdapter !== undefined ||
    bridge?.kind !== "fixture" ||
    config.database?.host !== host ||
    config.database.database !== "odysseia_test" ||
    !inRange(config.database.port, 31000, 39000) ||
    config.redis?.host !== host ||
    !inRange(config.redis.port, 39000, 47000)
  )
    throw Error("需要本机隔离测试配置和合成上游");
}

// 每一桌和每一席都分配独立的合成身份，授权下标不充当服务端座号。
export function seatsFour(six = false) {
  const identities = [];
  const games = ["x1", "d1", "m1", "m2"];
  if (six) games.push("fuse", "fog");
  const plans = games.map((game) => {
    const party = game === "fuse" || game === "fog";
    const names =
      game === "fuse" ? ["小麦", "青橙", "阿北", "远山", "星河"] : ["灯塔", "海风", "夜雨", "帆帆"];
    const plan = party
        ? { game, count: names.length, identities: names.map((username) => ({ username })) }
        : freePlan(game),
      offset = identities.length;
    const group = plan.identities.map(({ username }, i) =>
      Object.freeze({
        id: String(8200000000000200 + offset + i),
        username: party ? username : game + "-" + username,
      }),
    );
    identities.push(...group);
    return Object.freeze({ ...plan, offset, identities: Object.freeze(group) });
  });
  need(
    identities.length === (six ? 22 : 13) &&
      new Set(identities.map((u) => u.id)).size === identities.length,
    "隔离席位身份",
  );
  return { plans: Object.freeze(plans), identities: Object.freeze(identities) };
}

// 仅在测试进程的麻将专项固定第一局的合法洗牌输入。后续局及房间标识仍用原随机源。
function firstDeal(mj, { game, random }) {
  need((game === "m1" || game === "m2") && typeof random === "function", "麻将开局样本无效");
  const key = game === "m1" ? "m1Free" : "sichuanFreeRoom";
  const original = mj[key];
  let pending = true;
  function initial(ctx) {
    if (!pending) return ctx;
    pending = false;
    return { ...ctx, random };
  }
  const init =
    game === "m1"
      ? (id, ctx, timing) => original.init(id, initial(ctx), timing)
      : (id, timing, ctx) => original.init(id, timing, initial(ctx));
  return { ...mj, [key]: { ...original, init } };
}

export async function withFour(
  run,
  {
    loopback = direct,
    roomUpgrade,
    visitor = false,
    restartable = false,
    x1Phone = false,
    storage,
    mahjongDeal,
    six = false,
    friend,
  } = {},
) {
  need(
    process.env.NODE_ENV === "test" &&
      typeof run === "function" &&
      (loopback === direct || typeof roomUpgrade === "function"),
    "仅限隔离测试",
  );
  need(
    storage === undefined ||
      (restartable === true &&
        loopback === direct &&
        !visitor &&
        !x1Phone &&
        typeof storage?.open === "function" &&
        typeof storage.restore === "function"),
    "外部日志仅限隔离停启专项",
  );
  need(
    friend === undefined || (!storage && !x1Phone && !mahjongDeal && typeof friend === "function"),
    "合成好友入口仅用于隔离回环",
  );
  const { plans, identities } = seatsFour(six);
  need(
    x1Phone === false ||
      (x1Phone === true &&
        !visitor &&
        !restartable &&
        loopback !== direct &&
        plans[0].game === "x1"),
    "换端仅用于独立象棋浏览器专项",
  );
  const x1 = await import("@odysseia/xiangqi"),
    d1 = await import("@odysseia/doudizhu");
  const mj = await import("@odysseia/mahjong");
  const installed = { x1, d1, m1: mj, m2: mj };
  if (mahjongDeal !== undefined) {
    need(
      !visitor &&
        !x1Phone &&
        mahjongDeal &&
        typeof mahjongDeal === "object" &&
        (loopback === direct
          ? mahjongDeal.game === "m1" && (storage === undefined || restartable)
          : !restartable && storage === undefined),
      "固定牌序仅限独立麻将浏览器或大众麻将回环专项",
    );
    const { game, random } = mahjongDeal;
    const sample = firstDeal(mj, { game, random });
    installed[game] = sample;
  }
  const config = readConfig({
    NODE_ENV: "test",
    AUTH_MODE: "isolated",
    LOCAL_PG_PASSWORD: randomBytes(24).toString("hex"),
    LOCAL_REDIS_PASSWORD: randomBytes(24).toString("hex"),
  });
  // 只满足隔离配置形状，不打开数据库连接。
  config.database.port = 31000;
  config.redis.port = 39000;
  const store = { logs: new Map(), accounts: new Map(), receipts: new Map() };
  // Bot 已核验同服身份后先留位。随后网页授权须复用同一合成账号。
  const discordAccount = async (id, guild) => {
    if (!identities.some((identity) => identity.id === id)) return null;
    const current = store.accounts.get(id);
    if (current) return current.banned ? null : current.accountId;
    if (guild !== fixtureGuildId) return null;
    const accountId = randomUUID();
    store.accounts.set(id, { accountId, authVersion: 1, banned: false });
    return accountId;
  };
  let active,
    switched = false;
  async function close() {
    const old = active;
    active = undefined;
    if (!old) return;
    try {
      await old.front?.close();
    } finally {
      await old.app.close();
    }
  }
  async function restart() {
    need(restartable && !switched && active && loopback === direct, "切换仅允许独立子进程执行一次");
    switched = true;
    const old = active;
    await close();
    need(!old.app.server.listening && store.logs.size > 0, "旧实例未停");
    for (const rows of store.logs.values()) {
      const end = rows.at(-1);
      if (end.members.length)
        need(
          end.event.kind === "pause" && end.record.snapshot.pause === end.event.at,
          "未形成完整停点",
        );
    }
    if (storage) await storage.restore();
    await delay(120);
    const next = await open();
    need(
      next.app !== old.app && active.runtime && active.runtime !== old.runtime,
      "没有重建服务实例",
    );
    return { ...next, oldCommand: (player, c) => old.runtime.command(player, c, () => true) };
  }
  try {
    const host = await open();
    const result = await run(restartable ? { ...host, restart } : host);
    need(!restartable || (switched && active?.runtime), "未执行完整实例切换");
    return result;
  } finally {
    try {
      await close();
    } finally {
      for (const map of Object.values(store)) map.clear();
    }
  }
  async function open() {
    const journal = storage
      ? await storage.open({ restored: switched, accounts: store.accounts, logs: store.logs })
      : undefined;
    need(
      !storage || ["load", "receipt", "save"].every((k) => typeof journal?.[k] === "function"),
      "房间日志接口不完整",
    );
    const { services, logs, accounts } = memory(
      store,
      x1Phone ? plans[0].identities[0].id : undefined,
      journal,
    );
    if (friend) {
      services.discord = friend(services.auth, discordAccount);
      need(
        services.discord?.entry && typeof services.discord.listen === "function",
        "好友入口不完整",
      );
    }
    // 仅超员用例开通独立受邀者，无玩法或座位权限。
    const guest = visitor
      ? Object.freeze({
          game: "visitor",
          count: 1,
          offset: identities.length,
          identities: Object.freeze([
            Object.freeze({
              id: String(8200000000000200 + identities.length),
              username: "测试访客",
            }),
          ]),
        })
      : null;
    const {
      bridge,
      issue: grant,
      requests,
      queries,
    } = fixture(config, services.auth, guest ? [...identities, ...guest.identities] : identities);
    const issue = (game, i, url) => {
      const p = game === "visitor" ? guest : plans.find((t) => t.game === game);
      need(p && Number.isInteger(i) && i >= 0 && i < p.count, "授权下标");
      return grant(p.offset + i, url);
    };
    checkFixture(config, bridge);
    const quiet = new Writable({
      write(_data, _encoding, done) {
        done();
      },
    });
    const generation = {};
    const { app, offers } = await mountFour({
      six,
      config,
      services,
      bridge,
      installed,
      freePlan,
      loadFreeEngine,
      buildServer: (c, s, b, _stream, engine, factory) =>
        buildServer(
          c,
          s,
          b,
          quiet,
          engine,
          restartable ? (...args) => (generation.runtime = factory(...args)) : factory,
        ),
    });
    active = generation;
    generation.app = app;
    checkFixture(config, bridge);
    need(
      !app.server.listening &&
        offers.length === plans.length &&
        plans.every((p) =>
          offers.some((o) => o.game === p.game && o.mode === "free" && o.preset === "standard"),
        ),
      "入口玩法与座位配置不匹配",
    );
    const front = await loopback(app, undefined, roomUpgrade);
    generation.front = front;
    const url = new URL(front.target);
    need(
      url.origin === front.target &&
        url.protocol === "http:" &&
        url.hostname === "127.0.0.1" &&
        url.port &&
        !["3000", "5173", "55521", "56521", "55531", "56531"].includes(url.port),
      "回环地址",
    );
    return {
      front,
      app,
      plans,
      offers,
      ...(friend ? { viaDiscord: true } : {}),
      guest,
      issue,
      requests,
      queries,
      logs,
      accounts,
      installed,
      origin: config.origin,
    };
  }
}

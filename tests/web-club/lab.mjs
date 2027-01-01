// 先构建同版服务与 NODE_ENV=test pnpm build:six-web。默认 NODE_ENV=test node tests/web-club/lab.mjs x1。
// 临时库模式另加 --storage，空库、空缓存与管道输入约定见 tests/party/storage.mjs。
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { access } from "node:fs/promises";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { createWebOAuth } from "@odysseia/auth";
import { buildServer, readConfig } from "@odysseia/server";
import {
  fixtureGuildId as guildId,
  need,
  seatsFour,
  syntheticIssuer,
} from "../free-v2-01/fixture-four.mjs";
import { freePlan, loadFreeEngine } from "../free-v2-01/free-private.mjs";
import { mountFour } from "../free-v2-15/mount-four.mjs";
import { loopback, site } from "../phase1/loopback.mjs";
import { roomUpgrade } from "../y03/socket-proxy.mjs";
import { memoryServices, temporaryServices } from "./fixture.mjs";

const areas = [
  { name: "同乐厅", guild: "隔离联调", source: { guildId, channelId: "7800000000000002" } },
  { name: "练习厅", guild: "隔离联调", source: { guildId, channelId: "7800000000000003" } },
];
const root = new URL("../../apps/web/.cache/six-qa-client/", import.meta.url);
const { plans, identities } = seatsFour(true);
const [game, flag] = process.argv.slice(2);
const plan = plans.find((p) => p.game === game);
const storage = flag === "--storage";
let stage = "检查隔离参数";

function authorization(config, store, allowed) {
  const issuer = syntheticIssuer(config, identities);
  const source = new AsyncLocalStorage();
  const grants = new Set();
  const counts = { login: 0, refresh: 0, ordinary: 0 };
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
      rules: [{ guildId, roleIds: ["202"] }],
    },
    transport(...args) {
      counts[source.getStore() ?? "ordinary"]++;
      return issuer.transport(...args);
    },
  });
  return {
    bridge: {
      ...bridge,
      finish: (...args) => source.run("login", () => bridge.finish(...args)),
      refreshOnline: (...args) => source.run("refresh", () => bridge.refreshOnline(...args)),
    },
    issue(key, i, url) {
      const p = plans.find((t) => t.game === key);
      need(p && Number.isInteger(i) && i >= 0 && i < p.count, "合成授权下标无效");
      const { id } = p.identities[i];
      need(allowed.has(id) && !grants.has(id), "本场仅允许指定身份各登录一次");
      const result = issuer.issue(p.offset + i, url);
      grants.add(id);
      return result;
    },
    requests: issuer.requests,
    queries: () => ({ ...counts }),
  };
}

async function club(store, allowed) {
  const { friendEntry } = await import(
    new URL("./friend-entry.js", import.meta.resolve("@odysseia/server"))
  );
  let open = false;
  const seen = new Set();
  const entry = friendEntry({
    origin: site,
    guildId,
    store,
    allowed: (id, parent) => !parent && areas.some((a) => a.source.channelId === id),
  });
  return {
    discord: {
      entry,
      // 不提供实际网关、频道、私信或招募投递，仅允许网页内邀请。
      web: {
        via: [],
        async visible(id, signal) {
          if (!open || signal.aborted || !allowed.has(id)) return [];
          seen.add(id);
          return areas;
        },
      },
      async listen(directory) {
        need(
          !open &&
            typeof directory.onLobby === "function" &&
            ["friends", "public", "browse", "watch"].every((k) => directory.features.includes(k)),
          "缺少六款网页大厅或观战入口",
        );
        open = true;
        return async () => {
          open = false;
        };
      },
    },
    active: () => open,
    members: () => seen.size,
  };
}

async function run() {
  need(
    plan &&
      process.argv.length === (storage ? 4 : 3) &&
      (storage || process.env.NODE_ENV === "test"),
    "每次只允许一种指定玩法",
  );
  stage = "检查六款构建与浏览器用例";
  await access(new URL("dist/index.html", root));
  const { checkWebClub } = await import("./browser.mjs");
  const mj = await import("@odysseia/mahjong");
  const installed = {
    x1: await import("@odysseia/xiangqi"),
    d1: await import("@odysseia/doudizhu"),
    m1: mj,
    m2: mj,
  };
  const observer = plans.find((p) => p.game === (game === "fog" ? "fuse" : "fog"));
  const allowed = new Set([...plan.identities, observer.identities[0]].map((p) => p.id));
  need(allowed.size === plan.count + 1, "缺少独立观众");
  stage = storage ? "检查临时库并迁移至 007" : "建立内存存储";
  const mode = process.env.NODE_ENV;
  const temporary = storage ? await temporaryServices() : null;
  const services = temporary?.services ?? (await memoryServices(allowed));
  let app, front, channel;
  try {
    stage = "装配隔离六款服务";
    process.env.NODE_ENV = "test";
    const config = readConfig({
      NODE_ENV: "test",
      AUTH_MODE: "isolated",
      LOCAL_PG_PASSWORD: randomBytes(24).toString("hex"),
      LOCAL_REDIS_PASSWORD: randomBytes(24).toString("hex"),
    });
    need(
      services.catalog === "six" &&
        services.entryStore &&
        !config.createAdapter &&
        config.origin === site,
      "非隔离配置或缺少入口存储",
    );
    const { bridge, issue, requests, queries } = authorization(config, services.auth, allowed);
    channel = await club(services.entryStore, allowed);
    services.discord = channel.discord;
    const quiet = new Writable({
      write(_chunk, _encoding, done) {
        done();
      },
    });
    const built = await mountFour({
      six: true,
      config,
      services,
      bridge,
      installed,
      freePlan,
      loadFreeEngine,
      buildServer: (c, s, b, _stream, engine, factory) =>
        buildServer(c, s, b, quiet, engine, factory),
    });
    app = built.app;
    need(
      !app.server.listening &&
        built.offers.length === 6 &&
        plans.every((p) =>
          built.offers.some(
            (o) => o.game === p.game && o.mode === "free" && o.preset === "standard",
          ),
        ),
      "六款标准免费桌未全部安装",
    );
    stage = "检查就绪与回环代理";
    await app.ready();
    need(
      channel.active() && (await app.inject({ url: "/ready" })).statusCode === 200,
      "服务未就绪",
    );
    front = await loopback(app, undefined, roomUpgrade, fileURLToPath(root));
    stage = "浏览器多人操作";
    const result = await checkWebClub(
      { front, plans, issue, queries, requests, origin: site, areas: areas.map((a) => a.name) },
      game,
    );
    stage = "核对选区及身份调用";
    const counts = queries();
    need(
      result?.game === game &&
        result.logins === allowed.size &&
        channel.members() === allowed.size &&
        counts.login === allowed.size * 3 &&
        counts.ordinary === 0 &&
        requests() === counts.login + counts.refresh,
      "选区人数、合成登录或日常身份调用不符",
    );
    stage = "核对临时库的建房、开局与回执";
    const persisted = await temporary?.audit(plan);
    stage = "关闭回环与存储";
    return { result, queries: counts, persisted };
  } finally {
    try {
      try {
        await front?.close();
      } finally {
        if (app) await app.close();
        else await services.close();
      }
      need(!app?.server.listening && !channel?.active(), "监听仍未释放");
    } finally {
      process.env.NODE_ENV = mode;
    }
  }
}

const report = { qa: "web-club", game: plan?.game, storage: storage ? "007" : "memory" };
try {
  const outcome = await run();
  console.log(JSON.stringify({ ...report, ok: true, ...outcome }));
} catch (error) {
  // 不输出浏览器原始报错、请求内容、临时口令或数据库错误。
  const at = String(error?.stack).match(
    /(?:lab|fixture|browser|client|loopback|mount-four|fixture-four|friend-entry|services|realtime)\.m?js:\d+:\d+/g,
  );
  const step = /网页大厅验收未通过 · ([\u4e00-\u9fff、]{1,40}) · /.exec(error?.message)?.[1];
  console.log(JSON.stringify({ ...report, ok: false, stage, step, at }));
  process.exitCode = 1;
}

// Node 24 使用 --experimental-transform-types 核对源码。直接运行本文件并追加 --dist 核对构建产物。
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import { after, test } from "node:test";
import Fastify from "fastify";
import { sessionChecks } from "../src/session-checks.ts";
import { entryMemory } from "./entry-memory.ts";

const origin = "https://games.example.invalid";
const area = { guildId: "101", channelId: "102", actorId: "103", interactionId: "104" };
const policy = {
  origin,
  entryRevision: () => "normal",
  tableAllowed: { gamesFor: () => [...six, "fh5", "fh8"] },
  guildId: area.guildId,
  applicationId: "100000000000000001",
  policyVersion: 9,
  rules: [{ guildId: area.guildId, roleIds: ["105"] }],
  areas: { allowed: (channel) => channel === area.channelId },
};
const secrets = {
  clientSecret: "synthetic",
  sessionSecret: "a".repeat(64),
  postgresPassword: "b".repeat(48),
  redisPassword: "c".repeat(48),
};
const four = ["d1", "x1", "m1", "m2"];
const six = [...four, "fuse", "fog"];
const calls = [];
let fault, config, services, adapter, oauth, directory, entry, hold;
const ingress = async () => {
  calls.push("停流");
};
function storage(options, catalog = "four") {
  calls.push("存储");
  config = options;
  services = {
    catalog: fault === "错库" ? (catalog === "six" ? "four" : "six") : catalog,
    sessionChecks: sessionChecks(),
    auth: {},
    invitations: {},
    entryStore:
      fault === "缺入口"
        ? undefined
        : entryMemory(Date.now, async (_id, guildId) =>
            guildId === area.guildId ? randomUUID() : null,
          ),
    rooms: {
      receipt: async () => null,
      save: async () => {},
      async load() {
        calls.push("恢复");
        if (fault === "恢复") throw Error("合成恢复失败");
        return [];
      },
    },
    async check() {
      calls.push("校验");
      if (hold) {
        const gate = hold;
        hold = undefined;
        gate.enter.resolve();
        await gate.release.promise;
      }
      if (fault === "缺迁移") throw Error("合成存储未就绪");
      if (fault === "换入口") this.discord = undefined;
      if (fault === "换身份库") this.auth = {};
      if (fault === "换房间库") this.rooms = { ...this.rooms };
      if (fault === "换目录") this.catalog = "four";
    },
    async close() {
      calls.push("关库");
      if (fault === "回收") throw Error("合成回收失败");
    },
  };
  return services;
}

// 复用真实 Fastify、实时就绪/排空、目录、入口签发和六款引擎。仅替换外部边界。
function app(options) {
  const instance = Fastify(options);
  instance.listen = async ({ host, port }) => {
    assert.deepEqual([host, port], ["127.0.0.1", 3061]);
    assert.equal(instance.server.listening, false);
    calls.push("内存监听");
    if (fault === "监听") throw Error("合成监听失败");
    instance.server.address = () => ({ address: fault === "地址" ? "0.0.0.0" : host, port });
  };
  return instance;
}
app.LogController = Fastify.LogController;
const key = Symbol.for("odysseia.party.test");
globalThis[key] = {
  app,
  origin,
  storage,
  policy,
  auth(options) {
    oauth = options.config;
    adapter = { kind: "discord", finish: assert.fail };
    return adapter;
  },
  async connect(path, api, index) {
    assert.equal(path, "合成进程通道");
    calls.push("目录");
    entry = api;
    directory = index;
    return async () => {
      calls.push("关目录");
    };
  },
};
const mocks = {
  fastify: "export default fixture.app",
  "./services.js":
    "export const connectServices=fixture.storage; export class InvitationNotSent extends Error {}",
  "./discord-socket.js": "export const listenDiscord=fixture.connect",
  "@odysseia/auth": "export const createCommunityOAuth=fixture.auth",
  "@odysseia/bot/authorization": `export const privatePolicy=()=>fixture.policy,
    discordSocket=()=>"合成进程通道"`,
  "./web-area-port.js": "export const webAreaPort=()=>({visible:async()=>[]})",
};
const built = process.argv.includes("--dist");
const root = new URL(built ? "../dist/" : "../src/", import.meta.url);
let sevenAllowed = false;
const hook = registerHooks({
  resolve(name, context, next) {
    if (
      name === "./seven.js" ||
      (!sevenAllowed && ["./fenghuo-port.mjs", "@odysseia/fenghuo-sanguo"].includes(name))
    )
      throw Error("六款服务不能依赖七款临时入口或引擎");
    if (context.parentURL?.startsWith(root.href)) {
      if (Object.hasOwn(mocks, name)) {
        const code = `const fixture=globalThis[Symbol.for("odysseia.party.test")];${mocks[name]}`;
        return { shortCircuit: true, url: `data:text/javascript,${encodeURIComponent(code)}` };
      }
      if (!built && name.startsWith("./") && name.endsWith(".js"))
        return next(`${name.slice(0, -3)}.ts`, context);
    }
    return next(name, context);
  },
});
after(() => {
  hook.deregister();
  delete globalThis[key];
});
const load = (name) => import(new URL(`${name}.${built ? "js" : "ts"}`, root).href);
const { startSixFriends, prepareSixFriends, startSevenFriends } = await load("community");
const { buildSixServer, buildProductionSevenServer } = await load("four");

test("六款按正式来源与回调，先验库再取目录，按顺序停机", async () => {
  calls.length = 0;
  const handle = await startSixFriends(secrets, ingress);
  try {
    assert.equal(services.catalog, "six");
    assert.deepEqual(
      [config.database.database, config.database.port, config.redis.port],
      ["odysseia_production", 55581, 56581],
    );
    assert(
      Object.isFrozen(config) && Object.isFrozen(config.database) && Object.isFrozen(config.redis),
    );
    assert.deepEqual(oauth, {
      clientId: policy.applicationId,
      appOrigin: origin,
      redirectUri: `${origin}/api/v1/auth/discord/callback`,
      rules: policy.rules,
      policyVersion: policy.policyVersion,
    });
    assert.deepEqual(directory.games, six);
    for (const game of ["fuse", "fog"]) {
      const result = await entry.request({ ...area, op: "game", game }, directory);
      assert.equal(result.status, "ok");
      const create = await entry.request(
        {
          ...area,
          op: "create",
          game,
          actorId: game === "fuse" ? "108" : "109",
          interactionId: game === "fuse" ? "106" : "107",
        },
        directory,
      );
      assert.equal(create.status, result.status);
      assert.equal(new URL(create.link).origin, origin);
    }
    assert.equal(
      (await entry.request({ ...area, op: "panel", channelId: "200" }, directory)).status,
      "forbidden",
    );
    assert.deepEqual(calls, ["存储", "校验", "恢复", "目录", "内存监听"]);
  } finally {
    const done = handle.stop();
    assert.equal(handle.stop(), done);
    await done;
  }
  assert.deepEqual(calls.slice(-3), ["停流", "关目录", "关库"]);
});

test("正式入口仅接受四项受保护输入，不允许改写存储、准入和目录", async () => {
  calls.length = 0;
  assert.throws(() => prepareSixFriends({ ...secrets, catalog: "six" }));
  await assert.rejects(startSixFriends(secrets, ingress, "six"), /受保护凭据/);
  await assert.rejects(startSixFriends(secrets), /受保护凭据/);
  for (const field of ["catalog", "clientId", "guildId", "database", "redis", "origin", "rules"]) {
    await assert.rejects(startSixFriends({ ...secrets, [field]: "six" }, ingress), /受保护凭据/);
  }
  assert.deepEqual(calls, []);
});

test("同一服务在校验期间不能交给第二个宿主，原目录只恢复一次", async () => {
  calls.length = 0;
  const gate = { enter: Promise.withResolvers(), release: Promise.withResolvers() };
  hold = gate;
  const first = startSixFriends(secrets, ingress);
  try {
    await Promise.race([gate.enter.promise, first]);
    await assert.rejects(buildSixServer(config, services, adapter), /已分配/);
    assert.deepEqual(calls, ["存储", "校验"]);
  } finally {
    gate.release.resolve();
    await (await first).stop();
  }
  assert.deepEqual(calls, ["存储", "校验", "恢复", "目录", "内存监听", "停流", "关目录", "关库"]);
});

test("本机测试应用不能注入好友入口，独立六桌仍可交付一次", async () => {
  calls.length = 0;
  const host = "127.0.0.1";
  const local = Object.freeze({
    host,
    mode: "development",
    port: 3000,
    origin: "http://127.0.0.1:5173",
    oauth: Object.freeze({
      mode: "discord-test",
      redirectUri: "http://127.0.0.1:3000/api/v1/auth/discord/callback",
    }),
    database: Object.freeze({ host, port: 55561, database: "odysseia_party_test" }),
    redis: Object.freeze({ host, port: 56561 }),
    createAdapter: assert.fail,
  });
  const bridge = {
    kind: "discord",
    ...Object.fromEntries(
      ["begin", "finish", "complete", "session", "inspect", "logout", "originalSeat"].map((key) => [
        key,
        assert.fail,
      ]),
    ),
  };
  const store = storage(local, "six");
  await assert.rejects(
    buildSixServer(local, { ...store, discord: { entry, listen: assert.fail } }, bridge),
  );
  assert.deepEqual(calls, ["存储"]);
  const { app } = await buildSixServer(local, store, bridge);
  try {
    await app.ready();
    await assert.rejects(buildSixServer(local, store, bridge), /已分配/);
    assert.deepEqual(calls, ["存储", "校验", "恢复"]);
  } finally {
    await app.close();
  }
});

for (const reason of ["错库", "缺入口", "缺迁移", "换入口", "换身份库", "换房间库", "换目录"]) {
  test(`六桌好友服${reason}时在读房、开放目录和监听前关闭`, async () => {
    calls.length = 0;
    fault = reason;
    try {
      await assert.rejects(startSixFriends(secrets, ingress), /正式装配失败/);
      assert.deepEqual(calls, [
        "存储",
        ...(["错库", "缺入口"].includes(reason) ? [] : ["校验"]),
        "关库",
      ]);
    } finally {
      fault = undefined;
    }
  });
}

for (const reason of ["恢复", "监听", "地址"]) {
  test(`正式六款${reason}失败时不报就绪，关闭已打开的目录与存储`, async () => {
    calls.length = 0;
    fault = reason;
    try {
      await assert.rejects(startSixFriends(secrets, ingress), /正式就绪或监听失败/);
      assert.deepEqual(calls, [
        "存储",
        "校验",
        "恢复",
        ...(reason === "恢复" ? [] : ["目录", "内存监听", "关目录"]),
        "关库",
      ]);
    } finally {
      fault = undefined;
    }
  });
}

for (const reason of ["停流", "回收"]) {
  test(`正式六款${reason}失败时仍排空，同一次停止不能误报成功`, async () => {
    calls.length = 0;
    fault = reason;
    const gate = Promise.withResolvers();
    try {
      const handle = await startSixFriends(secrets, async () => {
        calls.push("停流");
        await gate.promise;
        if (reason === "停流") throw Error("合成停流失败");
      });
      const done = handle.stop();
      assert.equal(handle.stop(), done);
      await Promise.resolve();
      assert.deepEqual(calls, ["存储", "校验", "恢复", "目录", "内存监听", "停流"]);
      gate.resolve();
      await assert.rejects(done, reason === "停流" ? /外层停流/ : /停点或服务回收/);
      assert.equal(handle.stop(), done);
      assert.deepEqual(calls.slice(6), ["关目录", "关库"]);
    } finally {
      gate.resolve();
      fault = undefined;
    }
  });
}

test("七款正式宿主在非测试绑定下提供五人、八人开桌，不加载临时身份服务", async () => {
  calls.length = 0;
  sevenAllowed = true;
  try {
    const handle = await startSevenFriends(secrets, ingress);
    try {
      assert.deepEqual(directory.games, [...six, "fh5", "fh8"]);
      assert.equal(config.oauth.mode, "discord-production");
      assert.equal(services.catalog, "seven");
      assert.deepEqual(calls, ["存储", "校验", "恢复", "目录", "内存监听"]);
      await assert.rejects(buildProductionSevenServer(config, services, adapter), /绑定不符/);
      for (const size of [5, 8]) {
        const game = `fh${size}`;
        assert.equal(directory.capacity(game), size);
        const created = await entry.request(
          {
            ...area,
            op: "create",
            game,
            actorId: String(200 + size),
            interactionId: String(500 + size),
          },
          directory,
        );
        assert.equal(created.status, "ok");
        assert.equal(created.game, game);
        assert.equal(new URL(created.link).origin, origin);
      }
      assert.equal(
        (await entry.request({ ...area, op: "game", game: "fh8", channelId: "200" }, directory))
          .status,
        "forbidden",
      );
    } finally {
      await handle.stop();
    }
    assert.deepEqual(calls.slice(-3), ["停流", "关目录", "关库"]);
  } finally {
    sevenAllowed = false;
  }
});

// 仅临时专库脚本按需加载。只替换合成授权、临时库和进程间传输，目录、签发、存储和房间均取服务端产物。
import { channel } from "node:diagnostics_channel";
import { registerHooks } from "node:module";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { webPaths } from "@odysseia/core";
import { localSixConfig } from "@odysseia/server/six";
import { fixtureGuildId, need, syntheticIssuer } from "../free-v2-01/fixture-four.mjs";

need(
  process.env.NODE_ENV === "development" &&
    process.env.ODYSSEIA_PARTY_QA === "temporary" &&
    process.env.ODYSSEIA_PARTY_INVITE === "1" &&
    !process.stdin.isTTY &&
    process.argv[1] &&
    !relative(process.argv[1], fileURLToPath(new URL("./storage.mjs", import.meta.url))),
  "好友联调仅限临时库入口",
);

// 临时专库不连接实际 Bot 大厅通道，好友建房和邀请仍走同版业务入口。
export function webAreaPort(guildId) {
  need(guildId === fixtureGuildId, "临时库范围不符");
  return undefined;
}

const friendOrigin = "https://games.example.invalid";

// 正式构造器照常检查身份来源，套接字和所有数据写入只允许本次合成专库。
export function connectServices(config, catalog) {
  const own = active?.local;
  need(
    own &&
      catalog === "six" &&
      config.origin === friendOrigin &&
      config.port === 3061 &&
      config.database.port === 55581 &&
      config.redis.port === 56581 &&
      own.host === "127.0.0.1" &&
      own.database.host === own.host &&
      own.redis.host === own.host &&
      own.database.port === 55561 &&
      own.database.database === "odysseia_party_test" &&
      own.redis.port === 56561,
    "合成入口和隔离专库不匹配",
  );
  return active.connect(own, catalog);
}
const area = { guildId: fixtureGuildId, channelId: "303" };
let active;
let serial = 0;

export function privatePolicy() {
  need(active && !active.request, "合成授权未就绪");
  return {
    origin: friendOrigin,
    guildId: area.guildId,
    applicationId: active.clientId,
    rules: [{ guildId: area.guildId, roleIds: ["202"] }],
    policyVersion: 1,
    areas: { allowed: (id, parent) => id === area.channelId && parent === undefined },
    entryRevision: () => "normal",
    tableAllowed: { gamesFor: () => ["x1", "d1", "m1", "m2", "fuse", "fog"] },
  };
}
export const discordSocket = () => "合成进程通道";
export async function listenDiscord(socket, entry, directory) {
  const state = active;
  need(state && !state.request && socket === discordSocket(), "合成通道装配");
  state.request = (actorId, op, data) =>
    entry.request({ ...area, actorId, op, interactionId: String(++serial), ...data }, directory);
  return async () => {
    state.request = undefined;
    state.stopped = true;
  };
}

function locator(reply, game) {
  need(reply.status === "ok" && reply.game === game, "未签发本人入口");
  const url = new URL(reply.link);
  need(
    url.origin === friendOrigin &&
      url.pathname === "/invite" &&
      !url.search &&
      /^#locator=[\w-]{43}$/.test(url.hash),
    "个人入口格式",
  );
  return url.hash.slice("#locator=".length);
}

function scenario(state, db, { game, identities, count }) {
  const [host, target, other] = identities.map((u) => u.id);
  const request = state.request;
  let accepted;
  async function audit(roomId, rematchId) {
    const { rows } = await db.query(
      `SELECT s.seat, a.discord_id FROM private_seat s JOIN account a ON a.id=s.account_id
       WHERE s.room_id=$1 ORDER BY s.seat`,
      [roomId],
    );
    need(
      rows.length === count &&
        rows.every((r, i) => r.seat === i && r.discord_id === identities[i].id),
      "专库原席与合成身份不符",
    );
    if (!rematchId) return;
    const { rows: entries } = await db.query(
      `SELECT count(*) FILTER (WHERE event->>'kind'='create')::int AS created,
              count(*) FILTER (WHERE event->>'kind'='join')::int AS joined,
              count(*) FILTER (WHERE event->>'kind'='again' AND event->>'seq'='1'
                               AND event->>'gameId'=$3)::int AS rematches
       FROM private_event WHERE room_id=$1 AND event->>'game'=$2`,
      [roomId, game, rematchId],
    );
    const [{ created, joined, rematches }] = entries;
    need(created === 1 && joined === count - 1 && rematches === 1, "原房建桌、入席或再开记录不符");
  }
  async function enter(peers) {
    need(peers.length === count, "好友桌人数不符");
    const url = locator(await request(host, "create", { game }), game);
    await peers[0].join(url);
    await peers[0].join(url, true);
    const created = await peers[0].send({ type: "sync" });
    need(
      created?.game === game &&
        created.phase === "waiting" &&
        created.self === 0 &&
        created.locator === null &&
        created.members.length === 1,
      "邀请建房未就绪",
    );
    for (let i = 1; i < count; i++) {
      const targetId = identities[i].id;
      const offer = await request(host, "invite", { game, targetId });
      need(
        offer.status === "invited" &&
          offer.members === i &&
          offer.capacity === count &&
          !offer.link &&
          offer.inviteId,
        "定向邀请未签发",
      );
      const ref = { inviteId: offer.inviteId };
      const link = locator(await request(targetId, "join", ref), game);
      if (i === 1) {
        accepted = offer.inviteId;
        need((await request(other, "join", ref)).status === "forbidden", "非本人领取邀请");
        await peers[2].join(link, true);
        need((await peers[2].send({ type: "sync" })) === null, "转发占席");
      }
      // peer.join 自带相同中转引用的重兑断言。再次定位另外核验同一入口不能重领。
      await peers[i].join(link);
      await peers[i].join(link, true);
      need((await request(targetId, "join", ref)).status === "expired", "定向邀请重复领用");
    }
    const full = await request(host, "invite", { game });
    need(full.status === "full" && full.members === count && full.online === count, "满席目录");
    await audit(created.roomId);
    return created;
  }
  async function restored(roomId, inviteId) {
    await audit(roomId);
    // 旧卡不能再次消费。没有指定卡时，已有席位应引导回原桌。
    need(
      inviteId && (await request(target, "join", { inviteId })).status === "expired",
      "旧卡重新生效",
    );
    need((await request(target, "join")).status === "occupied", "停启后未提示原席");
    for (const { id } of identities) {
      const mine = await request(id, "mine");
      need(
        mine.status === "ok" &&
          mine.game === game &&
          mine.members === count &&
          mine.capacity === count &&
          mine.online === count &&
          mine.playing === 1 &&
          mine.link === `${friendOrigin}/`,
        "停启后原房目录不符",
      );
    }
  }
  return { enter, audit, restored, accepted: () => accepted };
}

export async function openInvited(env, identities, plan, db) {
  need(
    !active &&
      ((plan.game === "fuse" && plan.count === 5) || (plan.game === "fog" && plan.count === 4)),
    "仅限单实例合成派对桌",
  );
  const clientId = env.DISCORD_CLIENT_ID;
  const issuer = syntheticIssuer(
    { oauth: { clientId, redirectUri: friendOrigin + webPaths.callback } },
    identities,
  );
  const community = import.meta.resolve("@odysseia/server/community");
  const init = channel("fastify.initialization");
  const apps = [];
  const capture = ({ fastify }) => apps.push(fastify);
  const previous = globalThis.fetch;
  const { connectServices: connect } = await import(new URL("./services.js", community).href);
  const state = { clientId, connect, local: localSixConfig(env) };
  let handle;
  async function stop() {
    try {
      await handle?.stop();
      if (handle) need(state.drained && state.stopped, "好友服未完成停流");
    } finally {
      active = undefined;
      globalThis.fetch = previous;
    }
  }
  active = state;
  globalThis.fetch = issuer.transport;
  try {
    // 仅在本次启动期间，限制到 community.js 的外部依赖。真实配置和通道不加载。
    const hook = registerHooks({
      resolve(name, context, next) {
        if (
          name === "@odysseia/bot/authorization" ||
          (name === "./services.js" && context.parentURL === community) ||
          name === "./discord-socket.js" ||
          name === "./web-area-port.js"
        ) {
          need(context.parentURL === community, "好友入口导入来源异常");
          return { shortCircuit: true, url: import.meta.url };
        }
        return next(name, context);
      },
    });
    init.subscribe(capture);
    try {
      const { startSixFriends } = await import("@odysseia/server/community");
      handle = await startSixFriends(
        {
          clientSecret: env.DISCORD_CLIENT_SECRET,
          sessionSecret: env.SESSION_SECRET,
          postgresPassword: env.LOCAL_PG_PASSWORD,
          redisPassword: env.LOCAL_REDIS_PASSWORD,
        },
        async () => {
          state.drained = true;
        },
      );
    } finally {
      init.unsubscribe(capture);
      hook.deregister();
    }
    const [app] = apps;
    need(
      apps.length === 1 &&
        app.server.listening &&
        state.request &&
        handle.host === "127.0.0.1" &&
        handle.port === 3061,
      "好友进程或回环监听不符",
    );
    return {
      app,
      stop,
      issuer,
      origin: friendOrigin,
      target: `http://${handle.host}:${handle.port}`,
      friend: scenario(state, db, plan),
    };
  } catch (error) {
    await stop();
    throw error;
  }
}

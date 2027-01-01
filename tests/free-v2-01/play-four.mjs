// 用法见同目录说明。只对注入的 Fastify 发 HTTP 请求，实际 WebSocket 只连本次回环随机端口。
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual as same } from "node:util";
import { webPaths as path } from "@odysseia/core";
import { roomEvents } from "@odysseia/core/room";
import { io } from "socket.io-client";
import { launchPort } from "../free-v2-15/launch-port.mjs";
import { need, withFour } from "./fixture-four.mjs";

let phase = "装配";
const keys = (obj, allowed) => same(Object.keys(obj).sort(), allowed.split(" ").sort());
const sync = { type: "sync" };

// 快速连走的整局脚本按席串行发包，给每秒 20 笔的真实限额留余量。绝不自动重发。
export function paced(client) {
  let last = performance.now();
  return async (command, denied) => {
    const wait = 65 - (performance.now() - last);
    if (wait > 0) await delay(Math.ceil(wait));
    const reply = await client.send(command, denied);
    last = performance.now();
    return reply;
  };
}

export async function peer(
  { app, origin, front, issue, plan, offers, plans, viaDiscord = false, roomSocial = false },
  i,
  sockets,
  resume,
) {
  const jar = new Map(),
    pushes = [],
    replies = [];
  const cookie = () => Array.from(jar, ([k, v]) => k + "=" + v).join("; ");
  async function request(method, url, payload, headers = {}) {
    const res = await app.inject({
      method,
      url,
      headers: { origin, cookie: cookie(), ...headers },
      ...(payload === undefined ? {} : { payload }),
    });
    for (const c of res.cookies) {
      if (c.value) jar.set(c.name, c.value);
      else jar.delete(c.name);
    }
    return res;
  }
  async function csrf() {
    const res = await request("POST", path.bootstrap);
    need(res.statusCode === 200 && res.json().csrfToken, "预会话");
    return res.json().csrfToken;
  }
  async function post(url, payload, ref) {
    return request("POST", url, payload, {
      "x-csrf-token": await csrf(),
      ...(ref ? { "x-invitation-ref": ref } : {}),
    });
  }
  phase = "合成登录";
  const begin = await post(path.begin, { version: 1, destination: "home" });
  need(begin.statusCode === 200, "授权入口");
  const u = new URL(issue(plan.game, i, begin.json().authorizationUrl));
  need(u.pathname === path.callback, "回调路径");
  const callback = await request("GET", u.pathname + u.search);
  need(
    callback.statusCode === 303 &&
      callback.headers.location === origin + "/" &&
      jar.has("od_session"),
    "授权回调",
  );
  // 私服的房主也从个人入口查座、握手和兑换。实例恢复只同步原席。
  const invited = !resume && (viaDiscord || i > 0 || plan.game === "visitor");
  const me = await request(
    "GET",
    path.session,
    undefined,
    invited ? { "x-invitation-ref": "seat" } : {},
  );
  need(
    me.statusCode === 200 && me.json().user.displayName === plan.identities[i].username,
    "本人会话",
  );
  phase = "回环握手";
  const { invitationIntent } = me.json();
  need(invited ? /^[\w-]{43}$/.test(invitationIntent) : invitationIntent === undefined, "查座绑定");
  const socket = io(front.target, {
    autoConnect: false,
    forceNew: true,
    reconnection: false,
    transports: ["websocket"],
    timeout: 5000,
    auth: {
      csrfToken: await csrf(),
      ...(offers.length === 6 ? { catalog: "six" } : {}),
      ...(invited ? { invitationIntent } : {}),
    },
    extraHeaders: { Origin: origin, Cookie: cookie() },
  });
  sockets.push(socket);
  socket.onAny((name, ...args) => pushes.push({ name, args }));
  await new Promise((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("connect_error", () => reject(Error("握手失败")));
    socket.connect();
  });
  async function send(c, denied) {
    const ack = await socket.timeout(5000).emitWithAck(roomEvents.command, c);
    if (denied) {
      need(same(ack, { ok: false, code: denied }), "跨玩法命令应拒绝");
      return;
    }
    // 只有成功同步带当前权限及本次装配的完整目录。
    const syncing = c.type === "sync";
    need(ack.code !== "RATE_LIMITED", "联调命令超出限额");
    need(
      ack.ok === true &&
        keys(
          ack,
          syncing
            ? viaDiscord
              ? roomSocial
                ? "ok room offers scope viaDiscord roomSocial"
                : "ok room offers scope viaDiscord"
              : "ok room offers scope"
            : "ok room",
        ) &&
        (!syncing || !viaDiscord || ack.viaDiscord === true) &&
        (!syncing ||
          !roomSocial ||
          (viaDiscord && offers.length === 6 && ack.roomSocial === true)) &&
        (!syncing ||
          (ack.scope === "full" &&
            offers.length === (plans?.length ?? 4) &&
            same(ack.offers, offers))),
      "回执、权限及开桌选项",
    );
    replies.push(ack.room);
    return ack.room;
  }
  const first = await send(sync);
  if (resume)
    need(
      first?.phase === "playing" &&
        first.game === plan.game &&
        first.self === i &&
        first.roomId === resume.roomId &&
        first.gameId === resume.gameId &&
        first.epoch === resume.epoch + 1 &&
        first.stateVersion === resume.stateVersion,
      "原局重新授权",
    );
  else need(first === null, "初始空席");
  async function locate(locator) {
    const located = await post(path.locate, { version: 1, locator });
    need(located.statusCode === 200, "定位");
    const ref = located.json().invitationRef;
    need(ref && ref !== locator, "独立邀请引用");
    return ref;
  }
  async function redeem(ref, denied = false) {
    const bound = invited ? `${ref}.${invitationIntent}` : ref;
    const result = await post(path.restore, { version: 1 }, bound);
    if (denied) {
      need(
        result.statusCode === 403 && result.json().error.code === "ROOM_UNAVAILABLE",
        "跨房邀请应拒绝",
      );
      return;
    }
    need(result.statusCode === 200 && result.json().ok === true, "邀请入席");
    delete socket.auth.invitationIntent;
    const again = await post(path.restore, { version: 1 }, bound);
    need(
      again.statusCode === 403 && again.json().error.code === "ROOM_UNAVAILABLE",
      "邀请只兑一次",
    );
  }
  const join = async (locator, denied = false) => redeem(await locate(locator), denied);
  return { send, join, locate, redeem, pushes, replies, socket };
}

// 对照内存已提交快照，逐席核真实推送与回执。以服务端发给该席的同次时间重建帧。
function checkView(room, i, plan, port, records) {
  if (room === null) return;
  const { count, game } = plan;
  const base = "mode game roomId self epoch version readyEpoch host timing members phase gameId";
  need(
    room.mode === "free" &&
      room.game === game &&
      room.self === i &&
      room.host === 0 &&
      room.members.length <= count &&
      room.roomId === records[0].record.id &&
      room.members.every(
        (m, j) =>
          keys(m, "seat displayName ready online reconnectUntil") &&
          m.seat === j &&
          m.displayName === plan.identities[j].username,
      ),
    "房间受众",
  );
  if (room.phase === "waiting") {
    need(
      keys(room, base + " locator") &&
        room.gameId === null &&
        (i === 0 && room.members.length < count ? !!room.locator : room.locator === null),
      "邀请可见范围",
    );
    return;
  }
  need(room.phase === "playing" && keys(room, base + " frame stateVersion"), "对局外层");
  const { frame } = room,
    v = frame.view;
  need(
    v.viewerSeat === i &&
      frame.game === game &&
      frame.epoch === room.epoch &&
      v.gameId === room.gameId &&
      !["deck", "wall", "draws", "journal", "events", "snapshot", "random"].some((k) => k in v),
    "投影归属",
  );
  const exact = records.some(({ record }) => {
    const r = record.snapshot;
    if (r.gameId !== room.gameId || r.publicRevision !== room.version || r.epoch !== room.epoch)
      return false;
    const at = frame.clock?.now;
    if (!Number.isSafeInteger(at) || at < r.at) return false;
    const state = port.restore(r.snapshot);
    const target = (seat) => port.project(state, { gameId: r.gameId, epoch: r.epoch, seat }, at);
    const own = target(i),
      pub = target(null)?.frame;
    if (!pub || !own || own.stateVersion !== room.stateVersion) return false;
    const expected = JSON.parse(JSON.stringify(own.frame));
    const deadline = game === "x1" ? port.mainDeadline(state) : port.timer(state)?.deadline;
    expected.clock = { now: at, deadline, version: own.stateVersion };
    expected.view.seats = plan.identities.map((u) => ({ name: u.username, offline: false }));
    if (!Number.isSafeInteger(deadline) || at >= deadline || !same(frame, expected)) return false;
    const common = { ...v };
    delete common.viewerSeat;
    delete common.seats;
    if (game === "x1") {
      need(v.seat === i && !("allowed" in pub), "象棋席位");
      for (const k of ["seat", "legal", "now", "pending"]) delete common[k];
    } else {
      const k = game === "d1" ? "self" : "mine";
      need(v[k]?.hand && pub.view[k] === null, "私有手牌");
      common[k] = null;
    }
    return same(common, JSON.parse(JSON.stringify(pub.view)));
  });
  need(exact, "本人帧或公开字段不符");
}

export function opening(game, views, installed) {
  const p = views[0];
  if (game === "x1") {
    const red = p.red;
    need(
      views[red].legal.some((m) => m.from === "h2" && m.to === "e2") &&
        views[1 - red].legal.length === 0 &&
        views.every((v) => v.turn === "red" && !v.line.length),
      "红方合法着",
    );
    return [red, { type: "move", from: "h2", to: "e2" }];
  }
  const ids = new Set();
  for (const v of views) {
    const hand = game === "d1" ? v.self.hand : v.mine.hand.concealed;
    need(
      hand.length === (game === "d1" ? 17 : v.viewerSeat === p.dealer ? 14 : 13),
      "各席起手张数",
    );
    for (const tile of hand) {
      const id = typeof tile === "number" ? tile : tile.id;
      need(Number.isInteger(id) && !ids.has(id), "手牌实体跨席");
      ids.add(id);
    }
  }
  if (game === "d1") return [p.actor, { type: "call", yes: true }];
  if (game === "m1")
    return [p.actor, views[p.actor].mine.actions.find((a) => a.kind === "discard")];
  return [0, { kind: "swap", tiles: installed.sichuanRules.defaultSwap(p.mine.hand.concealed) }];
}

const read = (t) => Promise.all(t.peers.map((p) => p.send(sync)));
function verify(t, accounts) {
  const {
    plan,
    peers,
    port,
    roomId,
    gameId,
    before,
    records,
    cmd,
    actor,
    after,
    seen,
    accepted,
    replayed,
  } = t;
  const { game, count } = plan;
  const last = records.at(-1),
    secret = game === "m2";
  for (const [kind, n] of [
    ["create", 1],
    ["join", count - 1],
    ["ready", count],
    ["act", 1],
  ])
    need(records.filter((c) => c.event.kind === kind).length === n, "房间事件笔数");
  need(
    records.length === t.start + 1 &&
      last.event.kind === "act" &&
      last.event.gameId === gameId &&
      last.event.seq === records[t.start - 1].event.seq + 1 &&
      last.receipts.length === 1 &&
      last.receipts[0].owner === accounts.get(plan.identities[actor].id).accountId &&
      last.receipts[0].actionId === cmd.actionId &&
      last.members.length === count &&
      plan.identities.every((u, i) =>
        last.members.some((m) => m.seat === i && m.id === accounts.get(u.id).accountId),
      ),
    "首步回执或占席归属",
  );
  for (const r of [accepted, replayed, t.hostReplay, ...t.final]) {
    need(
      r.gameId === gameId &&
        r.roomId === roomId &&
        r.version === after[0].version &&
        r.stateVersion === after[0].stateVersion &&
        r.frame.clock.deadline === after[0].frame.clock.deadline,
      "同号未读回当前局",
    );
  }
  // 川麻按手牌原顺序保存三张实体，命令则可能按牌面排序。
  const locked = secret
    ? before[actor].frame.view.mine.hand.concealed.filter((t) => cmd.action.tiles.includes(t))
    : null;
  if (secret) need(locked.length === 3 && new Set(locked).size === 3, "换牌实体");
  for (const [i, p] of peers.entries()) {
    const r = after[i],
      v = r.frame.view;
    need(
      r.gameId === gameId &&
        r.version === before[i].version + (secret ? 0 : 1) &&
        r.stateVersion === before[i].stateVersion + (secret ? 0 : 1),
      "公开版本",
    );
    if (game === "x1")
      need(
        v.turn === "black" &&
          same(v.line, [{ from: "h2", to: "e2" }]) &&
          !same(v.board, before[i].frame.view.board) &&
          v.legal.length > 0 === (i !== actor),
        "转黑行棋",
      );
    if (game === "d1") need(v.self.seat === i && v.phase === "rob" && v.bottom === null, "叫地主");
    if (game === "m1") need(v.river.length === 1 && v.river[0].seat === actor, "首弃牌");
    if (secret) {
      for (const current of [
        v,
        t.final[i].frame.view,
        ...(i === actor ? [accepted.frame.view, replayed.frame.view] : []),
      ])
        need(
          i === actor ? same(current.mine.locked, locked) : current.mine.locked === null,
          "换牌仅本人可见",
        );
    }
    need(
      p.pushes.slice(0, seen[i]).some((e) => e.args[0]?.phase === "playing"),
      "开局推送",
    );
    const fresh = p.pushes.slice(seen[i]);
    need(
      secret && i !== actor
        ? !fresh.length
        : fresh.length === 1 && fresh[0].args[0]?.version === r.version,
      "首步推送范围",
    );
    if (secret && i === actor)
      need(same(fresh[0].args[0].frame.view.mine.locked, locked), "本人锁定推送");
    let seated = false;
    for (const { name, args } of p.pushes) {
      need(
        name === roomEvents.state && args.length === 1 && (!seated || args[0] !== null),
        "推送类型与在席连续性",
      );
      if (args[0]) seated = true;
      checkView(args[0], i, plan, port, records);
    }
    for (const reply of p.replies) checkView(reply, i, plan, port, records);
  }
}

async function playFour(lab) {
  const { plans, installed, logs, accounts } = lab,
    sockets = [],
    tables = [];
  try {
    for (const plan of plans) {
      const peers = [];
      for (let i = 0; i < plan.count; i++) peers.push(await peer({ ...lab, plan }, i, sockets));
      tables.push({ plan, peers, host: peers[0], port: launchPort(plan, installed[plan.game]) });
    }
    need(
      accounts.size === 13 && new Set([...accounts.values()].map((a) => a.accountId)).size === 13,
      "独立账户",
    );
    phase = "四桌建房";
    // 刻意同号、不同账户，不能按全服动作号互相覆盖。
    const createId = randomUUID();
    for (const t of tables) {
      t.create = {
        type: "create",
        actionId: createId,
        mode: "free",
        game: t.plan.game,
        preset: "standard",
      };
      const first = await t.host.send(t.create);
      need(first.phase === "waiting" && first.self === 0 && first.locator, "房主邀请");
      t.roomId = first.roomId;
      t.locator = first.locator;
      t.records = logs.get(t.roomId);
    }
    need(logs.size === 4 && new Set(tables.map((t) => t.locator)).size === 4, "独立四桌");
    phase = "未满跨玩法拒绝";
    for (const [i, t] of tables.entries()) {
      const other = tables[(i + 1) % 4];
      await t.host.join(other.locator, true);
      await t.host.send({ ...t.create, game: other.plan.game }, "BAD_COMMAND");
      await t.host.send(
        { ...t.create, game: other.plan.game, actionId: randomUUID() },
        "ROOM_UNAVAILABLE",
      );
      const again = await t.host.send(t.create);
      need(
        again.roomId === t.roomId && again.locator === t.locator && again.members.length === 1,
        "拒绝后保留原房",
      );
    }
    need(logs.size === 4 && tables.every((t) => t.records.length === 1), "拒绝与同号不得落账");
    phase = "本桌邀请与重复拒绝";
    for (const t of tables) {
      for (const p of t.peers.slice(1)) await p.join(t.locator);
      const full = await read(t);
      t.readyEpoch = full[0].readyEpoch;
      need(
        full.every(
          (r, i) =>
            r.self === i &&
            r.roomId === t.roomId &&
            r.phase === "waiting" &&
            r.members.length === t.plan.count &&
            r.members.every((m) => m.online && !m.ready) &&
            r.readyEpoch === t.readyEpoch &&
            r.locator === null,
        ),
        "全席待确认",
      );
    }
    phase = "四桌开局";
    const ready = (t, p) =>
      p.send({
        type: "ready",
        actionId: randomUUID(),
        roomId: t.roomId,
        gameId: null,
        readyEpoch: t.readyEpoch,
        ready: true,
      });
    for (const t of tables)
      for (const [i, p] of t.peers.slice(0, -1).entries()) {
        const r = await ready(t, p);
        need(r.phase === "waiting" && r.members[i].ready, "末席前不开局");
      }
    await Promise.all(
      tables.map(async (t) => {
        const started = await ready(t, t.peers.at(-1));
        t.gameId = started.gameId;
        t.before = await read(t);
        need(
          t.gameId && t.before.every((r) => r.phase === "playing" && r.gameId === t.gameId),
          "本桌同局",
        );
        t.seen = t.peers.map((p) => p.pushes.length);
        t.start = t.records.length;
      }),
    );
    need(new Set(tables.map((t) => t.gameId)).size === 4, "独立对局");
    phase = "四桌首步";
    const actionId = randomUUID();
    for (const t of tables) {
      const game = t.plan.game;
      const [actor, action] = opening(
        game,
        t.before.map((r) => r.frame.view),
        installed[game],
      );
      t.actor = actor;
      t.cmd = {
        type: "act",
        actionId,
        roomId: t.roomId,
        gameId: t.gameId,
        expectedVersion: t.before[actor].stateVersion,
        action,
      };
    }
    await Promise.all(
      tables.map(async (t) => {
        t.accepted = await t.peers[t.actor].send(t.cmd);
        t.after = await read(t);
      }),
    );
    phase = "跨桌完成后原号重读";
    await Promise.all(
      tables.map(async (t) => {
        t.replayed = await t.peers[t.actor].send(t.cmd);
        t.hostReplay = await t.host.send(t.create);
        t.final = await read(t);
      }),
    );
    need(logs.size === 4 && sockets.length === 13 && sockets.every((s) => s.connected), "四桌在线");
    for (const t of tables) {
      phase = t.plan.game + " 受众、时钟与回执";
      verify(t, accounts);
    }
    phase = "关闭";
  } finally {
    for (const socket of sockets) socket.disconnect();
  }
}

if (import.meta.main) {
  if (process.argv.length !== 2 || process.env.NODE_ENV !== "test") {
    console.error("只允许在 NODE_ENV=test 的独立子进程中无参运行");
    process.exitCode = 2;
  } else {
    try {
      await withFour(playFour);
      console.log(
        "同一实例四桌 13 席合成登录与 Socket.IO 回环通过，跨房拒绝、首步、同号重读、逐席投影及内存日志通过",
      );
    } catch {
      console.error("四桌未通过，阶段", phase);
      process.exitCode = 1;
    }
  }
}

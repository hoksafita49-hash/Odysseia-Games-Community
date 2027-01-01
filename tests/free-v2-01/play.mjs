// 用法见同目录说明。只对注入的 Fastify 发 HTTP 请求，实际 WebSocket 只连本次回环随机端口。
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual as same } from "node:util";
import { webPaths as path } from "@odysseia/core";
import { roomEvents } from "@odysseia/core/room";
import { io } from "socket.io-client";
import { launchPort } from "../free-v2-15/launch-port.mjs";
import { need, withTable } from "./fixture.mjs";

let phase = "装配";
const keys = (obj, allowed) => same(Object.keys(obj).sort(), allowed.split(" ").sort());
const sync = { type: "sync" };

async function peer({ app, origin, front, issue, plan }, i, sockets) {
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
  const u = new URL(issue(i, begin.json().authorizationUrl));
  need(u.pathname === path.callback, "回调路径");
  const callback = await request("GET", u.pathname + u.search);
  need(
    callback.statusCode === 303 &&
      callback.headers.location === origin + "/" &&
      jar.has("od_session"),
    "授权回调",
  );
  const me = await request("GET", path.session);
  need(
    me.statusCode === 200 && me.json().user.displayName === plan.identities[i].username,
    "本人会话",
  );
  phase = "回环握手";
  const socket = io(front.target, {
    autoConnect: false,
    forceNew: true,
    reconnection: false,
    transports: ["websocket"],
    timeout: 5000,
    auth: { csrfToken: await csrf() },
    extraHeaders: { Origin: origin, Cookie: cookie() },
  });
  sockets.push(socket);
  socket.onAny((name, ...args) => pushes.push({ name, args }));
  await new Promise((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("connect_error", () => reject(Error("握手失败")));
    socket.connect();
  });
  async function send(c) {
    const ack = await socket.timeout(5000).emitWithAck(roomEvents.command, c);
    const syncing = c.type === "sync";
    need(
      ack.ok === true &&
        keys(ack, syncing ? "ok room scope" : "ok room") &&
        (!syncing || ack.scope === "full"),
      "回执及权限",
    );
    replies.push(ack.room);
    return ack.room;
  }
  need((await send(sync)) === null, "初始空席");
  async function join(locator) {
    const located = await post(path.locate, { version: 1, locator });
    need(located.statusCode === 200, "定位");
    const ref = located.json().invitationRef;
    need(ref && ref !== locator, "独立邀请引用");
    const result = await post(path.restore, { version: 1 }, ref);
    need(result.statusCode === 200 && result.json().ok === true, "邀请入席");
    const again = await post(path.restore, { version: 1 }, ref);
    need(
      again.statusCode === 403 && again.json().error.code === "ROOM_UNAVAILABLE",
      "邀请只兑一次",
    );
  }
  return { send, join, pushes, replies };
}

// 对照内存已提交快照，逐席核真实推送与回执。按已提交快照、同次取时及在席身份比对整帧。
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

function opening(game, views, installed) {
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
    return [p.dealer, { kind: "discard", tile: views[p.dealer].mine.hand.concealed[0] }];
  return [0, { kind: "swap", tiles: installed.sichuanRules.defaultSwap(p.mine.hand.concealed) }];
}

async function play(lab) {
  const { plan, installed, accounts, changes } = lab,
    { game, count } = plan;
  const port = launchPort(plan, installed),
    sockets = [],
    peers = [];
  const read = () => Promise.all(peers.map((p) => p.send(sync)));
  try {
    for (let i = 0; i < count; i++) peers.push(await peer(lab, i, sockets));
    phase = "房主建房";
    const first = await peers[0].send({
      type: "create",
      actionId: randomUUID(),
      mode: "free",
      game,
      preset: "standard",
    });
    const { roomId, locator } = first;
    need(first.phase === "waiting" && first.self === 0 && locator, "房主邀请");
    phase = "邀请与重复拒绝";
    for (const p of peers.slice(1)) await p.join(locator);
    const full = await read(),
      readyEpoch = full[0].readyEpoch;
    need(
      full.every(
        (r, i) =>
          r.self === i &&
          r.roomId === roomId &&
          r.phase === "waiting" &&
          r.members.length === count &&
          r.members.every((m) => m.online && !m.ready) &&
          r.readyEpoch === readyEpoch &&
          r.locator === null,
      ),
      "全席待确认",
    );
    phase = "逐席准备";
    for (let i = 0; i < count; i++) {
      const r = await peers[i].send({
        type: "ready",
        actionId: randomUUID(),
        roomId,
        gameId: null,
        readyEpoch,
        ready: true,
      });
      need(
        i === count - 1 ? r.phase === "playing" : r.phase === "waiting" && r.members[i].ready,
        "末席才开局",
      );
    }
    const before = await read(),
      gameId = before[0].gameId;
    need(gameId && before.every((r) => r.phase === "playing" && r.gameId === gameId), "同局");
    phase = "首步与原号重读";
    const [actor, action] = opening(
      game,
      before.map((r) => r.frame.view),
      installed,
    );
    const cmd = {
      type: "act",
      actionId: randomUUID(),
      roomId,
      gameId,
      expectedVersion: before[actor].stateVersion,
      action,
    };
    const offset = changes.length,
      seen = peers.map((p) => p.pushes.length);
    const accepted = await peers[actor].send(cmd);
    const replay = await peers[actor].send(cmd);
    const after = await read(),
      last = changes.at(-1);
    need(
      changes.length === offset + 1 &&
        last.event.kind === "act" &&
        last.event.gameId === gameId &&
        last.event.seq === changes[offset - 1].event.seq + 1 &&
        last.receipts.length === 1 &&
        last.receipts[0].owner === accounts.get(plan.identities[actor].id).accountId &&
        last.receipts[0].actionId === cmd.actionId &&
        replay.version === accepted.version &&
        replay.stateVersion === accepted.stateVersion,
      "唯一首步",
    );
    for (const [kind, n] of [
      ["create", 1],
      ["join", count - 1],
      ["ready", count],
      ["act", 1],
    ])
      need(changes.filter((c) => c.event.kind === kind).length === n, "日志笔数");
    phase = "受众与推送";
    for (const [i, p] of peers.entries()) {
      const r = after[i],
        v = r.frame.view,
        secret = game === "m2";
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
      if (game === "d1")
        need(v.self.seat === i && v.phase === "rob" && v.bottom === null, "叫地主");
      if (game === "m1") need(v.river.length === 1 && v.river[0].seat === actor, "首弃牌");
      if (secret)
        need(i === actor ? v.mine.locked?.length === 3 : v.mine.locked === null, "换牌仅本人可见");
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
      for (const { name, args } of p.pushes) {
        need(name === roomEvents.state && args.length === 1, "推送类型");
        checkView(args[0], i, plan, port, changes);
      }
      for (const reply of p.replies) checkView(reply, i, plan, port, changes);
    }
    need(
      sockets.every((s) => s.connected),
      "全席在线",
    );
  } finally {
    for (const socket of sockets) socket.disconnect();
  }
}

const [game, ...rest] = process.argv.slice(2);
if (rest.length || !["x1", "d1", "m1", "m2"].includes(game)) {
  console.error("请只指定一种玩法 x1、d1、m1 或 m2");
  process.exitCode = 2;
} else {
  try {
    await withTable(game, play);
    console.log(game, "合成授权、真实回环、邀请、开局、首步、重读、逐席投影通过，内存存储");
  } catch {
    console.error(game, "未通过，阶段", phase);
    process.exitCode = 1;
  }
}

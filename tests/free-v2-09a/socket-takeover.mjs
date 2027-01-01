// 仅限 withFour 本机合成会话。测试同实例换连接，停机重授权另见 socket-recovery。
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual as same } from "node:util";
import { roomEvents } from "@odysseia/core/room";
import { io } from "socket.io-client";
import { need, withFour } from "../free-v2-01/fixture-four.mjs";
import { closeAt, lockDeal } from "./response-time.mjs";
import { act, checkTable, openMahjong, stable } from "./socket-finish.mjs";

const occupied = "原席已在其他端连接";
const sync = { type: "sync" };
let stage = "隔离装配";

function connect(socket, expected) {
  return new Promise((resolve, reject) => {
    const connected = () => done("上线");
    const denied = (error) => done(error.message === occupied ? occupied : "握手异常");
    const timer = setTimeout(() => done("超时"), 4500);
    function done(actual) {
      clearTimeout(timer);
      socket.off("connect", connected);
      socket.off("connect_error", denied);
      if (actual === expected) resolve();
      else reject(Error("连接归属不符"));
    }
    socket.once("connect", connected);
    socket.once("connect_error", denied);
    socket.connect();
  });
}

function preserved(prior, current) {
  need(
    current?.frame?.clock.now >= prior.frame.clock.now && same(stable(current), stable(prior)),
    "接管改变了同席私锁、公开进度或截止",
  );
}

// before[previous.seat] 已更新为 secretReceipt 返回的本人锁定投影。
// 原 table 的游标仍指向各席业务推送队尾；新连接的入场首帧另验，不当作新动作。
export async function takeoverMahjong({ lab, table, sockets, before, previous }) {
  const { seat, command, room } = previous;
  const { clients, roomId } = table;
  const retired = clients[seat],
    old = retired.socket;
  const target = new URL(lab.front.target);
  need(
    process.env.NODE_ENV === "test" &&
      target.protocol === "http:" &&
      target.hostname === "127.0.0.1" &&
      target.port &&
      target.origin === lab.front.target &&
      new URL(old.io.uri).origin === target.origin &&
      old.connected &&
      sockets.includes(old) &&
      !old.auth?.takeover,
    "仅限本次四席回环",
  );
  need(
    ["m1", "m2"].includes(room.game) &&
      before.length === 4 &&
      room.self === seat &&
      room.roomId === roomId &&
      command.type === "act" &&
      command.roomId === roomId &&
      command.gameId === room.gameId &&
      command.expectedVersion === room.stateVersion &&
      room.frame.view.mine.locked != null &&
      same(before[seat], room) &&
      before.every(
        (r, i) =>
          r.self === i &&
          r.roomId === roomId &&
          r.gameId === room.gameId &&
          r.epoch === room.epoch &&
          r.version === room.version &&
          r.stateVersion === room.stateVersion &&
          r.frame.view.viewerSeat === i &&
          r.frame.clock.deadline === room.frame.clock.deadline &&
          r.members.every((m) => m.online) &&
          clients[i].socket.connected,
      ),
    "需要同局四席在线的本人私锁",
  );
  const rows = lab.logs.get(roomId);
  const n = rows.length,
    counts = clients.map((c) => c.pushes.length);
  const owner = rows.at(-1).members.find((m) => m.seat === seat).id;
  need(
    rows.some(
      (r) =>
        r.event.gameId === room.gameId &&
        r.event.kind === "act" &&
        r.receipts.some((a) => a.owner === owner && a.actionId === command.actionId),
    ),
    "缺少原席回执",
  );
  function unchanged() {
    need(
      rows.length === n && clients.every((c, i) => c.pushes.length === counts[i]),
      "连接交接不应新增房间事件或旁席推送",
    );
  }
  // 沿用本席合成 peer 的夹具配置。独立连接，禁自动重连，不输出或持久化配置。
  const socket = io(target.origin, {
    ...old.io.opts,
    autoConnect: false,
    forceNew: true,
    reconnection: false,
  });
  sockets.push(socket);
  const pushes = retired.pushes.slice(),
    replies = [];
  let first, reason;
  socket.onAny((name, ...args) => {
    const packet = { name, args };
    if (!first) first = packet;
    else pushes.push(packet);
  });
  async function send(request, denied) {
    const reply = await socket.timeout(4500).emitWithAck(roomEvents.command, request);
    if (denied) {
      need(same(reply, { ok: false, code: denied }), "新端拒绝结果不符");
      return;
    }
    need(
      reply.ok === true &&
        reply.room?.self === seat &&
        reply.room.roomId === roomId &&
        (request.type === "sync"
          ? same(reply, { ok: true, room: reply.room, scope: "full", offers: lab.offers })
          : same(reply, { ok: true, room: reply.room })),
      "新端回执或受众不符",
    );
    replies.push(reply.room);
    return reply.room;
  }
  await connect(socket, occupied);
  need(!socket.connected && !first && old.connected, "默认新连接占用了原席");
  preserved(room, await retired.send(sync));
  unchanged();

  old.once("disconnect", (why) => {
    reason = why;
  });
  socket.auth = { ...socket.auth, takeover: true };
  await connect(socket, "上线");
  const until = performance.now() + 3500;
  while ((!reason || !first) && performance.now() < until) await delay(10);
  need(
    reason === "io server disconnect" &&
      !old.connected &&
      socket.connected &&
      first?.name === roomEvents.state &&
      first.args.length === 1 &&
      pushes.length === counts[seat],
    "原连接未被服务端关闭或接管首帧异常",
  );
  preserved(room, first.args[0]);
  need(
    same(retired.pushes.pop(), { name: "room:ended", args: ["takeover"] }),
    "原端须收到且仅收到一次接管提示",
  );
  unchanged();

  // 必须收到占席拒绝；仅等待无回执不能证明旧端失效。
  await connect(old, occupied);
  function checkRetired() {
    need(
      !old.connected &&
        retired.pushes.length === counts[seat] &&
        socket.connected &&
        clients[seat].socket === socket,
      "旧连接仍在收包或抢回席位",
    );
  }
  clients[seat] = { socket, pushes, replies, send };
  checkRetired();
  preserved(room, await send(command));
  const rooms = await Promise.all(clients.map((c) => c.send(sync)));
  for (const [i, r] of rooms.entries()) preserved(before[i], r);
  checkRetired();
  unchanged();
  return { rooms, checkRetired };
}

function discard(r) {
  const { drawn, actions } = r.frame.view.mine;
  const move = actions.find((a) => a.kind === "discard" && a.tile === drawn);
  need(move, "没有本人摸切动作");
  return act(r, move);
}
async function lock(table, rooms, seat) {
  const r = rooms[seat];
  const pass = r.frame.view.mine.actions.find(
    (a) => a.kind === "respond" && a.choice.kind === "pass",
  );
  need(pass, "本人不能过牌");
  const receipt = await table.secretReceipt(seat, act(r, pass));
  const expected = stable(r);
  expected.frame.view.mine = { ...r.frame.view.mine, actions: [], locked: { kind: "pass" } };
  need(same(stable(receipt.room), expected), "私锁改变其他字段");
  rooms[seat] = receipt.room;
  return receipt;
}

export async function takeoverM1(lab) {
  const sockets = [];
  try {
    stage = "四席开局与首弃";
    const table = await openMahjong(lab, "m1", sockets);
    const first = await table.ready(table.full);
    const rows = lab.logs.get(table.roomId),
      base = rows.length;
    const dealer = checkTable(first, first[0], [], false, rows.at(-1).event.at + 15000);
    const seat = (dealer + 1) % 4;
    const move = discard(first[dealer]);
    const before = await table.submit(dealer, move);
    const river = [
      { seat: dealer, face: lab.installed.m1.faceOf(move.action.tile), takenBy: null },
    ];
    const visibleUntil = rows[base].event.at + 6000;
    checkTable(before, first[0], river, true, visibleUntil);
    need(
      before.every(
        (r, i) => i === dealer || r.frame.view.mine.actions.some((a) => a.choice.kind === "win"),
      ),
      "首弃须三家可胡",
    );
    stage = "下家锁过、在线接管与旧端拒绝";
    const previous = await lock(table, before, seat);
    const { rooms, checkRetired } = await takeoverMahjong({
      lab,
      table,
      sockets,
      before,
      previous,
    });
    stage = "余席锁过与权威截止收窗";
    for (const offset of [2, 3]) await lock(table, rooms, (dealer + offset) % 4);
    const deadline = closeAt(visibleUntil, rows.at(-1).event.at);
    const turn = await table.broadcast(rooms[0].version + 1, 11000);
    need(
      checkTable(turn, first[0], river, false, deadline + 15000) === seat &&
        turn.every((r) => r.frame.clock.now >= deadline),
      "下家须在权威截止后摸牌",
    );
    checkRetired();
    stage = "新端实际次弃与四席同步";
    const second = discard(turn[seat]);
    const final = await table.submit(seat, second);
    river.push({ seat, face: lab.installed.m1.faceOf(second.action.tile), takenBy: null });
    checkTable(final, first[0], river, true, rows.at(-1).event.at + 6000);
    need(
      final[0].version === turn[0].version + 1 &&
        final.every((r, i) => same(r.frame.view.mine.hand, rooms[i].frame.view.mine.hand)),
      "次弃手牌或公开版不符",
    );
    const fresh = await Promise.all(table.clients.map((c) => c.send(sync)));
    for (const [i, r] of fresh.entries()) preserved(final[i], r);
    checkRetired();
    const records = rows.slice(base);
    need(
      records.length === 6 &&
        records.every(
          ({ event, receipts }, i) =>
            event.gameId === first[0].gameId &&
            event.seq === i + 2 &&
            (i === 4
              ? event.kind === "boundary" && event.at === deadline && !receipts.length
              : event.kind === "act" &&
                receipts.length === 1 &&
                receipts[0].owner ===
                  rows[base - 1].members.find((m) => m.seat === (dealer + i) % 4).id &&
                (i < 4
                  ? event.at < deadline
                  : event.at >= deadline && event.at < deadline + 15000)),
        ),
      "接管期间额外写入、错席或改钟",
    );
    stage = "连接回收";
  } finally {
    for (const socket of sockets) socket.disconnect();
  }
}

if (import.meta.main) {
  try {
    need(process.env.NODE_ENV === "test" && process.argv.length === 2, "仅限隔离测试无参执行");
    await withFour(takeoverM1, { mahjongDeal: lockDeal() });
    console.log("大众麻将同实例接管、旧端拒绝、私锁隔离、权威截止和新端次弃通过");
  } catch {
    console.error("大众麻将在线接管未通过", stage);
    process.exitCode = 1;
  }
}

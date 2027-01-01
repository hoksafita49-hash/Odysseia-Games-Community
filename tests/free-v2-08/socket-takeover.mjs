// 仅验证同一合成会话的连接互斥。停机后两端重新授权由 free-v2-15/restart-x1.mjs 另验。
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual as same } from "node:util";
import { roomEvents } from "@odysseia/core/room";
import { io } from "socket.io-client";
import { need, withFour } from "../free-v2-01/fixture-four.mjs";
import { peer } from "../free-v2-01/play-four.mjs";

let stage = "共服装配";
const sync = { type: "sync" };
const occupied = "原席已在其他端连接";
const cannon = { from: "b2", to: "e2" };
const horse = { from: "h9", to: "g7" };
const oldMove = { from: "h0", to: "g2" };
const nextMove = { from: "e2", to: "b2" };

function handshake(socket) {
  return new Promise((resolve, reject) => {
    function done(result) {
      clearTimeout(timer);
      socket.off("connect", connected);
      socket.off("connect_error", denied);
      if (result === null) reject(Error("握手超时"));
      else resolve(result);
    }
    const connected = () => done("已连接");
    const denied = (error) => done(error.message);
    const timer = setTimeout(() => done(null), 6000);
    socket.once("connect", connected);
    socket.once("connect_error", denied);
    socket.connect();
  });
}

async function send(socket, command) {
  const ack = await socket.timeout(5000).emitWithAck(roomEvents.command, command);
  need(
    ack.ok === true && ack.room && (command.type !== "sync" || ack.scope === "full"),
    "新端未受理",
  );
  return ack.room;
}

function preserved(before, r) {
  const { view: v, clock } = r.frame;
  const prior = before.frame;
  need(
    r.phase === "playing" &&
      r.game === "x1" &&
      r.mode === "free" &&
      r.self === before.self &&
      r.roomId === before.roomId &&
      r.gameId === before.gameId &&
      r.epoch === before.epoch &&
      r.version === before.version &&
      r.stateVersion === before.stateVersion &&
      r.frame.epoch === r.epoch &&
      v.gameId === r.gameId &&
      v.seat === r.self &&
      v.viewerSeat === r.self &&
      same(r.members, before.members) &&
      r.members.every((m) => m.online),
    "换连接不得换席或刷新版本",
  );
  need(
    v.red === prior.view.red &&
      v.turn === "red" &&
      same(v.board, prior.view.board) &&
      same(v.line, [cannon, horse]) &&
      same(v.legal, prior.view.legal) &&
      same(r.frame.allowed, prior.allowed) &&
      v.result === null &&
      v.pending === null,
    "棋局或权限变化",
  );
  need(
    clock.version === r.stateVersion &&
      clock.now === v.now &&
      clock.now >= prior.clock.now &&
      clock.deadline === prior.clock.deadline &&
      clock.deadline > clock.now &&
      v.clocks.red === clock.deadline - clock.now &&
      v.clocks.black === prior.view.clocks.black &&
      prior.view.clocks.red - v.clocks.red === clock.now - prior.clock.now,
    "棋钟未连续",
  );
}

async function check(lab, clients, sockets, plan) {
  stage = "本桌邀请和开局";
  const waiting = await clients[0].send({
    type: "create",
    game: "x1",
    mode: "free",
    preset: "standard",
    actionId: randomUUID(),
  });
  const { roomId } = waiting;
  await clients[1].join(waiting.locator);
  const full = await clients[0].send(sync);
  need(full.members.length === 2 && full.members.every((m) => m.online), "未满两席");
  for (const p of clients)
    await p.send({
      type: "ready",
      roomId,
      gameId: null,
      readyEpoch: full.readyEpoch,
      ready: true,
      actionId: randomUUID(),
    });
  const opened = await Promise.all(clients.map((p) => p.send(sync)));
  const { gameId } = opened[0],
    red = opened[0].frame.view.red,
    black = 1 - red;
  const original = clients[red],
    other = clients[black],
    old = original.socket;
  const records = lab.logs.get(roomId);
  const command = (room, move) => {
    need(
      room.frame.view.legal.some((m) => same(m, move)),
      "样本不在本人合法着中",
    );
    return {
      type: "act",
      roomId,
      gameId,
      expectedVersion: room.stateVersion,
      actionId: randomUUID(),
      action: { type: "move", ...move },
    };
  };

  stage = "第二连接默认拒绝";
  // 复用本次 peer 的本机测试客户端配置。不可传入其他地址或登录材料。
  const target = new URL(lab.front.target);
  need(
    target.origin === lab.front.target &&
      target.protocol === "http:" &&
      target.hostname === "127.0.0.1" &&
      target.port,
    "仅限夹具回环",
  );
  const next = io(lab.front.target, {
    ...old.io.opts,
    autoConnect: false,
    forceNew: true,
    reconnection: false,
  });
  sockets.push(next);
  const states = [];
  next.on(roomEvents.state, (r) => states.push(r));
  const initial = records.length;
  need(
    (await handshake(next)) === occupied &&
      !next.connected &&
      old.connected &&
      !states.length &&
      records.length === initial,
    "默认连接不得接席",
  );
  stage = "原席实际落子及对端应着";
  const first = command(opened[red], cannon);
  await original.send(first);
  await other.send(command(await other.send(sync), horse));
  const before = await Promise.all(clients.map((p) => p.send(sync)));
  const mark = records.length;
  need(
    mark === initial + 2 &&
      before.every((r) => r.stateVersion === 3 && same(r.frame.view.line, [cannon, horse])),
    "原席未完成两着",
  );
  const queued = command(before[red], oldMove);
  const follow = command(before[red], nextMove);

  stage = "显式接席及原连接失效";
  let reason;
  old.once("disconnect", (why) => {
    reason = why;
  });
  next.auth = { ...next.auth, takeover: true };
  need((await handshake(next)) === "已连接", "授权接席失败");
  const until = performance.now() + 5000;
  while ((!reason || !states.length) && performance.now() < until) await delay(15);
  need(
    reason === "io server disconnect" && !old.connected && next.connected && states.length === 1,
    "旧端未被服务端关闭",
  );
  preserved(before[red], states[0]);
  const oldCount = original.pushes.length;
  stage = "新端原号读回";
  preserved(before[red], await send(next, first));
  preserved(before[black], await other.send(sync));
  need(records.length === mark, "原号产生重复写入");

  stage = "旧端默认重连被拒和排队着失效";
  // 断开的客户端会暂存命令。握手必须收到明确占席拒绝；无回执本身不作为服务端拒绝证据。
  const attempted = old
    .timeout(1200)
    .emitWithAck(roomEvents.command, queued)
    .then(
      () => true,
      () => false,
    );
  need(
    (await handshake(old)) === occupied && !old.connected && !(await attempted),
    "旧端重连或写入成功",
  );
  const current = await send(next, sync);
  preserved(before[red], current);
  preserved(before[black], await other.send(sync));
  need(
    current.frame.clock.now > before[red].frame.clock.now && records.length === mark,
    "旧着生效或棋钟停走",
  );

  stage = "新端续下与双端棋谱";
  const accepted = await send(next, follow);
  const after = await Promise.all([send(next, sync), other.send(sync)]);
  const last = records.at(-1);
  const owner = lab.accounts.get(plan.identities[red].id).accountId;
  need(
    records.length === mark + 1 &&
      last.event.kind === "act" &&
      last.event.gameId === gameId &&
      last.event.seq === 4 &&
      last.receipts.length === 1 &&
      last.receipts[0].owner === owner &&
      last.receipts[0].actionId === follow.actionId,
    "新端续着不唯一",
  );
  const redMs = before[red].frame.clock.deadline - last.event.at + 5000;
  const deadline = last.event.at + before[red].frame.view.clocks.black;
  for (const [r, seat] of [
    [accepted, red],
    [after[0], red],
    [after[1], black],
  ]) {
    const { clock, view: v } = r.frame;
    need(
      r.roomId === roomId &&
        r.gameId === gameId &&
        r.epoch === before[seat].epoch &&
        r.stateVersion === 4 &&
        r.version === before[seat].version + 1 &&
        r.self === seat &&
        v.viewerSeat === seat &&
        v.turn === "black" &&
        same(v.line, [cannon, horse, nextMove]) &&
        same(v.board, accepted.frame.view.board) &&
        v.legal.length > 0 === (seat === black) &&
        clock.deadline === deadline &&
        v.clocks.red === redMs &&
        v.clocks.black === deadline - clock.now,
      "续着后的棋谱、权限或双钟不符",
    );
  }
  const delivered = performance.now() + 5000;
  while (states.length < 2 && performance.now() < delivered) await delay(15);
  need(
    next.connected &&
      other.socket.connected &&
      !old.connected &&
      original.pushes.length === oldCount &&
      states.some((r) => r?.stateVersion === 4 && r.self === red),
    "续着推送对象不符",
  );
}

async function run(lab) {
  const plan = lab.plans.find((p) => p.game === "x1");
  need(plan?.count === 2, "象棋双席");
  const sockets = [];
  try {
    stage = "同实例两名合成玩家各一次登录";
    const clients = [];
    for (let i = 0; i < 2; i++) clients.push(await peer({ ...lab, plan }, i, sockets));
    await check(lab, clients, sockets, plan);
    stage = "关闭";
  } finally {
    for (const socket of sockets) socket.disconnect();
  }
}

if (import.meta.main) {
  if (process.env.NODE_ENV !== "test" || process.argv.length !== 2) {
    console.error("仅允许 NODE_ENV=test 的独立子进程无参运行");
    process.exitCode = 2;
  } else {
    try {
      await withFour(run);
      console.log(
        "X1 同会话连接接管通过，默认拒绝、旧端失效、原号重读、原钟续下。未覆盖跨设备二次授权。",
      );
    } catch {
      console.error("X1 同会话换连接未通过，阶段", stage);
      process.exitCode = 1;
    }
  }
}

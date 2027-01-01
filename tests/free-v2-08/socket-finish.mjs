// NODE_ENV=test，Node 24 单独执行。共服夹具只开本机随机回环端口。
// 与 finish.mjs 相同的 23 手，从首着开始。只提交本人投影已列出的走法。
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual as same } from "node:util";
import { roomEvents } from "@odysseia/core/room";
import { need, withFour } from "../free-v2-01/fixture-four.mjs";
import { paced, peer } from "../free-v2-01/play-four.mjs";
import { checkmate } from "./checkmate.ts";

const line = checkmate.map((m) => ({ from: m.slice(0, 2), to: m.slice(2) }));
const heartbeat = import.meta.main && process.argv[2] === "--heartbeat";
let stage = "共服装配";
const sync = { type: "sync" };

// 先记游标再发命令，推送可先于回执。只使用本席收到的消息，不轮询服务端。
async function pushed(client, start, version) {
  const until = performance.now() + 6000;
  while (performance.now() < until) {
    while (start < client.pushes.length) {
      const { name, args } = client.pushes[start++];
      need(name === roomEvents.state && args.length === 1, "推送类型");
      if (args[0]?.version === version) return args[0];
    }
    await delay(15);
  }
  throw Error("未收到指定版本");
}

function checkBoard(rooms, match, ply) {
  const { roomId, gameId, epoch, red } = match;
  const actor = ply % 2 ? 1 - red : red;
  for (const [seat, r] of rooms.entries()) {
    need(
      r.phase === "playing" &&
        r.game === "x1" &&
        r.mode === "free" &&
        r.roomId === roomId &&
        r.gameId === gameId &&
        r.self === seat &&
        r.epoch === epoch &&
        r.stateVersion === ply + 1 &&
        r.members.length === 2 &&
        r.members.every((m) => m.online),
      "本人同房同局",
    );
    const { view: v, clock } = r.frame;
    need(
      r.frame.epoch === epoch &&
        r.frame.game === "x1" &&
        v.seat === seat &&
        v.viewerSeat === seat &&
        v.gameId === gameId &&
        v.red === red &&
        v.turn === (actor === red ? "red" : "black") &&
        v.result === null &&
        !v.busy &&
        same(v.line, line.slice(0, ply)) &&
        v.board.length === 90 &&
        same(v.board, rooms[0].frame.view.board),
      "双端棋盘和棋谱",
    );
    need(
      clock.version === r.stateVersion &&
        Number.isSafeInteger(clock.deadline) &&
        clock.deadline === rooms[0].frame.clock.deadline &&
        clock.now === v.now &&
        clock.deadline > clock.now &&
        clock.deadline - clock.now === v.clocks[v.turn] &&
        v.seconds === Math.ceil(v.clocks[v.turn] / 1000),
      "棋钟归属",
    );
    if (ply === 0)
      need(
        v.clocks.black === 600000 &&
          v.clocks.red <= 600000 &&
          v.board.filter(Boolean).length === 32,
        "标准初盘",
      );
    need(
      seat === actor ? v.legal.some((m) => same(m, line[ply])) : v.legal.length === 0,
      "当前合法着",
    );
  }
  return actor;
}

async function play(lab, clients, sockets) {
  let previous;
  const read = () => Promise.all(clients.map((p) => p.send(sync)));
  const cursors = () => clients.map((p) => p.pushes.length);
  const both = (starts, version) =>
    Promise.all(clients.map((p, i) => pushed(p, starts[i], version)));
  stage = "创房与邀请";
  const create = () =>
    clients[0].send({
      type: "create",
      mode: "free",
      preset: "standard",
      game: "x1",
      actionId: randomUUID(),
    });
  const waiting = await create();
  const { roomId, locator } = waiting;
  need(waiting.phase === "waiting" && waiting.self === 0 && locator, "房主邀请");
  await clients[1].join(locator);
  const full = await read();
  need(
    full.every(
      (r, i) =>
        r.self === i &&
        r.phase === "waiting" &&
        r.roomId === roomId &&
        r.members.length === 2 &&
        r.members.every((m) => m.online && !m.ready) &&
        r.readyEpoch === full[0].readyEpoch &&
        r.locator === null,
    ),
    "同房两席",
  );

  // 对局、首局准备和再开均等双方本席推送，不以提交者单端的回执代替。
  async function submit(seat, fields) {
    const starts = cursors();
    const command = { ...fields, roomId, actionId: randomUUID() };
    const ack = await clients[seat].send(command);
    if (fields.type === "act") previous = { seat, command };
    const rooms = await both(starts, ack.version);
    need(
      rooms.every(
        (r, i) =>
          r.self === i &&
          r.roomId === roomId &&
          r.gameId === ack.gameId &&
          r.phase === ack.phase &&
          r.readyEpoch === ack.readyEpoch,
      ),
      "回执与双席推送",
    );
    return rooms;
  }

  stage = "两席依次准备";
  const ready = { type: "ready", gameId: null, ready: true, readyEpoch: full[0].readyEpoch };
  const first = await submit(0, ready);
  need(
    first.every((r) => r.phase === "waiting" && r.members[0].ready && !r.members[1].ready),
    "首席不得提前开局",
  );
  let rooms = await submit(1, ready);
  const { gameId, epoch } = rooms[0],
    red = rooms[0].frame.view.red;
  need(gameId && (red === 0 || red === 1), "首局分色");
  const match = { roomId, gameId, epoch, red };

  async function finish(rooms, match, firstGame) {
    const { gameId, red } = match;
    for (const [ply, move] of line.entries()) {
      stage = `第 ${ply + 1} 手核对`;
      const seat = checkBoard(rooms, match, ply);
      if (ply === 10 && lab.switchX1) {
        stage = "完整停点、重建与双席全新授权";
        rooms = await lab.switchX1({ lab, clients, sockets, before: rooms, seat, move, previous });
        match.epoch++;
        checkBoard(rooms, match, ply);
      }
      if (firstGame && ply === 8) {
        stage = "第 8 手后断线与原席恢复";
        const client = clients[seat],
          other = clients[1 - seat];
        const prior = rooms[seat],
          start = other.pushes.length;
        if (heartbeat || lab.heartbeat) {
          // 只停一席的实际 WebSocket 收包，等生产心跳超时，不发主动离线包。
          const ws = client.socket.io.engine.transport.ws;
          const lost = Promise.withResolvers();
          const limit = setTimeout(() => lost.reject(Error("未观察到心跳超时")), 60000);
          client.socket.once("disconnect", lost.resolve);
          try {
            ws.pause();
            need((await lost.promise) === "ping timeout", "断线原因");
          } finally {
            clearTimeout(limit);
            client.socket.off("disconnect", lost.resolve);
            ws.resume();
          }
        } else client.socket.disconnect();
        const offline = await pushed(other, start, prior.version + 1);
        need(
          offline.gameId === gameId &&
            offline.members[seat].online === false &&
            offline.stateVersion === prior.stateVersion &&
            offline.frame.clock.deadline === prior.frame.clock.deadline,
          "掉线不离席",
        );
        const starts = cursors();
        client.socket.connect();
        rooms = await both(starts, offline.version + 1);
        checkBoard(rooms, match, ply);
        const restored = rooms[seat].frame;
        need(
          client.socket.connected &&
            same(restored.view.board, prior.frame.view.board) &&
            restored.clock.deadline === prior.frame.clock.deadline &&
            restored.clock.now >= prior.frame.clock.now,
          "原局原钟",
        );
      }
      stage = `第 ${ply + 1} 手提交与双端反馈`;
      rooms = await submit(seat, {
        type: "act",
        gameId,
        expectedVersion: rooms[seat].stateVersion,
        action: { type: "move", ...move },
      });
    }
    stage = "将死与双方终局";
    need(
      rooms.every(
        (r, i) =>
          r.phase === "finished" &&
          r.gameId === gameId &&
          r.summary === (i === red ? "本局获胜" : "本局落败") &&
          r.members.every((m) => !m.ready),
      ),
      "红胜黑负",
    );
    // 终局页只有胜负。仅在终局后检查最后一次持久化的快照，不参与行棋。
    const records = await lab.logs.get(roomId);
    const acts = records.filter((r) => r.event.kind === "act" && r.event.gameId === gameId);
    const engine = lab.installed.x1.xiangqi;
    const end = engine.finish(engine.restore(acts.at(-1).record.snapshot.snapshot));
    need(
      acts.length === line.length &&
        end.gameId === gameId &&
        end.plies === line.length &&
        end.reason === "checkmate" &&
        end.winner === red,
      "将死终因与步数",
    );
    return rooms;
  }

  rooms = await finish(rooms, match, true);
  stage = "同房逐席再开";
  const again = { type: "again", gameId, readyEpoch: rooms[0].readyEpoch };
  const pending = await submit(0, again);
  need(
    pending.every(
      (r) =>
        r.phase === "finished" && r.gameId === gameId && r.members[0].ready && !r.members[1].ready,
    ),
    "仅一席确认不得再开",
  );
  const fresh = await submit(1, again);
  const next = {
    roomId,
    gameId: fresh[0].gameId,
    epoch: fresh[0].epoch,
    red: fresh[0].frame.view.red,
  };
  const restart = (await lab.logs.get(roomId)).at(-1).event;
  need(
    restart.kind === "again" &&
      restart.gameId === next.gameId &&
      restart.seq === 1 &&
      fresh[0].frame.clock.deadline === restart.at + 600000,
    "再开未重置标准棋钟",
  );
  need(
    next.gameId &&
      next.gameId !== gameId &&
      next.epoch > match.epoch &&
      (next.red === 0 || next.red === 1) &&
      fresh.every((r) => r.members.every((m) => !m.ready)),
    "新局与旧局隔离",
  );
  checkBoard(fresh, next, 0);
  stage = "新局棋钟自然走时";
  await delay(60);
  const later = await read();
  checkBoard(later, next, 0);
  need(
    later.every(
      (r, i) =>
        r.frame.clock.deadline === fresh[i].frame.clock.deadline &&
        r.frame.view.clocks.red < fresh[i].frame.view.clocks.red,
    ),
    "新红钟未走时",
  );
  // 专库停启专项在新局起点核对固定的落库记录。普通回环继续打完第二局。
  if (lab.switchX1) return;
  const ended = await finish(later, next, false);
  stage = "双方离席及重新建房";
  for (const seat of [1, 0]) {
    const left = await clients[seat].send({
      type: "leave",
      roomId,
      gameId: ended[seat].gameId,
      actionId: randomUUID(),
    });
    need(left === null, "终局离席");
  }
  need(
    (await read()).every((r) => r === null),
    "两席已回大厅",
  );
  const other = await create();
  need(
    other.roomId !== roomId &&
      other.phase === "waiting" &&
      other.members.length === 1 &&
      other.locator,
    "离席后可创建新房",
  );
}

export async function socketFinish(lab) {
  const plan = lab.plans.find((p) => p.game === "x1");
  need(plan?.count === 2, "象棋双席");
  const sockets = [];
  try {
    stage = "两端合成登录";
    const clients = [];
    for (let i = 0; i < 2; i++) {
      const client = await peer({ ...lab, plan }, i, sockets);
      clients.push({ ...client, send: paced(client) });
    }
    await play(lab, clients, sockets);
    need(
      sockets.length === (lab.switchX1 ? 4 : 2) && clients.every((c) => c.socket.connected),
      "双端连接",
    );
    stage = "回收";
  } finally {
    for (const socket of sockets) socket.disconnect();
  }
}

if (import.meta.main) {
  if (process.env.NODE_ENV !== "test" || process.argv.length !== (heartbeat ? 3 : 2)) {
    console.error("仅允许 NODE_ENV=test 的独立子进程运行，可选 --heartbeat");
    process.exitCode = 2;
  } else {
    try {
      await withFour(socketFinish);
      if (heartbeat) console.log("第八手实际心跳超时，原席恢复后成功续局");
      console.log(
        "X1 共服双端通过，邀请、短断恢复、两局各 23 手将死、再开新钟、双方离席与新建房均已核验",
      );
    } catch {
      console.error("X1 双端未通过，阶段", stage);
      process.exitCode = 1;
    }
  }
}

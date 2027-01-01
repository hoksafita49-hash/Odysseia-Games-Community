// 仅供 workerd 合成双席回归。调用方负责建房、登录和最终关闭连接。
const line =
  "b2e2 h9g7 e2b2 g7h9 g3g4 c6c5 h0g2 c5c4 g2f4 a9a8 f4d5 a8a9 d5f6 a9a8 b0c2 a8a9 c2e1 a9a8 e1d3 a8a9 d3c5 g6g5 c5d7"
    .split(" ")
    .map((m) => ({ from: m.slice(0, 2), to: m.slice(2) }));

const initial = 600000;
const increment = 5000;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sameMove = (a, b) => a.from === b.from && a.to === b.to;
const sameBoard = (a, b) =>
  a.length === 90 &&
  b.length === 90 &&
  a.every((p, i) =>
    p === null ? b[i] === null : p.kind === b[i]?.kind && p.color === b[i]?.color,
  );

class ChessFailure extends Error {}
function need(ok, message) {
  if (!ok) throw new ChessFailure(message);
}

// 只查本次命令之前保存的游标以后的消息。推送可以比回执先到。
async function pushed(client, cursor, version) {
  const until = Date.now() + 6000;
  do {
    while (cursor < client.pushes.length) {
      const room = client.pushes[cursor++];
      if (room?.version === version) return room;
    }
    await delay(15);
  } while (Date.now() < until);
  throw new ChessFailure("象棋等待房间推送超时");
}

function checkRoom(r, roomId, seat, version, offline = null) {
  need(
    r?.game === "x1" &&
      r.mode === "free" &&
      r.timing === "标准" &&
      r.roomId === roomId &&
      r.self === seat &&
      r.version === version &&
      r.members.length === 2 &&
      r.members.every((m, i) => m.seat === i && m.online === (i !== offline)),
    "象棋房间、席位或连接状态不符",
  );
}

function matchOf(room) {
  const { gameId, epoch, frame } = room;
  const red = frame.view.red;
  need(gameId && Number.isSafeInteger(epoch) && (red === 0 || red === 1), "象棋开局分色异常");
  return { gameId, epoch, red };
}

function checkBoard(rooms, match, ply) {
  const actor = ply % 2 === 0 ? match.red : 1 - match.red;
  const turn = actor === match.red ? "red" : "black";
  const waiting = turn === "red" ? "black" : "red";
  const first = rooms[0].frame;
  for (const [seat, r] of rooms.entries()) {
    const { view: v, clock } = r.frame;
    need(
      r.phase === "playing" &&
        r.gameId === match.gameId &&
        r.epoch === match.epoch &&
        r.stateVersion === ply + 1 &&
        r.frame.epoch === match.epoch &&
        r.frame.game === "x1" &&
        v.gameId === match.gameId &&
        v.red === match.red &&
        v.seat === seat &&
        v.viewerSeat === seat &&
        v.turn === turn &&
        v.result === null &&
        !v.busy &&
        v.line.length === ply &&
        v.line.every((m, i) => sameMove(m, line[i])) &&
        sameBoard(v.board, first.view.board),
      "象棋双端盘面或主线异常",
    );
    need(
      clock.version === r.stateVersion &&
        Number.isSafeInteger(clock.deadline) &&
        clock.deadline === first.clock.deadline &&
        clock.now === v.now &&
        clock.deadline > clock.now &&
        v.clocks[turn] === clock.deadline - clock.now &&
        v.clocks[waiting] === first.view.clocks[waiting] &&
        v.seconds === Math.ceil(v.clocks[turn] / 1000),
      "象棋双钟或倒计时异常",
    );
    need(
      seat === actor ? v.legal.some((m) => sameMove(m, line[ply])) : v.legal.length === 0,
      "象棋当前走法未获本席授权",
    );
  }
  return actor;
}

// 下一方的静止余量和新截止点可以还原受理时刻，无需读取服务端事件。
function checkIncrement(before, after) {
  const at = after.clock.deadline - before.view.clocks[after.view.turn];
  need(
    at >= before.clock.now &&
      at <= after.clock.now &&
      at < before.clock.deadline &&
      after.view.clocks[before.view.turn] === before.clock.deadline - at + increment,
    "象棋换钟或加秒异常",
  );
}

async function play(clients) {
  need(clients.length === 2, "象棋需要两席");
  // 两席调用都转成 Promise，任一端同步抛错时也接住另一端的异步失败。
  const read = () => Promise.all(clients.map(async (p) => p.send({ type: "sync" })));
  const cursors = () => clients.map((p) => p.pushes.length);
  const full = await read();
  const { roomId, version, readyEpoch } = full[0];
  need(
    roomId && Number.isSafeInteger(version) && Number.isSafeInteger(readyEpoch),
    "象棋初始房间异常",
  );
  for (const [i, r] of full.entries()) {
    checkRoom(r, roomId, i, version);
    need(
      r.phase === "waiting" &&
        r.gameId === null &&
        r.readyEpoch === readyEpoch &&
        r.locator === null &&
        r.members.every((m) => !m.ready),
      "象棋入房后应满席未准备",
    );
  }

  async function both(starts, expected) {
    const rooms = await Promise.all(clients.map((p, i) => pushed(p, starts[i], expected)));
    for (const [i, r] of rooms.entries()) checkRoom(r, roomId, i, expected);
    return rooms;
  }

  async function submit(before, seat, fields) {
    const starts = cursors();
    const ack = await clients[seat].send({ ...fields, roomId, actionId: crypto.randomUUID() });
    checkRoom(ack, roomId, seat, before[seat].version + 1);
    const rooms = await both(starts, ack.version);
    need(
      rooms.every(
        (r) =>
          r.gameId === ack.gameId &&
          r.epoch === ack.epoch &&
          r.phase === ack.phase &&
          r.readyEpoch === ack.readyEpoch &&
          r.stateVersion === ack.stateVersion,
      ),
      "象棋回执与两席推送不一致",
    );
    return rooms;
  }

  async function open(before, type) {
    const { gameId, readyEpoch, phase, epoch } = before[0];
    const fields = { type, gameId, readyEpoch };
    if (type === "ready") fields.ready = true;
    const pending = await submit(before, 0, fields);
    need(
      pending.every(
        (r) =>
          r.phase === phase &&
          r.gameId === gameId &&
          r.epoch === epoch &&
          r.readyEpoch === readyEpoch &&
          r.members[0].ready &&
          !r.members[1].ready,
      ),
      "象棋单席确认不应开局",
    );
    const start = Date.now();
    const rooms = await submit(pending, 1, fields);
    // 用本次收发耗时约束红钟已用时间，不假设客户端和服务端绝对时刻相同。
    const elapsed = Date.now() - start;
    const match = matchOf(rooms[0]);
    checkBoard(rooms, match, 0);
    need(
      match.gameId !== gameId &&
        match.epoch > epoch &&
        rooms.every((r) => {
          const { board, clocks } = r.frame.view;
          return (
            r.members.every((m) => !m.ready) &&
            board.filter(Boolean).length === 32 &&
            clocks.black === initial &&
            clocks.red <= initial &&
            clocks.red >= initial - elapsed - 1
          );
        }),
      "象棋新局编号、初盘或标准双钟异常",
    );
    return { rooms, match };
  }

  const opening = await open(full, "ready");
  const { match } = opening;
  let { rooms } = opening;

  async function reconnect(seat, ply, transportOnly) {
    const client = clients[seat];
    const other = clients[1 - seat];
    const prior = rooms[seat];
    const start = other.pushes.length;
    await client.disconnect(transportOnly);
    const offline = await pushed(other, start, prior.version + 1);
    checkRoom(offline, roomId, 1 - seat, prior.version + 1, seat);
    need(
      offline.phase === "playing" &&
        offline.gameId === match.gameId &&
        offline.epoch === match.epoch &&
        offline.stateVersion === prior.stateVersion &&
        offline.frame.clock.deadline === prior.frame.clock.deadline &&
        sameBoard(offline.frame.view.board, prior.frame.view.board),
      "象棋掉线不应改变原局或截止点",
    );
    const starts = cursors();
    await client.connect();
    rooms = await both(starts, offline.version + 1);
    checkBoard(rooms, match, ply);
    need(
      rooms.every(
        ({ frame }) =>
          sameBoard(frame.view.board, prior.frame.view.board) &&
          frame.clock.deadline === prior.frame.clock.deadline &&
          frame.clock.now >= prior.frame.clock.now &&
          frame.view.clocks.black === prior.frame.view.clocks.black,
      ),
      "象棋未恢复原局原钟",
    );
  }

  for (const [ply, move] of line.entries()) {
    const seat = checkBoard(rooms, match, ply);
    if (ply === 8) await reconnect(seat, ply, false);

    const before = rooms[seat];
    const fields = {
      type: "act",
      gameId: match.gameId,
      expectedVersion: before.stateVersion,
      action: { type: "move", ...move },
    };
    if (ply === 11) {
      // 黑方第 12 手在客户端丢回执，直接关闭 WebSocket，不发 Socket.IO 主动退出帧。
      const command = { ...fields, roomId, actionId: crypto.randomUUID() };
      const starts = cursors();
      need((await clients[seat].send(command, true)) === undefined, "象棋未丢弃指定回执");
      rooms = await both(starts, before.version + 1);
      checkBoard(rooms, match, ply + 1);
      await reconnect(seat, ply + 1, true);
      const counts = cursors();
      const retry = await clients[seat].send(command);
      checkRoom(retry, roomId, seat, rooms[seat].version);
      const synced = await read();
      for (const [i, room] of synced.entries()) {
        checkRoom(room, roomId, i, rooms[i].version);
        need(clients[i].pushes.length === counts[i], "象棋旧号重读多发状态");
      }
      checkBoard(synced, match, ply + 1);
      checkBoard(
        synced.map((r, i) => (i === seat ? retry : r)),
        match,
        ply + 1,
      );
      need(
        sameBoard(synced[0].frame.view.board, rooms[0].frame.view.board) &&
          synced[0].frame.clock.deadline === rooms[0].frame.clock.deadline &&
          synced[0].frame.view.clocks.black === rooms[0].frame.view.clocks.black,
        "象棋旧号重读改变盘面或棋钟",
      );
      rooms = synced;
    } else rooms = await submit(rooms, seat, fields);
    if (ply + 1 < line.length) checkIncrement(before.frame, rooms[0].frame);
  }

  // 终局房间只公开本席胜负，不以内部快照补取终因。
  for (const pair of [rooms, await read()]) {
    for (const [i, r] of pair.entries()) {
      checkRoom(r, roomId, i, rooms[0].version);
      need(
        r.phase === "finished" &&
          r.gameId === match.gameId &&
          r.epoch === match.epoch &&
          r.summary === (i === match.red ? "本局获胜" : "本局落败") &&
          r.members.every((m) => !m.ready),
        "象棋终局胜负异常",
      );
    }
  }

  const fresh = await open(rooms, "again");
  await delay(60);
  const later = await read();
  checkBoard(later, fresh.match, 0);
  for (const [i, r] of later.entries()) {
    checkRoom(r, roomId, i, fresh.rooms[i].version);
    const first = fresh.rooms[i].frame;
    need(
      sameBoard(first.view.board, opening.rooms[i].frame.view.board) &&
        sameBoard(r.frame.view.board, first.view.board) &&
        r.frame.clock.deadline === first.clock.deadline &&
        r.frame.view.clocks.red < first.view.clocks.red &&
        r.frame.view.clocks.black === initial,
      "象棋再开后初盘或自然走时异常",
    );
  }
}

export async function playChess(clients) {
  try {
    await play(clients);
  } catch (error) {
    if (error instanceof ChessFailure) throw error;
    throw new Error("象棋双席交互或房间数据异常");
  }
}

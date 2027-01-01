// Node 24。只扩展原三端对局，停点前后各走同一副牌的一部分。

import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { isDeepStrictEqual as same } from "node:util";
import { roomEvents } from "@odysseia/core/room";
import { io } from "socket.io-client";
import { need, withFour } from "../free-v2-01/fixture-four.mjs";
import { peer } from "../free-v2-01/play-four.mjs";
import { socketFinish } from "./socket-finish.mjs";

const seats = [0, 1, 2];
const occupied = "原席已在其他端连接";

function connect(socket, expected = "上线") {
  return new Promise((resolve, reject) => {
    const ready = () => done("上线");
    const denied = (error) => done(error.message === occupied ? occupied : "握手失败");
    const timer = setTimeout(() => done("超时"), 5000);
    function done(result) {
      clearTimeout(timer);
      socket.off("connect", ready);
      socket.off("connect_error", denied);
      if (result === expected) resolve();
      else reject(Error("连接归属不符"));
    }
    socket.once("connect", ready);
    socket.once("connect_error", denied);
    socket.connect();
  });
}

// 逐份与同一席此前收到的投影严格比较。仅允许在线名单、恢复代次和采样时间变化。
function preserved(
  before,
  room,
  version,
  { resumed = false, paused = false, away = [], until = null, at = 0 } = {},
) {
  const prior = before.frame;
  const epoch = before.epoch + Number(resumed);
  const now = room.frame.clock.now;
  const deadline = prior.clock.deadline;
  const members = before.members.map((m) => ({
    ...m,
    online: !away.includes(m.seat),
    reconnectUntil: away.includes(m.seat) ? until : null,
  }));
  need(
    Number.isSafeInteger(now) &&
      now >= Math.max(at, prior.clock.now) &&
      now < deadline &&
      same(room, {
        ...before,
        version,
        epoch,
        readyEpoch: before.readyEpoch + Number(resumed),
        members,
        frame: {
          ...prior,
          epoch,
          clock: { ...prior.clock, now, deadline: paused ? null : deadline },
          view: {
            ...prior.view,
            seconds: Math.ceil((deadline - now) / 1000),
            seats: members.map((m) => ({ name: m.displayName, offline: !m.online })),
          },
        },
      }),
    "恢复投影、本人权限或原钟不符",
  );
}

function recovery({ lab, plan, clients, sockets, send, take, all, read, replace }) {
  const owner = (i) => lab.accounts.get(plan.identities[i].id)?.accountId;
  const pushCounts = () => clients.map((p) => p.pushes.length);
  let locked, retired, retiredCount;

  async function rejoin(before, seat, command) {
    const { roomId, version } = before[seat];
    const records = lab.logs.get(roomId);
    const start = records.length;
    const client = clients[seat];
    locked = command;
    need(before[seat].frame.view.self.choice === false, "地主应已锁否");
    client.socket.disconnect();
    const others = seats.filter((i) => i !== seat);
    const offline = await Promise.all(others.map((i) => take(i, version + 1)));
    const lost = records[start];
    need(lost.event.kind === "presence" && !client.socket.connected, "未观察到原席离线");
    for (const [k, i] of others.entries()) {
      preserved(before[i], offline[k], version + 1, {
        away: [seat],
        at: lost.event.at,
        until: lost.event.at + 60000 + lost.record.snapshot.offset,
      });
    }
    await connect(client.socket);
    const back = await all(version + 2);
    need(
      records.length === start + 2 && records.at(-1).event.kind === "presence",
      "保座恢复重复写入",
    );
    for (const i of seats)
      preserved(before[i], back[i], version + 2, { at: records.at(-1).event.at });
    const mark = pushCounts();
    preserved(back[seat], await send[seat](command), version + 2);
    await send[seat]({ ...command, action: { type: "double", yes: true } }, "BAD_COMMAND");
    const current = await read();
    for (const i of seats) preserved(back[i], current[i], version + 2);
    need(records.length === start + 2 && same(mark, pushCounts()), "暗选重读写入或串推");
    return current;
  }

  async function transfer(before, seat) {
    const { roomId, version } = before[seat];
    const records = lab.logs.get(roomId);
    const start = records.length;
    const url = new URL(lab.front.target);
    need(
      url.protocol === "http:" &&
        url.hostname === "127.0.0.1" &&
        url.port &&
        url.origin === lab.front.target,
      "仅允许本次隔离回环",
    );
    // 夹具只发一次合成授权。此处测试同会话换连接，跨实例再逐席重新授权。
    retired = clients[seat];
    const old = retired.socket;
    const socket = io(lab.front.target, {
      ...old.io.opts,
      autoConnect: false,
      forceNew: true,
      reconnection: false,
    });
    sockets.push(socket);
    const pushes = [];
    socket.onAny((name, ...args) => pushes.push({ name, args }));
    await connect(socket, occupied);
    need(!socket.connected && old.connected && !pushes.length, "默认连接占席");
    const closed = once(old, "disconnect", { signal: AbortSignal.timeout(5000) }).catch(() => []);
    socket.auth = { ...socket.auth, takeover: true };
    await connect(socket);
    // 本端只负责地主首出。后续由新实例的三个 peer 继续。
    replace(seat, {
      socket,
      pushes,
      async send(cmd) {
        need(cmd.type === "act" && cmd.action.type === "play", "接管端只允许首出");
        const ack = await socket.timeout(5000).emitWithAck(roomEvents.command, cmd);
        need(ack.ok === true && same(Object.keys(ack).sort(), ["ok", "room"]), "接管端首出回执");
        return ack.room;
      },
    });
    preserved(before[seat], await take(seat, version), version);
    need((await closed)[0] === "io server disconnect" && !old.connected, "原端未关闭");
    retiredCount = retired.pushes.length;
    await connect(old, occupied);
    need(
      !old.connected &&
        socket.connected &&
        pushes.length === 1 &&
        retired.pushes.length === retiredCount &&
        records.length === start,
      "旧端重新占席或写入",
    );
  }

  async function restart(before, landlord, actor, command) {
    const { roomId, gameId, version, stateVersion } = before[actor];
    const rows = lab.logs.get(roomId);
    const start = rows.length;
    const ids = seats.map(owner);
    const last = rows.at(-1);
    need(
      last.event.kind === "act" &&
        last.receipts.length === 1 &&
        last.receipts[0].actionId === command.actionId &&
        last.receipts[0].owner === ids[landlord] &&
        !retired.socket.connected &&
        retired.pushes.length === retiredCount,
      "首出回执或旧端隔离",
    );
    const markBeforeStop = pushCounts();
    const next = await lab.restart();
    const [stop, resume] = rows.slice(start);
    const a = stop.record.snapshot,
      b = resume.record.snapshot;
    need(
      next.logs.get(roomId) === rows &&
        rows.length === start + 2 &&
        stop.event.kind === "pause" &&
        resume.event.kind === "resume" &&
        stop.event.gameId === gameId &&
        resume.event.gameId === gameId &&
        a.pause === stop.event.at &&
        stop.event.at === resume.event.at &&
        b.pause === null &&
        b.offset - a.offset >= 100 &&
        before.every((r) => r.frame.clock.now <= a.pause) &&
        same(a.snapshot, last.record.snapshot.snapshot) &&
        same(a.snapshot, b.snapshot) &&
        same(stop.members, resume.members),
      "停点、恢复或计时偏移不符",
    );
    // 关停前最后一次广播可能已送达，也可能随传输关闭而取消。若收到，只允许本席停点帧。
    for (const i of seats) {
      if (clients[i].pushes.length === markBeforeStop[i]) continue;
      const paused = await take(i, version + 1);
      const { clock } = paused.frame;
      need(clock.now === a.pause && clock.deadline === null, "停点仍显示行动截止");
      preserved(before[i], paused, version + 1, { paused: true });
    }
    const stale = await next.oldCommand(
      { id: ids[actor] },
      {
        type: "act",
        roomId,
        gameId,
        expectedVersion: stateVersion,
        actionId: randomUUID(),
        action: { type: "pass" },
      },
    );
    need(!stale.ok && stale.code === "UNAVAILABLE" && rows.length === start + 2, "旧实例仍能过牌");

    // 停点、恢复各升一次房间版。每席授权后再升一次，逐条核已上线端收到的中间帧。
    const old = clients.slice();
    for (const i of seats) {
      const fresh = await peer({ ...next, plan }, i, sockets, before[i]);
      need(
        ids[i] && next.accounts.get(plan.identities[i].id)?.accountId === ids[i],
        "重登账号变化",
      );
      replace(i, fresh);
      const expected = version + 3 + i;
      const window = {
        resumed: true,
        away: seats.slice(i + 1),
        until: a.pause + 60000 + b.offset,
        at: rows[start + 2 + i].event.at,
      };
      preserved(before[i], fresh.replies[0], expected, window);
      for (const j of seats.slice(0, i + 1))
        preserved(before[j], await take(j, expected), expected, window);
    }
    const finalVersion = version + 5;
    const current = await read();
    for (const i of seats)
      preserved(before[i], current[i], finalVersion, { resumed: true, at: rows.at(-1).event.at });
    need(
      old.every((p) => !p.socket.connected) &&
        rows.length === start + 5 &&
        rows.slice(start + 2).every((row) => row.event.kind === "presence"),
      "重登写入或旧端残留",
    );
    const mark = pushCounts();
    // 暗选与首出旧号均只能返回当前本席局面，同号改参必须明确拒绝。
    for (const original of [locked, command]) {
      preserved(current[landlord], await send[landlord](original), finalVersion);
      await send[landlord]({ ...original, action: { type: "pass" } }, "BAD_COMMAND");
    }
    need(rows.length === start + 5 && same(mark, pushCounts()), "旧回执多写或多推");
    return current;
  }
  return { rejoin, transfer, restart };
}

export async function restartD1(storage) {
  await withFour((lab) => socketFinish(lab, recovery), { restartable: true, storage });
}

if (import.meta.main) {
  if (process.env.NODE_ENV !== "test" || process.argv.length !== 2) {
    console.error("仅允许 NODE_ENV=test 的独立子进程无参运行");
    process.exitCode = 2;
  } else {
    try {
      await restartD1();
      console.log("D1 三席暗选短断、显式换端、首出停启、重登续局、唯一终局和同房再开通过");
    } catch (error) {
      console.error(
        "D1 恢复未通过",
        /^D1 三端未通过 · /.test(error?.message) ? error.message : "夹具装配或回收",
      );
      process.exitCode = 1;
    }
  }
}

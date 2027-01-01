// 仅测试回环。旧客户端随实例关闭，四席重新完成合成授权，不复用任何旧会话。
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual as same } from "node:util";
import { roomEvents } from "@odysseia/core/room";
import { need, withFour } from "../free-v2-01/fixture-four.mjs";
import { peer } from "../free-v2-01/play-four.mjs";
import { closeAt, lockDeal } from "./response-time.mjs";
import { act, checkTable, openMahjong, stable } from "./socket-finish.mjs";

const seats = [0, 1, 2, 3];
const sync = { type: "sync" };

// 逐席上线只改变房间代次、准备代次和在线信息。私锁、合法操作、本人手牌和公开截止逐项保持。
function restored(prior, room, online, stop, resume) {
  const expected = stable(prior);
  const at = stop.event.at;
  expected.version += 2 + online;
  expected.readyEpoch++;
  expected.epoch++;
  expected.frame.epoch++;
  expected.members = prior.members.map((m, i) => ({
    ...m,
    online: i < online,
    reconnectUntil: i < online ? null : at + 60000 + resume.record.snapshot.offset,
  }));
  expected.frame.view.seats = prior.frame.view.seats.map((p, i) => ({
    ...p,
    offline: i >= online,
  }));
  need(
    at >= prior.frame.clock.now && room.frame.clock.now >= at && same(stable(room), expected),
    "重建后原席、私有投影、公开进度或截止不符",
  );
}

// 只等本地推送队列，不轮询服务器。第 k 席上线时，此前已连的每一席恰好再收到一条。
async function checkPresence(fresh, before, stop, resume) {
  const count = fresh.length;
  const until = performance.now() + 3500;
  while (fresh.some((p, i) => p.pushes.length < count - i) && performance.now() < until)
    await delay(10);
  for (const [i, p] of fresh.entries()) {
    const packet = p.pushes.at(-1);
    need(
      p.pushes.length === count - i &&
        packet?.name === roomEvents.state &&
        packet.args.length === 1,
      "换端上线推送丢失或多发",
    );
    restored(before[i], packet.args[0], count, stop, resume);
  }
  const last = fresh.at(-1);
  need(last.replies.length === 1, "原席首同步次数");
  restored(before[count - 1], last.replies[0], count, stop, resume);
}

async function replay(clients, rooms, previous, records) {
  const { seat, command } = previous;
  const count = records.length;
  const lengths = clients.map((c) => c.pushes.length);
  const ack = await clients[seat].send(command);
  need(
    ack.frame.clock.now >= rooms[seat].frame.clock.now && same(stable(ack), stable(rooms[seat])),
    "重读旧号必须返回当前本人投影",
  );
  await clients[seat].send(
    { ...command, expectedVersion: command.expectedVersion + 1 },
    "BAD_COMMAND",
  );
  // 等各端各自一次同步回执，不能只在申请方拿到回执的瞬间看其他席的队列。
  const current = await Promise.all(clients.map((c) => c.send(sync)));
  need(
    records.length === count &&
      clients.every(
        (c, i) => c.pushes.length === lengths[i] && same(stable(current[i]), stable(rooms[i])),
      ),
    "旧号重读或同号改参不得写入或广播",
  );
}

// M1、M2 共用。before 是已将 previous.room 写回相应下标的逐席视图。
// probe 提供同窗另一未锁席的合法动作。返回新一代四席视图，原 table 可直接续用。
export async function restartMahjong({ lab, table, sockets, before, previous, probe }) {
  const { roomId, gameId, game, stateVersion, version } = before[0];
  const { seat, command } = previous;
  need(
    process.env.NODE_ENV === "test" &&
      ["m1", "m2"].includes(game) &&
      before.length === 4 &&
      table.roomId === roomId &&
      seats.includes(seat) &&
      seats.includes(probe.seat) &&
      probe.seat !== seat &&
      command.type === "act" &&
      command.roomId === roomId &&
      command.gameId === gameId &&
      command.expectedVersion === stateVersion &&
      same(previous.room, before[seat]) &&
      before[seat].frame.view.mine.locked != null &&
      before[probe.seat].frame.view.mine.locked === null &&
      before.every(
        (r, i) =>
          r.self === i &&
          r.game === game &&
          r.roomId === roomId &&
          r.gameId === gameId &&
          r.version === version &&
          r.stateVersion === stateVersion &&
          r.frame.view.viewerSeat === i &&
          r.frame.clock.deadline === before[0].frame.clock.deadline &&
          r.members.every((m) => m.online && !m.ready),
      ),
    "仅限四席在局私锁停点",
  );
  const records = lab.logs.get(roomId);
  const owners = seats.map((i) => records.at(-1).members.find((m) => m.seat === i).id);
  const n = records.length;
  need(
    records.some(
      (r) =>
        r.event.gameId === gameId &&
        r.event.kind === "act" &&
        r.receipts.some((a) => a.owner === owners[seat] && a.actionId === command.actionId),
    ),
    "缺少本人已受理私锁",
  );
  const next = await lab.restart();
  const [stop, resume] = records.slice(n);
  need(
    next.logs.get(roomId) === records &&
      records.length === n + 2 &&
      stop.event.kind === "pause" &&
      resume.event.kind === "resume" &&
      stop.event.gameId === gameId &&
      resume.event.gameId === gameId &&
      stop.event.at === resume.event.at &&
      stop.record.snapshot.pause === stop.event.at &&
      resume.record.snapshot.pause === null &&
      resume.record.snapshot.offset - stop.record.snapshot.offset >= 100 &&
      same(stop.record.snapshot.snapshot, resume.record.snapshot.snapshot) &&
      same(stop.members, resume.members),
    "停机不得消耗逻辑时间或改变牌局",
  );
  const plan = next.plans.find((p) => p.game === game);
  const fresh = [];
  for (const i of seats) {
    const client = await peer({ ...next, plan }, i, sockets, before[i]);
    fresh.push(client);
    need(
      client.socket !== table.clients[i].socket &&
        next.accounts.get(plan.identities[i].id)?.accountId === owners[i],
      "新连接未回原席",
    );
    await checkPresence(fresh, before, stop, resume);
  }
  const writes = records.slice(n + 2);
  need(
    writes.length === 4 &&
      writes.every(
        (r) =>
          r.event.kind === "presence" &&
          r.event.gameId === gameId &&
          r.event.seq === stop.event.seq &&
          !r.receipts.length &&
          same(r.members, stop.members),
      ) &&
      table.clients.every((p) => !p.socket.connected),
    "停启后旧端或重新授权事件异常",
  );

  const stale = await next.oldCommand(
    { id: owners[probe.seat] },
    {
      ...act(before[probe.seat], probe.action),
      roomId,
      actionId: randomUUID(),
    },
  );
  need(
    same(stale, { ok: false, code: "UNAVAILABLE" }) && records.length === n + 6,
    "旧实例仍可写入",
  );
  const rooms = await Promise.all(fresh.map((p) => p.send(sync)));
  for (const i of seats) restored(before[i], rooms[i], 4, stop, resume);
  await replay(fresh, rooms, previous, records);
  need(records.length === n + 6, "重新授权后私锁窗意外推进");
  table.replaceClients(fresh);
  return rooms;
}

function discard(room) {
  const { drawn, actions } = room.frame.view.mine;
  const option = actions.find((a) => a.kind === "discard" && a.tile === drawn);
  need(option, "本人没有摸切选项");
  return act(room, option);
}
function pass(room) {
  const action = room.frame.view.mine.actions.find(
    (a) => a.kind === "respond" && a.choice.kind === "pass",
  );
  need(action, "本人没有过牌选项");
  return action;
}
function locked(prior, room) {
  const expected = stable(prior);
  expected.frame.view.mine = { ...prior.frame.view.mine, locked: { kind: "pass" }, actions: [] };
  need(same(stable(room), expected), "私锁改变了其他字段");
}

let stage = "隔离装配";
async function playM1(lab) {
  const sockets = [];
  try {
    stage = "四席授权、准备和首弃";
    const table = await openMahjong(lab, "m1", sockets);
    const first = await table.ready(table.full);
    const rows = lab.logs.get(table.roomId);
    const base = rows.length;
    const dealer = checkTable(first, first[0], [], false, rows.at(-1).event.at + 15000);
    const owner = (dealer + 1) % 4,
      other = (dealer + 2) % 4,
      last = (dealer + 3) % 4;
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
    stage = "首弃响应下家单席私锁";
    const previous = await table.secretReceipt(owner, act(before[owner], pass(before[owner])));
    locked(before[owner], previous.room);
    before[owner] = previous.room;
    const probe = { seat: other, action: pass(before[other]) };
    stage = "停启重登、旧实例拒写与私锁重读";
    const rooms = await restartMahjong({ lab, table, sockets, before, previous, probe });
    stage = "权威截止前另外两席分别锁过";
    for (const i of [other, last]) {
      const action = i === other ? probe.action : pass(rooms[i]);
      const own = await table.secret(i, act(rooms[i], action));
      locked(rooms[i], own);
    }
    stage = "首窗按实际逻辑截止摸牌";
    const deadline = closeAt(visibleUntil, rows.at(-1).event.at);
    const turn = await table.broadcast(rooms[0].version + 1, 11000);
    need(checkTable(turn, rooms[0], river, false, deadline + 15000) === owner, "摸牌轮次不符");
    for (const i of seats) {
      const held = rooms[i].frame.view.mine.hand.concealed;
      const { mine } = turn[i].frame.view;
      need(
        turn[i].frame.clock.now >= deadline &&
          same(mine.hand.concealed, i === owner ? [...held, mine.drawn] : held),
        "收窗前摸牌或改手牌",
      );
    }
    stage = "原私锁席次弃与跨窗重读";
    const second = discard(turn[owner]);
    const final = await table.submit(owner, second);
    river.push({ seat: owner, face: lab.installed.m1.faceOf(second.action.tile), takenBy: null });
    checkTable(final, rooms[0], river, true, rows.at(-1).event.at + 6000);
    need(
      final[0].version === turn[0].version + 1 &&
        final.every((r, i) => same(r.frame.view.mine.hand, rooms[i].frame.view.mine.hand)),
      "次弃应恢复摸牌前本人手牌",
    );
    await replay(table.clients, final, previous, rows);
    const events = rows
      .slice(base)
      .filter((r) => ["act", "boundary"].includes(r.event.kind))
      .map((r) => r.event);
    need(
      rows.length === base + 12 &&
        events.length === 6 &&
        events.every(
          (e, i) =>
            e.seq === i + 2 &&
            e.gameId === first[0].gameId &&
            e.kind === (i === 4 ? "boundary" : "act"),
        ) &&
        events.slice(1, 4).every((e) => e.at >= events[0].at && e.at < deadline) &&
        events[4].at === deadline &&
        events[5].at >= deadline &&
        events[5].at < deadline + 15000,
      "首弃至次弃有额外事件或截止漂移",
    );
    stage = "四席回收";
    return { recovered: true, discards: 2 };
  } finally {
    for (const socket of sockets) socket.disconnect();
  }
}

export function restartM1(storage) {
  return withFour(playM1, { restartable: true, storage, mahjongDeal: lockDeal() });
}
if (import.meta.main) {
  try {
    need(process.env.NODE_ENV === "test" && process.argv.length === 2, "仅隔离测试无参执行");
    await restartM1();
    console.log("大众麻将四席停启重新授权、旧实例拒写、私锁重读、权威截止与次弃通过");
  } catch {
    console.error("大众麻将停启专项未通过", stage);
    process.exitCode = 1;
  }
}

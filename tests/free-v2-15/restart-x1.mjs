import { randomUUID } from "node:crypto";
import { isDeepStrictEqual as same } from "node:util";
import { need, withFour } from "../free-v2-01/fixture-four.mjs";
import { peer } from "../free-v2-01/play-four.mjs";
import { socketFinish } from "../free-v2-08/socket-finish.mjs";

// 第十手后的双方重新授权，不复用任何旧客户端、会话或上游令牌。
async function switchX1({ lab, clients, sockets, before, seat, move, previous }) {
  const { roomId, gameId } = before[0];
  const records = lab.logs.get(roomId);
  const cursor = records.length;
  const plan = lab.plans.find((p) => p.game === "x1");
  const owners = plan.identities.map((u) => lab.accounts.get(u.id)?.accountId);
  const next = await lab.restart();
  const [stop, resume] = records.slice(cursor);
  need(
    next.logs.get(roomId) === records &&
      records.length === cursor + 2 &&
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
    "停机耗时不得计入对局",
  );
  const fresh = [];
  for (let i = 0; i < 2; i++) {
    fresh.push(await peer({ ...next, plan }, i, sockets, before[i]));
    need(
      owners[i] && next.accounts.get(plan.identities[i].id)?.accountId === owners[i],
      "重登后账号发生变化",
    );
  }
  need(
    clients.every((c) => !c.socket.connected),
    "旧连接仍在线",
  );
  const n = records.length;
  const stale = await next.oldCommand(
    { id: owners[seat] },
    {
      type: "act",
      roomId,
      gameId,
      expectedVersion: before[seat].stateVersion,
      actionId: randomUUID(),
      action: { type: "move", ...move },
    },
  );
  need(!stale.ok && stale.code === "UNAVAILABLE" && records.length === n, "旧实例仍可写入");
  const rooms = await Promise.all(fresh.map((p) => p.send({ type: "sync" })));
  for (const [i, room] of rooms.entries()) {
    const prior = before[i].frame;
    const { clock, view } = room.frame;
    const idle = view.turn === "red" ? "black" : "red";
    need(
      same(view.board, prior.view.board) &&
        same(view.line, prior.view.line) &&
        clock.deadline === prior.clock.deadline &&
        clock.now >= stop.event.at &&
        stop.event.at >= prior.clock.now &&
        view.clocks[idle] === prior.view.clocks[idle] &&
        prior.view.clocks[view.turn] - view.clocks[view.turn] === clock.now - prior.clock.now,
      "重建后棋盘或双钟变化异常",
    );
  }
  const owner = fresh[previous.seat];
  const current = rooms[previous.seat];
  const replay = await owner.send(previous.command);
  const { clock, view } = replay.frame;
  need(
    replay.phase === "playing" &&
      replay.game === "x1" &&
      replay.roomId === roomId &&
      replay.gameId === gameId &&
      replay.self === previous.seat &&
      replay.epoch === before[previous.seat].epoch + 1 &&
      replay.epoch === current.epoch &&
      replay.frame.epoch === replay.epoch &&
      replay.version === current.version &&
      replay.stateVersion === current.stateVersion &&
      clock.version === current.stateVersion &&
      view.seat === previous.seat &&
      view.viewerSeat === previous.seat &&
      view.gameId === gameId &&
      same(view.board, current.frame.view.board) &&
      same(view.line, current.frame.view.line) &&
      same(view.legal, current.frame.view.legal) &&
      view.legal.length === 0 &&
      clock.deadline === current.frame.clock.deadline &&
      clock.now >= current.frame.clock.now &&
      clock.now === view.now &&
      clock.deadline > clock.now &&
      view.clocks[view.turn] === clock.deadline - clock.now &&
      records.length === n,
    "跨实例重读未返回当前本人局面",
  );
  await owner.send({ ...previous.command, action: { type: "move", ...move } }, "BAD_COMMAND");
  need(records.length === n, "跨实例同号改参产生重复写入");
  clients.splice(0, 2, ...fresh);
  return rooms;
}

export async function restartX1(storage) {
  await withFour((lab) => socketFinish({ ...lab, switchX1 }), { restartable: true, storage });
}

if (import.meta.main) {
  if (process.env.NODE_ENV !== "test" || process.argv.length !== 2) {
    console.error("仅允许 NODE_ENV=test 的独立子进程无参运行");
    process.exitCode = 2;
  } else {
    try {
      await restartX1();
      console.log("象棋双席第十手停启、重新授权、续局至将死与原房再开通过");
    } catch {
      console.error("象棋实例切换未通过");
      process.exitCode = 1;
    }
  }
}

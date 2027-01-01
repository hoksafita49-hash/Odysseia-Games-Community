// Node 24，独立 NODE_ENV=test 进程。全程使用标准棋钟，需为真实等待预留十分钟以上。
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual as same } from "node:util";
import { roomEvents } from "@odysseia/core/room";
import { need, withFour } from "../free-v2-01/fixture-four.mjs";
import { peer } from "../free-v2-01/play-four.mjs";

const initial = 600000;
const cannon = { from: "h2", to: "e2" };
const illegal = { from: "h9", to: "h8" };
const horse = { from: "h9", to: "g7" };
let stage = "共服装配";

async function open(clients, read) {
  const waiting = await clients[0].send({
    type: "create",
    mode: "free",
    game: "x1",
    preset: "standard",
    actionId: randomUUID(),
  });
  need(waiting.phase === "waiting" && waiting.locator, "缺少邀请");
  await clients[1].join(waiting.locator);
  const full = await read();
  for (const [i, r] of full.entries()) {
    need(
      r.roomId === waiting.roomId &&
        r.self === i &&
        r.phase === "waiting" &&
        r.members.length === 2 &&
        r.members.every((m) => m.online && !m.ready),
      "未满双席",
    );
    await clients[i].send({
      type: "ready",
      ready: true,
      actionId: randomUUID(),
      roomId: r.roomId,
      gameId: null,
      readyEpoch: r.readyEpoch,
    });
  }
  return read();
}

// 等待期间只读 peer 已收到的推送，不发 sync 唤醒裁决，不调用房间或引擎的超时入口。
async function waitForFinish(clients, deadline) {
  const until = performance.now() + (deadline - Date.now()) + 15000;
  const ends = [];
  const positions = clients.map((p) => p.pushes.length);
  for (;;) {
    need(
      clients.every((p) => p.socket.connected),
      "等待期间连接中断",
    );
    for (const [i, p] of clients.entries()) {
      while (positions[i] < p.pushes.length) {
        const { name, args } = p.pushes[positions[i]++];
        need(
          name === roomEvents.state &&
            args.length === 1 &&
            args[0]?.phase === "finished" &&
            !ends[i] &&
            Date.now() >= deadline,
          "提前或重复终局",
        );
        ends[i] = args[0];
      }
    }
    if (ends[0] && ends[1]) return ends;
    need(performance.now() < until, "未收到双端终局");
    await delay(Date.now() < deadline - 1000 ? 500 : 50);
  }
}

async function verify(lab, clients) {
  const read = () => Promise.all(clients.map((p) => p.send({ type: "sync" })));
  stage = "邀请和双席开局";
  const opening = await open(clients, read);
  const { roomId, gameId, epoch } = opening[0];
  const red = opening[0].frame.view.red,
    black = 1 - red;
  const records = lab.logs.get(roomId);
  const start = records.at(-1).event;
  need(
    (red === 0 || red === 1) &&
      start.gameId === gameId &&
      start.seq === 1 &&
      opening.every(
        (r, i) =>
          r.phase === "playing" &&
          r.self === i &&
          r.gameId === gameId &&
          r.frame.clock.deadline === start.at + initial &&
          r.frame.view.clocks.black === initial &&
          r.frame.view.turn === "red" &&
          r.frame.view.line.length === 0,
      ) &&
      opening[red].frame.view.legal.some((m) => same(m, cannon)),
    "初盘或标准钟不符",
  );

  const command = (r, move) => ({
    type: "act",
    roomId,
    gameId,
    expectedVersion: r.stateVersion,
    actionId: randomUUID(),
    action: { type: "move", ...move },
  });
  stage = "红炮合法着和黑钟";
  const first = command(opening[red], cannon);
  const ack = await clients[red].send(first);
  const before = await read();
  const mark = records.length;
  need(records.filter((row) => row.event.kind === "act").length === 1, "首着不唯一");
  const moved = records.at(-1);
  const deadline = moved.event.at + initial;
  const redMs = initial - (moved.event.at - start.at) + 5000;
  need(
    moved.event.kind === "act" &&
      moved.event.gameId === gameId &&
      moved.event.seq === 2 &&
      moved.receipts.length === 1 &&
      moved.receipts[0].actionId === first.actionId &&
      ack.stateVersion === 2 &&
      ack.frame.clock.deadline === deadline,
    "首着未唯一受理",
  );

  function check(r, i) {
    const { clock, view: v } = r.frame;
    need(
      r.phase === "playing" &&
        r.roomId === roomId &&
        r.gameId === gameId &&
        r.epoch === epoch &&
        r.self === i &&
        v.viewerSeat === i &&
        v.seat === i &&
        v.red === red &&
        v.turn === "black" &&
        r.version === ack.version &&
        r.stateVersion === 2 &&
        clock.version === 2 &&
        clock.deadline === deadline &&
        clock.now === v.now &&
        clock.now < deadline &&
        v.clocks.red === redMs &&
        v.clocks.black === deadline - clock.now &&
        v.seconds === Math.ceil(v.clocks.black / 1000),
      "双钟或版本被改写",
    );
    need(
      same(v.board, ack.frame.view.board) &&
        !same(v.board, opening[i].frame.view.board) &&
        same(v.line, [cannon]) &&
        v.result === null &&
        v.pending === null &&
        same(v.legal, before[i].frame.view.legal),
      "拒绝路径改局",
    );
  }
  before.forEach(check);
  const moves = before[black].frame.view.legal;
  need(
    before[red].frame.view.legal.length === 0 &&
      moves.some((m) => same(m, horse)) &&
      !moves.some((m) => same(m, illegal)),
    "黑马授权不符",
  );

  stage = "非法走马、原号重试及同号改参";
  const bad = command(before[black], illegal);
  await clients[black].send(bad, "BAD_COMMAND");
  await clients[black].send(bad, "BAD_COMMAND");
  check(await clients[red].send(first), red);
  await clients[red].send({ ...first, action: { ...first.action, to: "d2" } }, "BAD_COMMAND");
  await delay(80);
  const after = await read();
  after.forEach(check);
  need(
    records.length === mark &&
      after.every((r, i) => r.frame.view.clocks.black < before[i].frame.view.clocks.black),
    "拒绝后落盘或黑钟停走",
  );

  stage = "等待标准黑钟自然耗尽";
  console.log("X1 非法走子与重复提交检查通过，等待黑方标准钟自然耗尽");
  const ends = await waitForFinish(clients, deadline);
  stage = "双席终局及唯一计时事件";
  need(
    ends.every(
      (r, i) =>
        r.self === i &&
        r.roomId === roomId &&
        r.gameId === gameId &&
        r.version === ack.version + 1 &&
        r.summary === (i === red ? "本局获胜" : "本局落败") &&
        !("frame" in r),
    ),
    "终局受众不符",
  );
  const boundary = records.at(-1);
  need(
    records.length === mark + 1 &&
      boundary.event.kind === "boundary" &&
      boundary.event.gameId === gameId &&
      boundary.event.at === deadline &&
      boundary.event.seq === 3 &&
      boundary.receipts.length === 0,
    "截止事件不唯一",
  );
  // 终局公开帧仅有本人胜负。只读恢复夹具已提交的快照，独立核终因、双钟和棋盘。
  const engine = lab.installed.x1.xiangqi;
  const state = engine.restore(boundary.record.snapshot.snapshot);
  const end = engine.finish(state);
  need(
    end.gameId === gameId &&
      end.reason === "timeout" &&
      end.winner === red &&
      end.plies === 1 &&
      same(end.clocks, { red: redMs, black: 0 }) &&
      engine.timer(state) === null &&
      same(
        engine.project(state, null).board.map((p) => p && { kind: p.kind, color: p.color }),
        ack.frame.view.board,
      ),
    "黑方耗尽未按原局裁决",
  );

  stage = "终局后原号重读和迟着拒绝";
  need(same(await clients[red].send(first), ends[red]), "原号未读回终局");
  const late = command(before[black], horse);
  await clients[black].send(late, "STALE");
  await clients[black].send(late, "STALE");
  await delay(250);
  need(
    same(await read(), ends) &&
      records.length === mark + 1 &&
      clients.every((p) => p.pushes.filter((e) => e.args[0]?.phase === "finished").length === 1),
    "重复裁决或终局变更",
  );
}

export async function socketRuling(lab) {
  const plan = lab.plans.find((p) => p.game === "x1");
  need(
    plan?.count === 2 &&
      lab.offers.some((o) => o.game === "x1" && o.mode === "free" && o.preset === "standard"),
    "标准免费象棋",
  );
  const sockets = [];
  try {
    stage = "双席合成登录";
    const clients = [];
    for (let i = 0; i < 2; i++) clients.push(await peer({ ...lab, plan }, i, sockets));
    await verify(lab, clients);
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
      await withFour(socketRuling);
      console.log("X1 双席非法着不改局、重复提交、真实超时红胜黑负及唯一终局通过");
    } catch {
      console.error("X1 时序裁决未通过，阶段", stage);
      process.exitCode = 1;
    }
  }
}

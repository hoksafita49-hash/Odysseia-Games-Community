// 合成身份，Fastify 注入登录与邀请，命令仅经过本机回环的 Socket.IO。
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual as same } from "node:util";
import { need, withFour } from "../free-v2-01/fixture-four.mjs";
import { peer } from "../free-v2-01/play-four.mjs";
import { web } from "../free-v2-15/check-support.mjs";

const sync = { type: "sync" };
const command = ({ roomId, gameId }, type) => ({ roomId, gameId, type, actionId: randomUUID() });
let phase = "入口";

async function connect(lab, game, count, sockets, before) {
  const plan = lab.plans.find((p) => p.game === game);
  need(plan && lab.offers.length === 6, "共服目录");
  const peers = [];
  const prior = lab.requests();
  for (let i = 0; i < count; i++) peers.push(await peer({ ...lab, plan }, i, sockets, before?.[i]));
  if (lab.friend) need(lab.requests() - prior === count * 3, "好友登录或查座有多余上游查询");
  return peers;
}

async function inspect(peers) {
  const rooms = await Promise.all(peers.map((p) => p.send(sync)));
  need(
    rooms.every(
      (r, i) =>
        r &&
        r.self === i &&
        r.roomId === rooms[0].roomId &&
        r.gameId === rooms[0].gameId &&
        r.phase === rooms[0].phase &&
        web.matchesRoom(r, r.epoch),
    ),
    "共服页面未接收本人帧",
  );
  return rooms;
}

async function open(peers, rooms) {
  for (const [i, r] of rooms.entries()) {
    const ready = r.phase === "waiting";
    await peers[i].send({
      ...command(r, ready ? "ready" : "again"),
      readyEpoch: r.readyEpoch,
      ...(ready ? { ready: true } : {}),
    });
  }
  const started = await inspect(peers);
  need(started[0].phase === "playing" && started[0].gameId !== rooms[0].gameId, "新局");
  return started;
}

// 只从本人可见的操作中选取，严禁测试脚本从日志取得出牌顺序或未剪的危险线。
function pick(r) {
  const {
    self,
    frame: { game, view },
  } = r;
  if (game === "fuse") {
    if (view.actor !== self) return;
    const options = view.self?.actions;
    return options?.find((a) => a.type === "draw") ?? options?.[0];
  }
  const { actor, legal, hand } = view.game;
  if (actor !== self) return;
  if (legal.includes("cut")) return { type: "cut", slot: 1 };
  if (legal.includes("challenge")) return { type: "challenge" };
  if (legal.includes("play")) return { type: "play", cardIds: [hand[0].id] };
}

async function history(lab, id) {
  if (lab.history) return lab.history(id);
  const log = lab.logs.get(id);
  return { events: log.length, seats: log.at(-1).members.length };
}

export async function round(first, game, count) {
  let lab = first;
  const sockets = [];
  try {
    phase = "入席";
    let peers = await connect(lab, game, count, sockets);
    let baseline = lab.requests();
    let created;
    if (lab.friend) {
      created = await lab.friend.enter(peers);
    } else {
      const offer = lab.offers.find((o) => o.game === game);
      created = await peers[0].send(web.createFree(lab.offers, offer));
      for (const guest of peers.slice(1)) await guest.join(created.locator);
    }
    phase = "准备";
    let rooms = await open(peers, await inspect(peers));
    let steps = 0,
      reveals = 0;
    while (rooms[0].phase === "playing") {
      phase = "逐席行动";
      need(steps < 96, "完整对局未收束");
      // 单连接最多一次同步和一次本人操作，遵循网关的普通指令频率限制。
      await delay(142);
      const actions = rooms.map(pick);
      const index = actions.findIndex(Boolean);
      need(index >= 0 && actions.filter(Boolean).length === 1, "唯一行动人");
      const action = actions[index];
      const r = rooms[index];
      const c = web.playFree(r, r.epoch, {
        gameId: r.gameId,
        expectedVersion: r.stateVersion,
        action,
      });
      need(c, "牌桌提交");
      const reply = await peers[index].send(c);
      if (action.type === "cut" || action.type === "reinsert") reveals++;
      if (++steps === 1) {
        const before = await history(lab, created.roomId);
        need(before.seats === count, "全部座位已落盘");
        const replay = await peers[index].send(c);
        need(
          replay.stateVersion === reply.stateVersion &&
            same(await history(lab, created.roomId), before),
          "同一操作重读",
        );
      }
      rooms = await inspect(peers);
      if (steps === 2) {
        phase = "原局停启";
        need(lab.requests() === baseline, "入席开局有多余上游查询");
        const before = rooms;
        lab = await first.restart();
        need(!!lab.friend === !!first.friend, "重启切换了入口模式");
        need(
          sockets.every((s) => !s.connected),
          "旧连接未释放",
        );
        peers = await connect(lab, game, count, sockets, before);
        baseline = lab.requests();
        rooms = await inspect(peers);
        await lab.friend?.restored(created.roomId, first.friend.accepted());
        for (const [i, r] of rooms.entries()) {
          const hand = (v) => (game === "fog" ? v.game.hand : v.self?.hand);
          need(same(hand(r.frame.view), hand(before[i].frame.view)), "恢复后手牌不同");
        }
      }
    }
    phase = "结算";
    need(lab !== first, "未完成原局停启");
    need(
      rooms.every((r) => r.phase === "finished" && !r.frame) &&
        rooms.filter((r) => r.summary === "本局获胜").length === 1,
      "终局胜者",
    );
    const winner = rooms.find((r) => r.summary === "本局获胜").self;
    const { paint } = rooms[0].partyResult;
    need(
      game === "fuse" ? paint === null : Number.isInteger(paint) && paint !== winner,
      "终局喷漆",
    );
    need(
      rooms.every((r) => same(r.partyResult, { winner, paint })),
      "全席只收到相同的公开结果",
    );
    phase = "再开";
    rooms = await open(peers, rooms);
    need(
      rooms[0].roomId === created.roomId && rooms.every((r) => r.stateVersion === 1),
      "原房再开",
    );
    await lab.friend?.audit(created.roomId, rooms[0].gameId);
    await delay(300);
    for (const [i, p] of peers.entries()) await p.send(command(rooms[i], "leave"));
    need((await history(lab, created.roomId)).seats === 0, "空房回收");
    need(lab.requests() === baseline, "对局与再开有多余上游请求");
    return {
      game,
      count,
      steps,
      reveals,
      recovered: true,
      rematch: true,
      extraIdentityRequests: 0,
      ...(lab.friend
        ? {
            viaDiscord: true,
            forwardedRejected: true,
            duplicateRejected: true,
            seatsVerified: count,
          }
        : {}),
    };
  } finally {
    for (const socket of sockets) socket.disconnect();
  }
}

if (import.meta.main) {
  const [game, raw] = process.argv.slice(2);
  const count = Number(raw);
  need(
    process.env.NODE_ENV === "test" &&
      (game === "fuse" ? [2, 3, 4, 5].includes(count) : game === "fog" && count === 4),
    "限隔离派对桌",
  );
  try {
    const report = await withFour((lab) => round(lab, game, count), {
      six: true,
      restartable: true,
    });
    console.log(JSON.stringify(report));
  } catch (err) {
    // 按阶段与源码定位，失败也不输出 Cookie、邀请、牌面或完整回执。
    console.error(
      game,
      count,
      phase,
      err?.stack
        ?.split("\n")
        .filter((s) => s.includes("file:"))
        .slice(0, 4),
    );
    process.exitCode = 1;
  }
}

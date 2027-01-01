// Node 24 隔离回环。沿用夹具的真实计时和随机发牌，只在封局后读取终局快照。
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual as same } from "node:util";
import { roomEvents } from "@odysseia/core/room";
import { need, withFour } from "../free-v2-01/fixture-four.mjs";
import { peer } from "../free-v2-01/play-four.mjs";

import { closeAt } from "./response-time.mjs";

let stage = "共服装配";
const seats = [0, 1, 2, 3];
const keys = (obj, names) => same(Object.keys(obj).sort(), names.split(" ").sort());

// 回执与推送可能在不同毫秒投影。只排除采样时刻和由它换算的显示秒数。
function stable(room) {
  if (room.phase !== "playing") return room;
  const { clock, view } = room.frame;
  need(
    Number.isSafeInteger(clock.now) &&
      Number.isSafeInteger(clock.deadline) &&
      clock.version === room.stateVersion &&
      clock.now < clock.deadline &&
      view.seconds === Math.ceil((clock.deadline - clock.now) / 1000),
    "本人逻辑时钟",
  );
  return {
    ...room,
    frame: { ...room.frame, clock: { ...clock, now: 0 }, view: { ...view, seconds: 0 } },
  };
}

// 两桌麻将共用的四席收发。每次只消费下一条推送，同版重复或错席广播不能跳过。
export async function openMahjong(lab, game, sockets) {
  const plan = lab.plans.find((p) => p.game === game);
  need((game === "m1" || game === "m2") && plan?.count === 4, "麻将四席");
  const clients = [];
  for (const seat of seats) clients.push(await peer({ ...lab, plan }, seat, sockets));
  const host = await clients[0].send({
    type: "create",
    mode: "free",
    preset: "standard",
    game,
    actionId: randomUUID(),
  });
  const { roomId, locator } = host;
  need(host.phase === "waiting" && host.self === 0 && roomId && locator, "房主邀请");
  for (const c of clients.slice(1)) await c.join(locator);
  const full = await Promise.all(clients.map((c) => c.send({ type: "sync" })));
  function checkSeat(r, i, version) {
    const hasWin = game === "m1" && r.phase === "finished" && Object.hasOwn(r, "mahjongWin");
    if (hasWin) {
      const win = r.mahjongWin;
      need(
        win &&
          keys(win, win.kind === "discard" ? "kind source version seats" : "kind version seats") &&
          Number.isSafeInteger(win.version) &&
          win.version >= 2 &&
          Array.isArray(win.seats) &&
          ((win.kind === "self" && win.seats.length === 1) ||
            (win.kind === "rob" && win.seats.length >= 1 && win.seats.length <= 3) ||
            (win.kind === "discard" &&
              win.seats.length >= 2 &&
              win.seats.length <= 3 &&
              seats.includes(win.source) &&
              !win.seats.includes(win.source))) &&
          new Set(win.seats).size === win.seats.length &&
          [...win.seats].every((seat) => seats.includes(seat)),
        "自摸、抢杠胡或一炮多响公开字段",
      );
    }
    const extra = {
      waiting: "locator",
      playing: "frame stateVersion",
      finished: hasWin ? "summary mahjongWin" : "summary",
    }[r.phase];
    need(
      keys(
        r,
        `mode game roomId self epoch version readyEpoch host timing members phase gameId ${extra}`,
      ) &&
        r.self === i &&
        r.roomId === roomId &&
        r.version === version &&
        r.mode === "free" &&
        r.game === game &&
        r.timing === "标准" &&
        r.host === 0 &&
        r.members.length === 4 &&
        r.members.every(
          (m, j) =>
            keys(m, "seat displayName ready online reconnectUntil") &&
            m.seat === j &&
            m.displayName === plan.identities[j].username,
        ),
      "同房原席",
    );
  }
  for (const [i, r] of full.entries()) {
    checkSeat(r, i, full[0].version);
    need(
      r.phase === "waiting" &&
        r.gameId === null &&
        r.locator === null &&
        r.readyEpoch === full[0].readyEpoch &&
        r.members.every((m) => m.online && !m.ready),
      "四席就绪前",
    );
  }
  const cursor = clients.map((c) => c.pushes.length);
  async function next(i, version, ms = 5000) {
    const { pushes } = clients[i];
    const stop = performance.now() + ms;
    // 只等本端已注册的事件队列，不发轮询命令。
    while (cursor[i] === pushes.length && performance.now() < stop) await delay(20);
    const packet = pushes[cursor[i]++];
    need(packet?.name === roomEvents.state && packet.args.length === 1, "缺少状态推送");
    const r = packet.args[0];
    checkSeat(r, i, version);
    return r;
  }
  const broadcast = (version, ms) => Promise.all(seats.map((i) => next(i, version, ms)));
  const command = (fields) => ({ ...fields, roomId, actionId: randomUUID() });
  async function submit(i, fields) {
    const ack = await clients[i].send(command(fields));
    const rooms = await broadcast(ack.version);
    need(same(stable(rooms[i]), stable(ack)), "本人回执与公开推进不符");
    return rooms;
  }
  async function secretReceipt(i, fields) {
    const request = command(fields);
    const ack = await clients[i].send(request);
    const own = await next(i, ack.version);
    need(
      same(stable(own), stable(ack)) && clients.every((c, j) => c.pushes.length === cursor[j]),
      "私锁回执或范围不符",
    );
    return { seat: i, command: request, room: own };
  }
  async function secret(i, fields) {
    return (await secretReceipt(i, fields)).room;
  }
  // 停启专项逐席核完授权期间的全部推送后，原收发器从新连接的下一条继续。
  function replaceClients(fresh) {
    need(
      clients.every((c) => !c.socket.connected) &&
        fresh.length === 4 &&
        fresh.every((c, i) => c.socket.connected && c.pushes.length === 4 - i),
      "换端期间的连接或推送数量异常",
    );
    clients.splice(0, 4, ...fresh);
    cursor.splice(0, 4, ...fresh.map((c) => c.pushes.length));
  }
  async function ready(previous) {
    const { gameId, readyEpoch, phase, version } = previous[0];
    const fields = gameId
      ? { type: "again", gameId, readyEpoch }
      : { type: "ready", ready: true, gameId: null, readyEpoch };
    let rooms = previous;
    for (const i of seats) {
      rooms = await submit(i, fields);
      need(
        rooms.every(
          (r, j) =>
            r.version === version + i + 1 &&
            r.members.every((m, k) => m.online && m.ready === (i < 3 && k <= i)) &&
            (i < 3
              ? r.phase === phase &&
                r.gameId === gameId &&
                r.readyEpoch === readyEpoch &&
                r.summary === previous[j].summary
              : r.phase === "playing" &&
                r.gameId &&
                r.gameId !== gameId &&
                r.gameId === rooms[0].gameId &&
                r.epoch > previous[j].epoch &&
                r.readyEpoch > readyEpoch),
        ),
        "末席前不得开局，开局清空准备",
      );
    }
    return rooms;
  }
  async function reconnect(i, rooms) {
    const { socket } = clients[i];
    socket.disconnect();
    await Promise.all(
      seats
        .filter((j) => j !== i)
        .map(async (j) => {
          const r = await next(j, rooms[j].version + 1);
          need(
            !r.members[i].online &&
              Number.isSafeInteger(r.members[i].reconnectUntil) &&
              r.gameId === rooms[j].gameId &&
              r.stateVersion === rooms[j].stateVersion &&
              r.frame.clock.deadline === rooms[j].frame.clock.deadline &&
              same(r.frame.view.mine, rooms[j].frame.view.mine),
            "保座期间不改变对局",
          );
        }),
    );
    socket.connect();
    const restored = await broadcast(rooms[i].version + 2);
    need(
      socket.connected &&
        restored.every(
          (r, j) =>
            r.frame.clock.now >= rooms[j].frame.clock.now &&
            same(stable(r), stable({ ...rooms[j], version: r.version })),
        ),
      "重连原席、原手牌、原窗和原钟",
    );
    return restored;
  }
  return {
    clients,
    full,
    roomId,
    ready,
    submit,
    secret,
    secretReceipt,
    replaceClients,
    broadcast,
    reconnect,
  };
}

// 不吃碰杠的自然摸打轨迹。逐席校验本人实体，只用公开河、庄位和窗口核对进度。
function checkTable(rooms, first, river, responding, deadline) {
  const n = river.length;
  const dealer = first.frame.view.dealer;
  const actor = responding ? null : (dealer + n) % 4;
  const last = river.at(-1);
  const offer = responding ? { kind: "discard", face: last.face, source: last.seat } : null;
  const window = 2 * n + (responding ? 0 : 1);
  for (const [i, r] of rooms.entries()) {
    stable(r);
    const { frame: f } = r;
    const { view: v, clock } = f;
    const { mine } = v;
    need(
      r.phase === "playing" &&
        r.gameId === first.gameId &&
        r.epoch === first.epoch &&
        r.version === rooms[0].version &&
        r.stateVersion === window &&
        r.members.every((m) => m.online && !m.ready) &&
        f.epoch === r.epoch &&
        f.game === "m1" &&
        v.viewerSeat === i &&
        v.gameId === r.gameId &&
        v.version === window &&
        clock.deadline === deadline &&
        clock.deadline - clock.now <= (responding ? 6000 : 15000),
      "同局同窗同截止",
    );
    need(
      keys(f, "game epoch view clock") &&
        keys(clock, "now deadline version") &&
        keys(
          v,
          "gameId variant version stage actor dealer seconds busy remaining counts viewerSeat river melds offer result mine seats",
        ) &&
        v.variant === "大众麻将" &&
        !v.busy &&
        v.result === null &&
        v.stage === (responding ? "response" : "turn") &&
        v.actor === actor &&
        seats.includes(dealer) &&
        v.dealer === dealer &&
        same(v.river, river) &&
        same(v.offer, offer) &&
        v.remaining === (responding ? 84 : 83) - n &&
        same(
          v.counts,
          seats.map((s) => (s === actor ? 14 : 13)),
        ) &&
        same(
          v.seats,
          r.members.map((m) => ({ name: m.displayName, offline: false })),
        ) &&
        same(v.melds, [[], [], [], []]),
      "公开牌桌、牌河及墙数",
    );
    const hand = mine.hand.concealed;
    need(
      keys(mine, "hand drawn locked actions") &&
        keys(mine.hand, "concealed") &&
        hand.length === v.counts[i] &&
        new Set(hand).size === hand.length &&
        hand.every((t) => Number.isInteger(t) && t >= 0 && t < 136) &&
        mine.locked === null &&
        (i === actor ? hand.includes(mine.drawn) : mine.drawn === null),
      "本人投影",
    );
    if (i === actor) {
      need(
        same(
          mine.actions.filter((a) => a.kind === "discard").map((a) => a.tile),
          hand,
        ),
        "合法弃牌实体",
      );
    } else if (responding && i !== last.seat && mine.actions.length) {
      need(
        mine.actions.some((a) => a.choice.kind === "pass") &&
          mine.actions.some((a) => a.choice.kind !== "pass") &&
          mine.actions.every(
            (a) => a.kind === "respond" && (a.choice.tiles ?? []).every((t) => hand.includes(t)),
          ),
        "本人响应",
      );
    } else need(mine.actions.length === 0, "非操作席不可操作");
  }
  return actor;
}

const act = (r, action) => ({
  type: "act",
  gameId: r.gameId,
  expectedVersion: r.stateVersion,
  action,
});

export { act, checkTable, stable };

async function play(table, api, first) {
  let rooms = first;
  const river = [],
    deadlines = [],
    winners = [];
  let deadline = first[0].frame.clock.deadline;
  let rejoined = false;
  for (;;) {
    stage = `第 ${river.length + 1} 次摸打`;
    const seat = checkTable(rooms, first[0], river, false, deadline);
    const owner = rooms[seat];
    const { actions, drawn } = owner.frame.view.mine;
    const move =
      actions.find((a) => a.kind === "self") ?? actions.find((a) => a.kind === "discard");
    need(move, "没有可用动作");
    const next = await table.submit(seat, act(owner, move));
    need(
      next.every((r) => r.version === owner.version + 1),
      "出牌公开版本",
    );
    if (move.kind === "self") {
      winners.push(seat);
      return {
        rooms: next,
        winners,
        deadlines,
        rejoined,
        self: true,
        seat,
        face: api.faceOf(drawn),
      };
    }
    const face = api.faceOf(move.tile);
    river.push({ seat, face, takenBy: null });
    stage = `第 ${river.length} 窗公开弃牌`;
    deadline = next[0].frame.clock.deadline;
    checkTable(next, first[0], river, true, deadline);
    for (const i of seats) {
      const hand = rooms[i].frame.view.mine.hand.concealed;
      need(
        same(
          next[i].frame.view.mine.hand.concealed,
          i === seat ? hand.filter((t) => t !== move.tile) : hand,
        ),
        "弃牌前后本人手牌",
      );
    }
    rooms = next;
    stage = `第 ${river.length} 窗有选择的席位私锁`;
    let locks = 0;
    for (const i of seats) {
      if (i === seat || !rooms[i].frame.view.mine.actions.length) continue;
      locks++;
      const prior = rooms[i],
        { frame } = prior,
        { mine } = frame.view;
      const response =
        mine.actions.find((a) => a.choice.kind === "win") ??
        mine.actions.find((a) => a.choice.kind === "pass");
      const own = await table.secret(i, act(prior, response));
      const locked = { ...mine, locked: response.choice, actions: [] };
      need(
        own.frame.clock.now >= frame.clock.now &&
          same(
            stable(own),
            stable({
              ...prior,
              frame: { ...frame, view: { ...frame.view, mine: locked } },
            }),
          ),
        "锁后仅本人选择与操作改变",
      );
      rooms[i] = own;
      if (response.choice.kind === "win") winners.push(i);
    }
    if (river.length === 1) {
      stage = "首窗原席断线重入及私锁恢复";
      rooms = await table.reconnect((seat + 1) % 4, rooms);
      rejoined = true;
    }
    stage = `第 ${river.length} 窗等待权威截止`;
    deadlines.push({ deadline, locks });
    const advanced = await table.broadcast(rooms[0].version + 1, 11000);
    if (winners.length || river.length === 84)
      return { rooms: advanced, winners, deadlines, rejoined, self: false, seat, face };
    const actor = (seat + 1) % 4;
    const closed = advanced[0].frame.clock.deadline - 15000;
    for (const i of seats) {
      const prev = rooms[i].frame.view.mine.hand.concealed;
      const { mine } = advanced[i].frame.view;
      need(
        advanced[i].frame.clock.now >= closed &&
          same(mine.hand.concealed, i === actor ? [...prev, mine.drawn] : prev),
        "收窗前不得摸牌或改手牌",
      );
    }
    rooms = advanced;
    deadlines.at(-1).next = closed;
    deadline = closed + 15000;
  }
}

// 到四席都收到终局以后才恢复本局已提交记录。快照不参与动作选择，不输出日志内容。
function verifyEnd(records, engine, start, result) {
  const { deadlines, winners, rooms, self, seat, face } = result;
  const { gameId, epoch } = start;
  const events = records.map((row) => row.event).filter((e) => e.gameId === gameId);
  const turns = events.filter((e) => e.kind === "act" || e.kind === "boundary");
  need(
    events[0].kind === "ready" &&
      events[0].seq === 1 &&
      start.frame.clock.deadline === events[0].at + 15000 &&
      turns.length === deadlines.reduce((n, w) => n + 2 + w.locks, Number(self)) &&
      turns.every((e, k) => e.seq === k + 2) &&
      (!self || turns.at(-1).kind === "act"),
    "动作和响应截止逐笔连续",
  );
  let cursor = 0;
  for (const [i, { deadline, locks, next }] of deadlines.entries()) {
    const actions = turns.slice(cursor, cursor + locks + 1);
    const boundary = turns[cursor + locks + 1];
    const expected = closeAt(deadline, actions.at(-1).at);
    need(
      actions[0].at + 6000 === deadline &&
        actions.every((e) => e.kind === "act" && e.at >= actions[0].at && e.at < deadline) &&
        boundary.kind === "boundary" &&
        boundary.at === expected &&
        (next === undefined || next === expected) &&
        ((i === deadlines.length - 1 && !self) ||
          (turns[cursor + locks + 2].at >= expected &&
            turns[cursor + locks + 2].at < expected + 15000)),
      "全员响应后的实际收窗与下一手时限",
    );
    cursor += locks + 2;
  }
  stage = "终局快照重放与真实终因";
  const final = engine.restore(records.at(-1).record.snapshot.snapshot);
  const end = engine.finish(final);
  need(
    end.gameId === gameId &&
      end.mode === "free" &&
      end.ruleVersion === "M1-R0.3" &&
      end.reason === (winners.length ? "win" : "draw") &&
      same(end.winners, winners) &&
      end.finalVersion === 1 + 2 * deadlines.length + Number(self) &&
      engine.timer(final) === null &&
      end.stats.length === 4,
    "真实终因与赢家",
  );
  const { theory } = end;
  stage = "理论结果与四席胜负摘要";
  need(
    same(
      theory.wins.map((w) => w.seat),
      winners,
    ) &&
      theory.wins.every((w) => w.source === (self ? "self" : "discard") && w.face === face) &&
      theory.transfers.length === (self ? 3 : winners.length) &&
      theory.numerators.reduce((a, b) => a + b, 0) === 0,
    "理论结果及守恒",
  );
  const expectedWin = self
    ? { kind: "self", version: end.finalVersion, seats: winners }
    : winners.length > 1
      ? { kind: "discard", source: seat, version: end.finalVersion, seats: winners }
      : null;
  if (winners.length > 1)
    need(
      theory.sourceSeat === seat && theory.transfers.every((t) => t.from === seat),
      "多响同一放铳席",
    );
  for (const [i, r] of rooms.entries()) {
    const won = winners.includes(i);
    need(
      same(end.stats[i], { seat: i, left: false, won, forfeited: false, games: 1 }) &&
        r.phase === "finished" &&
        r.epoch === epoch &&
        r.gameId === gameId &&
        r.members.every((m) => m.online && !m.ready) &&
        !("frame" in r) &&
        (expectedWin ? same(r.mahjongWin, expectedWin) : !("mahjongWin" in r)) &&
        r.summary === (won ? "胡牌获胜" : winners.length ? "未胡牌，本局落败" : "本局流局"),
      "四席本人战绩与终局摘要",
    );
    const delta = theory.numerators[i];
    need(
      won ? delta > 0 : winners.length && (self || i === seat) ? delta < 0 : delta === 0,
      "理论付款席",
    );
  }
  return end.reason;
}

export async function socketFinish(lab) {
  const sockets = [];
  try {
    stage = "四端登录邀请入席";
    const table = await openMahjong(lab, "m1", sockets);
    stage = "四席依次准备";
    const first = await table.ready(table.full);
    const result = await play(table, lab.installed.m1, first);
    stage = "四席终局与每窗受理时点";
    need(
      result.rooms.every((r) => r.phase === "finished" && r.gameId === first[0].gameId),
      "未同时封局",
    );
    const records = await lab.logs.get(table.roomId);
    const reason = verifyEnd(records, lab.installed.m1.standardEngine, first[0], result);
    stage = "同房逐席再开";
    const fresh = await table.ready(result.rooms);
    const event = (await lab.logs.get(table.roomId)).at(-1).event;
    need(event.kind === "again" && event.gameId === fresh[0].gameId && event.seq === 1, "新局重置");
    checkTable(fresh, fresh[0], [], false, event.at + 15000);
    need(sockets.length === 4 && sockets.every((s) => s.connected), "四端原连接");
    stage = "连接回收";
    return {
      reason,
      windows: result.deadlines.length,
      winners: result.winners.length,
      rejoined: result.rejoined,
    };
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
      const { reason, windows, winners, rejoined } = await withFour(socketFinish);
      console.log(
        "M1 共服四端通过，响应窗",
        windows,
        "终因",
        reason === "win" ? "胡牌" : "流局",
        "获胜席数",
        winners,
        "原席重入",
        rejoined ? "已核" : "起手自摸未触发",
        "同房再开已核",
      );
    } catch {
      console.error("M1 四端未通过，阶段", stage);
      process.exitCode = 1;
    }
  }
}

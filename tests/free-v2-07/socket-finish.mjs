// Node 24，NODE_ENV=test。共服三端各自收发，只依据客户端收到的投影行牌。
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual as same } from "node:util";
import { roomEvents } from "@odysseia/core/room";
import { need, withFour } from "../free-v2-01/fixture-four.mjs";
import { paced, peer } from "../free-v2-01/play-four.mjs";

let stage = "共服装配";
const seats = [0, 1, 2];
const keys = (obj, fields) => same(Object.keys(obj).sort(), fields.split(" ").sort());

// 从全员入座开始连续消费实际推送。暗选不升公开版，不能按版本搜索而跳过多余帧。
async function nextPush(client, index, version, timeout = 5000) {
  const end = performance.now() + timeout;
  while (index >= client.pushes.length) {
    need(client.socket.connected && performance.now() < end, "推送超时或断线");
    await delay(12);
  }
  const { name, args } = client.pushes[index];
  need(name === roomEvents.state && args.length === 1 && args[0]?.version === version, "推送次序");
  return args[0];
}

function roster(rooms, roomId) {
  const first = rooms[0];
  const base = "mode game roomId self epoch version readyEpoch host timing members phase gameId";
  const extra = { waiting: "locator", playing: "frame stateVersion", finished: "summary" };
  for (const [i, r] of rooms.entries()) {
    need(
      r.game === "d1" &&
        r.mode === "free" &&
        r.self === i &&
        r.host === 0 &&
        r.roomId === roomId &&
        r.gameId === first.gameId &&
        r.phase === first.phase &&
        r.epoch === first.epoch &&
        r.version === first.version &&
        r.readyEpoch === first.readyEpoch &&
        keys(r, `${base} ${extra[r.phase]}`) &&
        same(r.members, first.members) &&
        r.members.length === 3 &&
        r.members.every(
          (m, s) =>
            m.seat === s && m.online && keys(m, "seat displayName ready online reconnectUntil"),
        ),
      "同房三席与公开名单",
    );
  }
}

// 比较同一公开帧时去掉采样时差。本人选项包括明确选择的 false。
function frame(rooms, phase, actor, seatActions, choices = [null, null, null]) {
  const first = rooms[0];
  const publicPart = (v) => ({ ...v, viewerSeat: null, self: null, seconds: null });
  for (const [i, r] of rooms.entries()) {
    const { view: v, clock, game, epoch } = r.frame;
    need(
      r.phase === "playing" &&
        r.gameId &&
        r.stateVersion === first.stateVersion &&
        game === "d1" &&
        epoch === r.epoch &&
        keys(r.frame, "view clock game epoch") &&
        keys(clock, "version now deadline") &&
        clock.version === r.stateVersion &&
        Number.isSafeInteger(clock.now) &&
        Number.isSafeInteger(clock.deadline) &&
        clock.deadline === first.frame.clock.deadline &&
        clock.now < clock.deadline &&
        v.seconds === Math.ceil((clock.deadline - clock.now) / 1000) &&
        v.seconds <= (phase === "play" ? 20 : 8),
      "三端同窗与自然时限",
    );
    need(
      keys(
        v,
        "gameId version phase actor landlord seconds busy bottom counts table multipliers self viewerSeat played seats" +
          (seatActions ? " seatActions" : ""),
      ) &&
        same(v.seatActions, seatActions) &&
        v.version === r.stateVersion &&
        v.gameId === r.gameId &&
        v.phase === phase &&
        v.actor === actor &&
        !v.busy &&
        same(publicPart(v), publicPart(first.frame.view)) &&
        same(
          v.seats,
          r.members.map((m) => ({ name: m.displayName, offline: false })),
        ),
      "公开牌桌同步",
    );
    need(
      v.viewerSeat === i &&
        keys(v.self, "seat hand choice") &&
        v.self.seat === i &&
        v.self.choice === choices[i] &&
        v.self.hand.length === v.counts[i] &&
        new Set(v.self.hand).size === v.counts[i] &&
        v.self.hand.every((c) => Number.isInteger(c) && c >= 0 && c < 54 && !v.played.includes(c)),
      "本席私有字段",
    );
  }
  return first.frame.view;
}

function opening(rooms) {
  const actor = rooms[0].frame.view.actor;
  const v = frame(rooms, "call", actor);
  need(
    seats.includes(actor) &&
      v.version === 1 &&
      v.landlord === null &&
      v.bottom === null &&
      same(v.counts, [17, 17, 17]) &&
      v.table === null &&
      !v.played.length &&
      !v.multipliers.length &&
      rooms[0].members.every((m) => !m.ready),
    "新局未清空",
  );
  return actor;
}

async function play(lab, plan, clients, sockets, recovery) {
  const send = clients.map(paced);
  const read = () => Promise.all(send.map((fn) => fn({ type: "sync" })));
  stage = "建房与两次独立邀请";
  const host = await send[0]({
    type: "create",
    game: "d1",
    mode: "free",
    preset: "standard",
    actionId: randomUUID(),
  });
  const { roomId, locator } = host;
  need(host.phase === "waiting" && host.self === 0 && roomId && locator, "房主邀请");
  for (const i of [1, 2]) await clients[i].join(locator);
  let rooms = await read();
  roster(rooms, roomId);
  need(
    rooms.every(
      (r) =>
        r.phase === "waiting" &&
        r.locator === null &&
        r.gameId === null &&
        r.members.every((m) => !m.ready),
    ),
    "满席待准备",
  );
  const cursors = clients.map((p) => p.pushes.length);
  const take = (i, version, timeout) => nextPush(clients[i], cursors[i]++, version, timeout);
  const all = (version, timeout) => Promise.all(seats.map((i) => take(i, version, timeout)));

  const recover = recovery?.({
    lab,
    plan,
    clients,
    sockets,
    send,
    take,
    all,
    read,
    replace(i, client) {
      need(cursors[i] === clients[i].pushes.length, "换端前仍有未核推送");
      clients[i] = client;
      send[i] = paced(client);
      cursors[i] = 0;
    },
  });

  function receipt(ack, push) {
    // 回执和推送均为同一席，允许两次采样时间不同。
    const stable = (r) =>
      r.phase !== "playing"
        ? r
        : {
            ...r,
            frame: {
              ...r.frame,
              clock: { ...r.frame.clock, now: null },
              view: { ...r.frame.view, seconds: null },
            },
          };
    need(same(stable(ack), stable(push)), "本席回执与推送");
  }

  async function submit(i, fields) {
    const prior = rooms[i];
    const command = { ...fields, roomId, gameId: prior.gameId, actionId: randomUUID() };
    const ack = await send[i](command);
    rooms = await all(prior.version + 1);
    roster(rooms, roomId);
    receipt(ack, rooms[i]);
    if (fields.type === "act") {
      need(
        ack.gameId === prior.gameId &&
          ack.epoch === prior.epoch &&
          (ack.phase === "finished" || ack.stateVersion === prior.stateVersion + 1),
        "公开动作仅推进一手",
      );
    }
    return command;
  }

  const act = (i, action) =>
    submit(i, { type: "act", expectedVersion: rooms[i].stateVersion, action });
  async function start(type) {
    const { readyEpoch, gameId, epoch, phase } = rooms[0];
    for (const i of seats) {
      await submit(i, { type, readyEpoch, ...(type === "ready" ? { ready: true } : {}) });
      if (i < 2)
        need(
          rooms.every(
            (r) =>
              r.phase === phase &&
              r.gameId === gameId &&
              r.epoch === epoch &&
              r.members.every((m, j) => m.ready === j <= i),
          ),
          "未齐不得开局",
        );
    }
    need(rooms[0].gameId && rooms[0].gameId !== gameId && rooms[0].epoch > epoch, "换局隔离");
    return opening(rooms);
  }

  stage = "准备、叫地主、抢与回抢";
  const a = await start("ready"),
    b = (a + 1) % 3,
    c = (a + 2) % 3;
  await act(a, { type: "call", yes: true });
  const bids = seats.map((i) => (i === a ? "call" : null));
  for (const i of [b, c, a]) {
    const bid = frame(rooms, "rob", i, bids);
    need(bid.landlord === null && bid.bottom === null, "抢地主前底牌保密");
    await act(i, { type: "rob", yes: i !== c });
    bids[i] = i === c ? "noRob" : "rob";
  }

  stage = "三席暗选与私有推送";
  const opened = frame(rooms, "double", null, bids);
  const {
    gameId,
    epoch,
    version,
    frame: { clock },
  } = rooms[0];
  const factors = (reveal) =>
    seats
      .filter((i) => i !== a)
      .map((farmer) => {
        const raw = reveal && farmer === b ? 8 : 4;
        return { farmer, raw, capped: raw };
      });
  need(
    opened.landlord === a &&
      opened.bottom?.length === 3 &&
      opened.bottom.every((id) => rooms[a].frame.view.self.hand.includes(id)) &&
      same(
        opened.counts,
        seats.map((i) => (i === a ? 20 : 17)),
      ) &&
      same(opened.multipliers, factors(false)),
    "两抢亮底",
  );
  const choices = [null, null, null];
  for (const i of [b, c, a]) {
    const yes = i === b;
    const command = {
      type: "act",
      roomId,
      gameId,
      actionId: randomUUID(),
      expectedVersion: rooms[i].stateVersion,
      action: { type: "double", yes },
    };
    const ack = await send[i](command);
    const pushed = await take(i, version);
    receipt(ack, pushed);
    choices[i] = yes;
    rooms[i] = pushed;
    // 未锁席仍应见 null，已锁席保留是或否。不能只观察提交端。
    for (const batch of [rooms, await read()]) {
      roster(batch, roomId);
      const v = frame(batch, "double", null, bids, choices);
      need(
        batch[0].version === version &&
          batch[0].frame.clock.deadline === clock.deadline &&
          v.version === opened.version &&
          same(v.multipliers, factors(false)),
        "暗选不升版、不改钟、不揭倍",
      );
    }
    need(
      clients.every((p, j) => p.pushes.length === cursors[j]),
      "暗选只推本人",
    );
    if (recover && i === a) {
      stage = "地主锁否后短断与原席恢复";
      rooms = await recover.rejoin(rooms, a, command);
      roster(rooms, roomId);
      frame(rooms, "double", null, bids, choices);
    }
  }

  stage = "固定截止后三端同步揭倍";
  rooms = await all(rooms[0].version + 1, 12500);
  roster(rooms, roomId);
  const revealed = seats.map((i) => (i === b ? "double" : "noDouble"));
  const lead = frame(rooms, "play", a, revealed);
  need(
    rooms.every(
      (r) =>
        r.gameId === gameId &&
        r.epoch === epoch &&
        r.frame.clock.now >= clock.deadline &&
        r.frame.clock.deadline === clock.deadline + 20000,
    ) &&
      lead.version === opened.version + 1 &&
      same(lead.multipliers, factors(true)),
    "固定截止与分边加倍",
  );

  if (recover) {
    stage = "首出前显式换端和旧连接拒绝";
    await recover.transfer(rooms, a);
  }
  const played = [];
  function trick(actor, table) {
    // 首轮各席行动才覆盖公开加倍，后续轮次只应在第一家过后看到「不要」。
    const marks =
      played.length === 0 || (played.length === 1 && table) ? [...revealed] : [null, null, null];
    if (table) marks[a] = null;
    if (actor === c) marks[b] = "pass";
    const v = frame(rooms, "play", actor, marks.some(Boolean) ? marks : undefined);
    need(
      v.landlord === a &&
        same(v.bottom, opened.bottom) &&
        same(v.multipliers, factors(true)) &&
        same(
          v.counts,
          seats.map((i) => (i === a ? 20 - played.length : 17)),
        ) &&
        same(v.played, played) &&
        same(v.table, table),
      "轮次、累计、两过清桌",
    );
  }
  for (let n = 1; n <= 20; n++) {
    stage = `第 ${n} 手地主单出`;
    trick(a, null);
    // 与 finish.mjs 相同，取本人降序手牌的末张，不查对家暗牌或引擎状态。
    const cards = [Math.min(...rooms[a].frame.view.self.hand)];
    const command = await act(a, { type: "play", cards });
    played.push(cards[0]);
    if (recover && n === 1) {
      stage = "首出后三席停启、重新授权与旧回执";
      trick(b, { seat: a, cards });
      rooms = await recover.restart(rooms, a, b, command);
      roster(rooms, roomId);
    }
    if (n === 20) break;
    for (const i of [b, c]) {
      stage = `第 ${n} 手农民过牌`;
      trick(i, { seat: a, cards });
      await act(i, { type: "pass" });
    }
  }
  stage = "自然走完与三席胜负";
  need(
    rooms.every(
      (r, i) =>
        r.phase === "finished" &&
        r.gameId === gameId &&
        r.epoch === epoch + (recover ? 1 : 0) &&
        r.summary === (i === a ? "本局获胜" : "本局落败") &&
        r.members.every((m) => !m.ready),
    ),
    "地主胜两农民负",
  );
  stage = "三席同房再开";
  await start("again");
  need(
    clients.every((p, i) => p.pushes.length === cursors[i] && p.socket.connected),
    "推送完整且原连接在线",
  );
}

export async function socketFinish(lab, recovery) {
  const plan = lab.plans.find((p) => p.game === "d1");
  need(process.env.NODE_ENV === "test" && plan?.count === 3, "仅限隔离斗地主三席");
  const sockets = [];
  try {
    stage = "三端合成登录";
    const clients = [];
    for (const i of seats) clients.push(await peer({ ...lab, plan }, i, sockets));
    await play(lab, plan, clients, sockets, recovery);
    need(
      sockets.length === (recovery ? 7 : 3) &&
        clients.every((p) => p.socket.connected) &&
        sockets.filter((s) => s.connected).length === 3,
      "仅当前三端连接",
    );
    stage = "回收";
  } catch (cause) {
    throw Error(`D1 三端未通过 · ${stage}`, { cause });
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
      await withFour(socketFinish);
      console.log(
        "D1 三端通过，邀请、叫抢、暗选隔离、自然揭倍、20 手单出、38 次过牌、三席胜负及同房再开",
      );
    } catch {
      console.error("D1 三端未通过，阶段", stage);
      process.exitCode = 1;
    }
  }
}

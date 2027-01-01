// Node 24，NODE_ENV=test。仅通过四席各自回执和推送验证，不读房间日志或引擎快照。
import { ok as need } from "node:assert/strict";
import { isDeepStrictEqual as same } from "node:util";
import { closeAt } from "../free-v2-09a/response-time.mjs";

let stage = "隔离装配";
const duration = { exchange: 20000, declare: 10000, turn: 15000, response: 6000 };
const act = (r, action) => ({
  type: "act",
  gameId: r.gameId,
  expectedVersion: r.stateVersion,
  action,
});
const view = (r) => r.frame.view;
const winners = (v) => v.batches.flatMap((b) => b.wins.map((w) => w.seat));
function publicPart({ mine, viewerSeat, seconds, ...rest }) {
  return rest;
}

function checkRoom(r, seat, match) {
  need(
    r.self === seat &&
      r.roomId === match.roomId &&
      r.gameId === match.gameId &&
      r.epoch === match.epoch &&
      r.game === "m2" &&
      r.mode === "free" &&
      r.members.length === 4 &&
      r.members.every((m, i) => m.seat === i && m.online && !m.ready),
  );
}

function checkTable(rooms, match) {
  const first = rooms[0],
    common = publicPart(view(first));
  const won = winners(common);
  need(
    same(
      Object.keys(common).sort(),
      "actor batches busy counts dealer direction gameId melds missing offer remaining river seats stage variant version".split(
        " ",
      ),
    ),
    "公开字段",
  );
  need(rooms.length === 4 && new Set(won).size === won.length && won.length <= 2);
  for (const [i, r] of rooms.entries()) {
    checkRoom(r, i, match);
    const v = view(r),
      c = r.frame.clock;
    need(
      r.phase === "playing" &&
        r.frame.game === "m2" &&
        r.frame.epoch === r.epoch &&
        v.viewerSeat === i &&
        v.variant === "四川麻将" &&
        v.gameId === match.gameId &&
        !v.busy &&
        r.version === first.version &&
        v.version === r.stateVersion &&
        same(publicPart(v), common) &&
        c.version === v.version &&
        Number.isSafeInteger(c.now) &&
        Number.isSafeInteger(c.deadline) &&
        c.deadline === first.frame.clock.deadline &&
        c.deadline > c.now &&
        c.deadline - c.now <= duration[v.stage] &&
        v.seconds === Math.ceil((c.deadline - c.now) / 1000),
    );
    if (won.includes(i)) {
      need(v.mine === null && v.actor !== i, "已胡只读");
      continue;
    }
    const m = v.mine;
    need(m && m.hand.concealed.length === v.counts[i]);
    if (v.stage === "turn") need(m.actions.length > 0 === (v.actor === i));
    else need(m.locked === null);
    if (v.stage === "response" && m.responses.length)
      need(
        v.offer.source !== i &&
          m.responses.some((c) => c.kind === "pass") &&
          m.responses.some((c) => c.kind !== "pass"),
        "不可只给过牌",
      );
  }
  return common;
}

function opening(rooms, roomId) {
  const { gameId, epoch, stateVersion } = rooms[0];
  need(gameId && stateVersion === 1);
  const match = { roomId, gameId, epoch };
  const v = checkTable(rooms, match);
  need(
    v.stage === "exchange" &&
      v.direction === null &&
      v.missing === null &&
      v.remaining === 55 &&
      v.river.length === 0 &&
      v.batches.length === 0 &&
      v.melds.every((m) => m.length === 0),
  );
  for (const [i, r] of rooms.entries()) {
    const m = view(r).mine;
    need(
      !("sent" in m) &&
        !("received" in m) &&
        !m.passed &&
        m.hand.concealed.length === (i === v.dealer ? 14 : 13),
    );
  }
  return match;
}

// 返回本席命令及预期锁。换牌锁按原手牌顺序，不按命令内的排序。
function choose(v, rules) {
  const m = v.mine;
  if (!m) return null;
  if (v.stage === "exchange") {
    const tiles = rules.defaultSwap(m.hand.concealed);
    const locked = m.hand.concealed.filter((t) => tiles.includes(t));
    need(locked.length === 3 && new Set(locked.map(rules.suit)).size === 1);
    return { action: { kind: "swap", tiles }, locked };
  }
  if (v.stage === "declare") {
    const suit = rules.defaultMissing(m.hand.concealed);
    need(m.suits.includes(suit));
    return { action: { kind: "missing", suit }, locked: suit };
  }
  if (v.offer.source === v.viewerSeat || !m.responses.length) return null;
  for (const kind of ["win", "pong", "pass"]) {
    const choice = m.responses.find((c) => c.kind === kind);
    if (choice) return { action: { kind: "respond", choice }, locked: choice };
  }
  throw Error("未收到合法响应");
}

// 不用 sync 轮询。每人每窗至多一笔，连续游标读到真实截止推送后再核总数。
async function windowStep(table, rooms, match, rules) {
  const first = rooms[0],
    v = view(first),
    deadline = first.frame.clock.deadline;
  const starts = table.clients.map((c) => c.pushes.length);
  // 混合验收中，房主先在页面确认。仅用实际出站动作核对锁，不替房主选牌。
  const choices = rooms.map((r, i) =>
    i === 0 && table.hostAction ? null : choose(view(r), rules),
  );
  if (table.hostAction && v.mine && (v.stage !== "response" || v.mine.responses.length)) {
    const action = await table.hostAction(v.stage);
    if (v.stage === "exchange") {
      const locked = v.mine.hand.concealed.filter((t) => action.tiles.includes(t));
      need(
        action.kind === "swap" && locked.length === 3 && new Set(locked.map(rules.suit)).size === 1,
      );
      choices[0] = { action, locked };
    } else if (v.stage === "declare") {
      need(action.kind === "missing" && v.mine.suits.includes(action.suit));
      choices[0] = { action, locked: action.suit };
    } else {
      need(action.kind === "respond" && v.mine.responses.some((c) => same(c, action.choice)));
      choices[0] = { action, locked: action.choice };
    }
  }
  let latest = deadline - duration[v.stage];
  for (const [i, choice] of choices.entries()) {
    if (!choice) continue;
    const before = view(rooms[i]);
    const locked = await table.secret(i, act(rooms[i], choice.action));
    latest = Math.max(latest, locked.frame.clock.now);
    checkRoom(locked, i, match);
    need(
      locked.version === first.version &&
        locked.stateVersion === first.stateVersion &&
        locked.frame.clock.version === first.stateVersion &&
        locked.frame.epoch === match.epoch &&
        locked.frame.clock.deadline === deadline &&
        locked.frame.clock.now < deadline &&
        view(locked).viewerSeat === i &&
        same(publicPart(view(locked)), publicPart(before)),
    );
    const mine = { ...before.mine, locked: choice.locked };
    if (v.stage === "response") mine.responses = [];
    need(same(view(locked).mine, mine), "私锁内容");
  }
  const after = await table.broadcast(first.version + 1, duration[v.stage] + 6000);
  for (const [i, c] of table.clients.entries()) {
    const count = c.pushes.length - starts[i];
    need(count === (choices[i] ? 2 : 1), "私锁推送越席或缺失");
    if (after[i].phase === "playing") {
      const { clock, view: next } = after[i].frame;
      const at = clock.deadline - duration[next.stage];
      // 回执时钟可能略迟于受理。以开窗和末次回执限定合法节拍，宿主测试另核逐笔受理时刻。
      const start = deadline - 6000;
      need(
        clock.now >= at &&
          (v.stage === "response"
            ? at >= start + 600 &&
              at <= closeAt(deadline, latest) &&
              (at - start) % 300 === 0 &&
              at >= latest
            : at === deadline),
        "收窗时钟",
      );
    }
  }
  return { after, choices };
}

// 只能从自己收到的动作中选。优先自摸，再取第一张合法单张，否则按原选项顺序弃牌。
function turnMove(mine, faceOf) {
  const offered = mine.actions;
  const discards = offered.filter((a) => a.kind === "discard");
  const move =
    offered.find((a) => a.kind === "self") ??
    discards.find(
      (a) => mine.hand.concealed.filter((t) => faceOf(t) === faceOf(a.tile)).length === 1,
    ) ??
    discards[0];
  need(move);
  return move;
}

function checkEnd(rooms, match, won, remaining) {
  const draw = won.length < 3;
  need(rooms.length === 4 && new Set(won).size === won.length && (!draw || remaining === 0));
  for (const [i, r] of rooms.entries()) {
    checkRoom(r, i, match);
    const expected = won.includes(i)
      ? draw
        ? "已胡牌获胜（其余席流局）"
        : "胡牌获胜"
      : draw
        ? "本局流局"
        : "未胡牌，本局落败";
    need(
      r.phase === "finished" &&
        !("frame" in r) &&
        r.summary === expected &&
        r.version === rooms[0].version &&
        r.readyEpoch === rooms[0].readyEpoch,
      "本人终局",
    );
  }
  return draw ? "流局" : "血战结束";
}

export async function playM2(table, { sichuanRules: rules, faceOf }) {
  stage = "四席准备";
  let rooms = await table.ready(table.full);
  const match = opening(rooms, table.roomId);
  const stats = { discards: 0, responses: 0, pongs: 0, wins: 0, readOnly: 0 };
  for (let n = 0; n < 160; n++) {
    const v = checkTable(rooms, match);
    const prior = rooms[0];
    stage = `公开窗 ${v.version} · ${v.stage}`;
    const won = winners(v);
    stats.readOnly += won.length;
    await table.inspect?.(v);

    let newWins = [],
      pong = -1,
      choices;
    if (v.stage === "turn") {
      const r = rooms[v.actor];
      const move =
        v.actor === 0 && table.hostAction
          ? await table.hostAction(v.stage)
          : turnMove(view(r).mine, faceOf);
      need(view(r).mine.actions.some((a) => same(a, move)));
      rooms = await table.submit(v.actor, act(r, move));
      if (move.kind === "self") newWins = [v.actor];
      else {
        stats.discards++;
        const next = view(rooms[0]);
        need(
          next.stage === "response" &&
            next.offer.kind === "discard" &&
            next.offer.source === v.actor &&
            next.offer.face === faceOf(move.tile) &&
            next.river.length === v.river.length + 1 &&
            !next.river.at(-1).taken,
        );
      }
    } else {
      const result = await windowStep(table, rooms, match, rules);
      rooms = result.after;
      choices = result.choices;
      if (v.stage === "response") {
        stats.responses += choices.filter(Boolean).length;
        newWins = choices.flatMap((c, i) => (c?.locked.kind === "win" ? [i] : []));
        if (!newWins.length) pong = choices.findIndex((c) => c?.locked.kind === "pong");
      }
    }
    need(rooms[0].version === prior.version + 1);
    stats.wins += newWins.length;
    if (rooms[0].phase === "finished") {
      stage = "四席自然终局";
      need((v.stage === "response" || newWins.length) && pong < 0 && stats.discards > 0);
      const result = checkEnd(rooms, match, [...won, ...newWins], v.remaining);
      stage = "原房四席再开";
      const fresh = await table.ready(rooms);
      const next = opening(fresh, match.roomId);
      need(
        next.gameId !== match.gameId &&
          next.epoch === match.epoch + 1 &&
          fresh[0].version === rooms[0].version + 4,
      );
      return { ...stats, result, restarted: true };
    }
    const next = view(rooms[0]);
    need(next.version === v.version + 1);
    if (v.stage === "exchange") {
      need(next.stage === "declare" && [1, 2, 3].includes(next.direction) && next.missing === null);
      for (const [i, r] of rooms.entries()) {
        const { sent, received, hand } = view(r).mine;
        need(
          same(sent, choices[i].locked) &&
            received.length === 3 &&
            received.every((t) => hand.concealed.includes(t)) &&
            sent.every((t) => !hand.concealed.includes(t)),
        );
      }
    } else if (v.stage === "declare") {
      need(
        next.stage === "turn" &&
          next.actor === v.dealer &&
          same(
            next.missing,
            choices.map((c) => c.locked),
          ),
      );
    } else if (pong >= 0) {
      need(
        next.stage === "turn" &&
          next.actor === pong &&
          next.river.at(-1).taken &&
          next.melds[pong].length === v.melds[pong].length + 1 &&
          next.melds[pong].at(-1).kind === "pong",
      );
      stats.pongs++;
    }
    if (v.stage === "response" || newWins.length) {
      need(next.stage === "turn" && !newWins.includes(next.actor));
      need(next.remaining === v.remaining - (pong >= 0 ? 0 : 1));
    }
    const batches = newWins.length
      ? [
          ...v.batches,
          {
            kind: v.stage === "turn" ? "self" : "discard",
            wins: newWins.map((seat) => ({ seat })),
          },
        ]
      : v.batches;
    need(same(next.batches, batches), "公开胡牌批次");
  }
  throw Error("超过四川合法窗口上界");
}

export async function socketFinish(lab) {
  const { openMahjong } = await import("../free-v2-09a/socket-finish.mjs");
  const sockets = [];
  try {
    stage = "四席登录及邀请";
    const table = await openMahjong(lab, "m2", sockets);
    const stats = await playM2(table, lab.installed.m2);
    need(sockets.length === 4 && sockets.every((s) => s.connected));
    return stats;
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
      const { withFour } = await import("../free-v2-01/fixture-four.mjs");
      const stats = await withFour(socketFinish);
      console.log("M2 四端自然终局与原房再开通过", stats);
    } catch {
      console.error("M2 四端未通过，阶段", stage);
      process.exitCode = 1;
    }
  }
}

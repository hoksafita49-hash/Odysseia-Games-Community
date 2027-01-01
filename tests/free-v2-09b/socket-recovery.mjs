// NODE_ENV=test。只切换一次实例，首弃进入响应窗即停。所有比较都在隔离宿主内完成。
import { ok as need } from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual as same } from "node:util";
import { stable } from "./check-swap-recovery.mjs";

const seats = [0, 1, 2, 3];
const view = (r) => r.frame.view;
const hand = (r) => view(r).mine.hand.concealed;
let stage = "隔离装配";

// 各席独立取自己的同门三张，特意排除默认首张，避免把超时补选误当成恢复成功。
function swap(r, rules) {
  const own = hand(r),
    [first] = rules.defaultSwap(own);
  const tiles = rules.suits
    .map((s) => own.filter((t) => rules.suit(t) === s && t !== first))
    .find((group) => group.length >= 3);
  need(tiles);
  return { kind: "swap", tiles: tiles.slice(0, 3) };
}

function locked(before, after, value) {
  const expected = stable(before);
  expected.frame.view.mine = { ...view(before).mine, locked: value };
  need(same(stable(after), expected), "私锁改变了其他字段");
}

// 比对整份公开投影及各自私有区。房间版本可以因停启与在线状态改变，牌局窗号不能随之改变。
function checkWindow(rooms, first, n, phase, deadline, earliest) {
  need(rooms.length === 4);
  const base = stable(rooms[0]),
    v = view(base);
  need(
    base.phase === "playing" &&
      base.roomId === first.roomId &&
      base.gameId === first.gameId &&
      base.game === "m2" &&
      base.mode === "free" &&
      base.stateVersion === n &&
      base.epoch === base.frame.epoch &&
      base.frame.clock.deadline === deadline &&
      v.gameId === base.gameId &&
      v.stage === phase &&
      v.dealer === view(first).dealer &&
      v.remaining === 55 &&
      !v.batches.length &&
      v.melds.every((group) => !group.length),
  );
  const { mine, viewerSeat, seconds, ...common } = view(rooms[0]);
  need(
    same(
      Object.keys(common).sort(),
      "actor batches busy counts dealer direction gameId melds missing offer remaining river seats stage variant version".split(
        " ",
      ),
    ),
  );
  need(mine && viewerSeat === 0 && seconds > 0 && !v.busy && base.frame.game === "m2");
  for (const [i, r] of rooms.entries()) {
    const expected = structuredClone(base);
    expected.self = i;
    view(expected).viewerSeat = i;
    view(expected).mine = view(r).mine;
    need(
      same(stable(r), expected) &&
        r.frame.clock.now >= earliest &&
        r.members[i].online &&
        !r.members[i].ready &&
        hand(r).length === v.counts[i],
    );
  }
}

async function syncLocks(table, rooms) {
  const fresh = await Promise.all(table.clients.map((c) => c.send({ type: "sync" })));
  need(
    fresh.every((r, i) => same(stable(r), stable(rooms[i]))),
    "旁席获知私锁或本人锁已丢失",
  );
}

export async function recoverExchange({ lab, table, sockets, restartMahjong, act }) {
  const { sichuanRules: rules, faceOf } = lab.installed.m2;
  stage = "四席开局与初始手牌";
  const original = await table.ready(table.full);
  const first = original[0],
    dealer = view(first).dealer,
    j = (dealer + 1) % 4;
  const rows = lab.logs.get(table.roomId),
    start = rows.at(-1).event.at;
  const deadline = start + 20000;
  checkWindow(original, first, 1, "exchange", deadline, start);
  need(view(first).missing === null && view(first).direction === null && !view(first).river.length);
  const initial = original.map(hand);
  need(new Set(initial.flat()).size === 53);
  for (const [i, r] of original.entries()) {
    need(
      hand(r).length === (i === dealer ? 14 : 13) &&
        same(view(r).mine, { hand: { concealed: initial[i] }, passed: false, locked: null }),
    );
  }
  const swaps = original.map((r) => swap(r, rules));
  stage = "庄家私锁与停机前的旁席保密";
  const before = original.slice();
  const previous = await table.secretReceipt(dealer, act(before[dealer], swaps[dealer]));
  locked(before[dealer], previous.room, swaps[dealer].tiles);
  before[dealer] = previous.room;
  await syncLocks(table, before);

  stage = "换实例、四席重新授权与原号重读";
  const rooms = await restartMahjong({
    lab,
    table,
    sockets,
    before,
    previous,
    probe: { seat: j, action: swaps[j] },
  });
  checkWindow(rooms, first, 1, "exchange", deadline, previous.room.frame.clock.now);
  for (const [i, r] of rooms.entries()) {
    // 共用层已逐次校验停点、重启和上线。这里另外核实重入后不曾改动任何牌桌字段。
    need(
      r.epoch === before[i].epoch + 1 && same(view(stable(r)), view(stable(before[i]))),
      "原牌、原席或原窗锁不一致",
    );
  }
  stage = "同窗新号改选必须拒绝";
  const count = rows.length;
  const starts = table.clients.map((c) => c.pushes.length);
  const alternative = { kind: "swap", tiles: rules.defaultSwap(hand(rooms[dealer])) };
  await table.clients[dealer].send(
    { ...previous.command, actionId: randomUUID(), action: alternative },
    "BAD_COMMAND",
  );
  await syncLocks(table, rooms);
  need(rows.length === count);
  const baseVersion = rooms[0].version;
  stage = "余三席锁牌与原换牌窗截止";
  for (const i of seats) {
    if (i === dealer) continue;
    const r = await table.secret(i, act(rooms[i], swaps[i]));
    locked(rooms[i], r, swaps[i].tiles);
    rooms[i] = r;
  }
  await syncLocks(table, rooms);
  const declared = await table.broadcast(baseVersion + 1, 25000);
  checkWindow(declared, first, 2, "declare", deadline + 10000, deadline);
  const { direction } = view(declared[0]);
  need([1, 2, 3].includes(direction) && view(declared[0]).missing === null);
  stage = "按权威方向核换牌实体和定缺私锁";
  const exchanged = seats.map((i) => {
    const sent = swaps[i].tiles,
      received = swaps[(i + 4 - direction) % 4].tiles;
    const concealed = [...initial[i].filter((t) => !sent.includes(t)), ...received];
    const own = { hand: { concealed }, passed: false, sent, received };
    need(same(view(declared[i]).mine, { ...own, suits: [0, 1, 2], locked: null }));
    return own;
  });
  const missing = declared.map((r) => (rules.defaultMissing(hand(r)) + 1) % 3);
  for (const i of seats) {
    const action = { kind: "missing", suit: missing[i] };
    need(view(declared[i]).mine.suits.includes(action.suit));
    const r = await table.secret(i, act(declared[i], action));
    locked(declared[i], r, action.suit);
    declared[i] = r;
  }
  await syncLocks(table, declared);
  stage = "定缺揭晓与庄家第十四张";
  const turns = await table.broadcast(baseVersion + 2, 15000);
  checkWindow(turns, first, 3, "turn", deadline + 25000, deadline + 10000);
  need(view(turns[0]).actor === dealer && same(view(turns[0]).missing, missing));
  // 庄家换出起手摸张时，换入组三张中的末张承接摸牌标记。
  const firstDraw = initial[dealer].at(-1);
  const drawnTile = exchanged[dealer].sent.includes(firstDraw)
    ? exchanged[dealer].received.at(-1)
    : firstDraw;
  for (const [i, r] of turns.entries()) {
    const { actions, drawn, ...mine } = view(r).mine;
    need(same(mine, exchanged[i]) && drawn === (i === dealer ? drawnTile : null));
    need(i === dealer ? actions.length > 0 : !actions.length);
  }
  stage = "首弃与六秒响应窗";
  const source = turns[dealer],
    move = view(source).mine.actions.find((a) => a.kind === "discard");
  need(move && hand(source).includes(move.tile));
  const after = await table.submit(dealer, act(source, move));
  const at = rows.at(-1).event.at;
  checkWindow(after, first, 4, "response", at + 6000, at);
  const v = view(after[0]),
    face = faceOf(move.tile);
  need(
    at >= deadline + 10000 &&
      at < deadline + 25000 &&
      after[0].version === baseVersion + 3 &&
      same(v.missing, missing) &&
      v.direction === direction &&
      same(v.river, [{ seat: dealer, face, taken: false }]) &&
      same(v.offer, { kind: "discard", source: dealer, face }),
  );
  for (const [i, r] of after.entries()) {
    const { responses, locked: lock, ...mine } = view(r).mine;
    const expected = structuredClone(exchanged[i]);
    if (i === dealer) expected.hand.concealed = hand(source).filter((t) => t !== move.tile);
    need(
      same(mine, expected) &&
        lock === null &&
        (!responses.length ||
          (i !== dealer &&
            responses.some((c) => c.kind === "pass") &&
            responses.some((c) => c.kind !== "pass"))),
    );
  }
  await syncLocks(table, after);
  // 全席收到换牌揭晓、定缺揭晓和首弃。私锁仅各自一笔定缺，未锁席另加一笔换牌。
  need(table.clients.every((c, i) => c.pushes.length - starts[i] === (i === dealer ? 4 : 5)));
  const history = rows.slice(count).map((r) => r.event);
  need(
    history.map((e) => e.kind).join(" ") === "act act act boundary act act act act boundary act",
  );
  need(history[3].at === deadline && history[8].at === deadline + 10000);
  need(history.every((e, i) => e.gameId === first.gameId && e.seq === i + 3));
  return { version: after[0].stateVersion, locks: 8, discards: v.river.length };
}

export async function socketRecovery(lab) {
  const { openMahjong, act } = await import("../free-v2-09a/socket-finish.mjs");
  const { restartMahjong } = await import("../free-v2-09a/socket-recovery.mjs");
  const sockets = [];
  try {
    stage = "四席独立登录与邀请";
    const table = await openMahjong(lab, "m2", sockets);
    const result = await recoverExchange({ lab, table, sockets, restartMahjong, act });
    need(
      sockets.length === 8 &&
        sockets.slice(0, 4).every((s) => !s.connected) &&
        table.clients.every((c, i) => c.socket === sockets[i + 4] && c.socket.connected),
    );
    return result;
  } finally {
    for (const socket of sockets) socket.disconnect();
  }
}

if (import.meta.main) {
  try {
    need(process.env.NODE_ENV === "test" && process.argv.length === 2);
    const { withFour } = await import("../free-v2-01/fixture-four.mjs");
    const result = await withFour(socketRecovery, { restartable: true });
    console.log("四川麻将私锁停启、续换、定缺与首弃通过", result);
  } catch {
    console.error("四川麻将实例切换未通过", stage);
    process.exitCode = 1;
  }
}

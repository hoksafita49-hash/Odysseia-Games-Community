// 同一实例、同一合成会话的在线接管。停服重建和断线重连由原用例分别覆盖。
import { ok as need } from "node:assert/strict";
import { isDeepStrictEqual as same } from "node:util";
import { stable } from "./check-swap-recovery.mjs";

const seats = [0, 1, 2, 3];
const view = (r) => r.frame.view;
const hand = (r) => view(r).mine.hand.concealed;
let stage = "隔离装配";

function sameWindow(before, after, lock) {
  const expected = stable(before);
  if (lock !== undefined) expected.frame.view.mine = { ...view(before).mine, locked: lock };
  need(
    after.frame.clock.now >= before.frame.clock.now && same(stable(after), expected),
    "原席、手牌、私锁、公开版或截止变化",
  );
}

// 同步回执充当收包屏障。既比较本人完整投影，也检查其余三席没有额外广播。
async function verify(table, rooms, counts) {
  const fresh = await Promise.all(table.clients.map((c) => c.send({ type: "sync" })));
  for (const i of seats) {
    sameWindow(rooms[i], fresh[i]);
    need(table.clients[i].pushes.length === counts[i]);
  }
}

export async function checkTakeover({ lab, table, sockets, act, takeoverMahjong }) {
  stage = "开局与非默认换牌";
  const rules = lab.installed.m2.sichuanRules;
  const before = await table.ready(table.full);
  const rows = lab.logs.get(table.roomId),
    start = rows.length,
    deadline = rows.at(-1).event.at + 20000;
  const { gameId, version } = before[0],
    seat = (view(before[0]).dealer + 1) % 4;
  const owner = rows.at(-1).members.find((m) => m.seat === seat).id;
  const sent = before.map((r, i) => {
    const v = view(r),
      own = hand(r);
    need(
      r.self === i &&
        v.viewerSeat === i &&
        r.game === "m2" &&
        r.stateVersion === 1 &&
        r.version === version &&
        r.gameId === gameId &&
        r.frame.clock.deadline === deadline &&
        v.stage === "exchange" &&
        v.direction === null &&
        v.missing === null &&
        v.mine.locked === null &&
        !("sent" in v.mine) &&
        !("received" in v.mine),
    );
    const fallback = rules.defaultSwap(own);
    if (i !== seat) return own.filter((t) => fallback.includes(t));
    // 13 张排除默认首张后仍必有一门至少三张，确保丢锁后默认补选一定与原选不同。
    const group = rules.suits
      .map((s) => own.filter((t) => t !== fallback[0] && rules.suit(t) === s))
      .find((g) => g.length >= 3);
    need(group);
    return group.slice(0, 3);
  });
  const swap = (i) => ({ kind: "swap", tiles: sent[i] });
  const initial = table.clients.map((c) => c.pushes.length);
  const previous = await table.secretReceipt(seat, act(before[seat], swap(seat)));
  sameWindow(before[seat], previous.room, sent[seat]);
  before[seat] = previous.room;
  initial[seat]++;
  await verify(table, before, initial);

  stage = "原端在线、默认拒绝、显式接管与旧端退场";
  const { rooms, checkRetired } = await takeoverMahjong({ lab, table, sockets, before, previous });
  checkRetired();
  need(rows.length === start + 1);
  for (const i of seats) sameWindow(before[i], rooms[i]);

  stage = "旁席续锁与原截止统一揭晓";
  const counts = table.clients.map((c) => c.pushes.length);
  for (const i of seats) {
    if (i === seat) continue;
    const r = await table.secret(i, act(rooms[i], swap(i)));
    sameWindow(rooms[i], r, sent[i]);
    rooms[i] = r;
    counts[i]++;
  }
  await verify(table, rooms, counts);
  const declared = await table.broadcast(version + 1, 25000);
  const { direction } = view(declared[0]);
  need([1, 2, 3].includes(direction));
  for (const [i, r] of declared.entries()) {
    const expected = stable(before[i]);
    const received = sent[(i + 4 - direction) % 4];
    const concealed = [...hand(before[i]).filter((t) => !sent[i].includes(t)), ...received];
    expected.version++;
    expected.stateVersion = 2;
    expected.frame.clock = { version: 2, now: 0, deadline: deadline + 10000 };
    Object.assign(view(expected), {
      version: 2,
      stage: "declare",
      direction,
      mine: {
        hand: { concealed },
        sent: sent[i],
        received,
        passed: false,
        suits: [0, 1, 2],
        locked: null,
      },
    });
    need(
      r.frame.clock.now >= deadline && same(stable(r), expected),
      "换入换出、私有记录或定缺窗不符",
    );
    counts[i]++;
  }
  checkRetired();

  stage = "接管端确认缺万，旁席仍不可见";
  const current = declared[seat];
  const confirmed = await table.secret(seat, act(current, { kind: "missing", suit: 0 }));
  sameWindow(current, confirmed, 0);
  declared[seat] = confirmed;
  counts[seat]++;
  await verify(table, declared, counts);
  checkRetired();
  const history = rows.slice(start);
  need(history.map((r) => r.event.kind).join(" ") === "act act act act boundary act");
  need(history.every(({ event }, i) => event.gameId === gameId && event.seq === i + 2));
  need(
    history[4].event.at === deadline &&
      history[5].event.at >= deadline &&
      history[5].event.at < deadline + 10000,
  );
  need(
    [0, 5].every((i) => history[i].receipts.length === 1 && history[i].receipts[0].owner === owner),
  );
  return { version: confirmed.stateVersion, swaps: 4, missing: 0 };
}

export async function socketTakeover(lab) {
  const { openMahjong, act } = await import("../free-v2-09a/socket-finish.mjs");
  const { takeoverMahjong } = await import("../free-v2-09a/socket-takeover.mjs");
  const sockets = [];
  try {
    stage = "四席独立登录与邀请";
    const table = await openMahjong(lab, "m2", sockets);
    return await checkTakeover({ lab, table, sockets, act, takeoverMahjong });
  } finally {
    for (const socket of sockets) socket.disconnect();
  }
}

if (import.meta.main) {
  try {
    need(process.env.NODE_ENV === "test" && process.argv.length === 2);
    const { withFour } = await import("../free-v2-01/fixture-four.mjs");
    const result = await withFour(socketTakeover);
    console.log("四川麻将在线接管、换牌私锁与新端定缺通过", result);
  } catch {
    console.error("四川麻将在线接管未通过", stage);
    process.exitCode = 1;
  }
}

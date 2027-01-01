import { expect, it } from "vitest";
import { compareTable, gameView, replyView, roomView } from "./projection.mjs";

const seats = [0, 1, 2, 3];
function sample() {
  return seats.map((i) => ({
    round: 1,
    target: 8,
    actor: 0,
    players: seats.map((seat) => ({ seat, count: 5, risk: 10, active: true })),
    last: null,
    reveal: null,
    hand: [7, 8, 9, 7, 9].map((rank, index) => ({ rank, id: `卡${i}号${index}` })),
    legal: i === 0 ? ["play"] : [],
  }));
}
function room() {
  return {
    roomId: "房间",
    version: 3,
    readyEpoch: 4,
    host: 0,
    self: 1,
    members: seats.map((seat) => ({
      seat,
      displayName: "同名玩家",
      ready: true,
      online: true,
      reconnectUntil: null,
    })),
    phase: "playing",
    locator: null,
    turnMs: 20000,
    serverTime: 10,
    deadline: 20010,
    gameId: "对局",
    stateVersion: 1,
    eventSeq: 1,
    game: sample()[1],
    result: null,
  };
}
it("四份独立手牌与合法公开快照", () => {
  const table = sample();
  compareTable(table);
  gameView({ ...table[0], hand: [], legal: [] }, null);
  roomView(room(), 1);
  replyView({ ok: true, room: room() }, 1);
  for (const readyEpoch of [0, -1, null, 1.5, undefined])
    expect(() => roomView({ ...room(), readyEpoch }, 1)).toThrow();
  replyView({ ok: false, code: "STALE" }, 1);
});
for (const [name, change] of [
  [
    "跨席同一实体",
    (t) => {
      t[1].hand[0] = t[0].hand[0];
    },
  ],
  [
    "额外牌堆",
    (t) => {
      t[2].deck = [];
    },
  ],
  [
    "淘汰者收牌",
    (t) => {
      for (const v of t) v.players[2].active = false;
    },
  ],
  [
    "额外万能",
    (t) => {
      for (const v of t) v.hand[0].rank = "wild";
    },
  ],
  [
    "非行动席可操作",
    (t) => {
      t[2].legal = ["challenge"];
    },
  ],
  [
    "局内其他人的事件",
    (t) => {
      t[1].last = { seat: 0, count: 3, cards: [8, 7, 9] };
    },
  ],
  [
    "不同公开声明",
    (t) => {
      t[3].last = { seat: 0, count: 1 };
    },
  ],
]) {
  it(`拒绝${name}`, () => {
    const table = sample();
    change(table);
    expect(() => compareTable(table)).toThrow();
  });
}
it("禁止原始事件、快照、错误附带手牌及向其他席发送定位", () => {
  for (const field of ["events", "snapshot", "random", "state", "wallet", "auth", "raw"]) {
    expect(() => replyView({ ok: true, room: { ...room(), [field]: [] } }, 1)).toThrow();
  }
  expect(() => replyView({ ok: false, code: "STALE", hand: [] }, 1)).toThrow();
  expect(() => roomView({ ...room(), locator: "泄漏" }, 1)).toThrow();
});

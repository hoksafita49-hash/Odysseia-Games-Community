import { expect, test } from "vitest";
import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { partyTableKey } from "../src/free-room.js";
import PartyTable from "../src/party/PartyTable.vue";
import WatchTable from "../src/WatchTable.vue";
import { isWatchPacket, type WatchPacket, watchTable } from "../src/watch-table.js";

const clock = { now: 1000, deadline: 9000 };
function packet(game: string, view: unknown, finished = false) {
  return {
    game,
    self: null,
    phase: finished ? "finished" : "playing",
    frame: { game, view, clock: finished ? { now: 9000, deadline: null } : clock },
  };
}
function html(value: unknown, epoch = 1, version = 0) {
  const app = createSSRApp({
    render: () => h(WatchTable, { packet: value as WatchPacket, epoch, version }),
  });
  app.provide(partyTableKey, PartyTable);
  return renderToString(app);
}

const board = Array.from({ length: 90 }, (_, i) =>
  i === 4 || i === 85 ? { kind: "K", color: i === 4 ? "red" : "black" } : null,
);
const chess = {
  red: 1,
  turn: "black",
  check: false,
  clocks: { red: 12000, black: 8000 },
  seconds: 8,
  board,
  line: [{ from: "h2", to: "e2" }],
  ruling: null,
  result: null,
};
const poker = {
  phase: "call",
  actor: 1,
  landlord: null,
  seconds: 8,
  bottom: null,
  counts: [17, 17, 17],
  table: null,
  multipliers: [],
  self: null,
  played: [],
};
const doubled = {
  ...poker,
  phase: "double",
  actor: null,
  landlord: 1,
  bottom: [8, 13, 42],
  counts: [17, 20, 17],
  multipliers: [0, 2].map((farmer) => ({ farmer, raw: 1, capped: 1 })),
};
const standard = {
  variant: "大众麻将",
  stage: "response",
  actor: null,
  dealer: 0,
  seconds: 8,
  remaining: 83,
  counts: [13, 13, 13, 13],
  river: [{ seat: 0, face: 1, takenBy: null }],
  melds: [[], [], [], []],
  offer: { kind: "discard", source: 0, face: 1 },
  result: null,
  mine: null,
};
const sichuan = {
  variant: "四川麻将",
  stage: "exchange",
  actor: null,
  dealer: 2,
  seconds: 8,
  remaining: 55,
  counts: [13, 13, 14, 13],
  river: [],
  melds: [[], [], [], []],
  offer: null,
  missing: null,
  direction: null,
  batches: [],
  mine: null,
};
const fuse = {
  ruleVersion: "fuse-round-1",
  phase: "act",
  stage: "turn",
  actor: 4,
  deadline: clock.deadline,
  direction: 1,
  remaining: 17,
  bombs: 4,
  self: null,
  players: [0, 1, 2, 3, 4].map((seat) => ({ seat, count: 8, out: null, offline: false })),
  turn: { seat: 4, kind: "normal", extraBySeat: [0, 0, 0, 0, 0] },
};
const game = {
  phase: "play",
  round: 2,
  target: "star",
  actor: 3,
  players: [0, 1, 2, 3].map((seat) => ({
    seat,
    active: true,
    count: seat === 0 ? 3 : 5,
    remainingFuses: 3,
  })),
  last: { seat: 0, count: 2 },
  reveal: null,
};
const fog = { self: null, ruleVersion: "fog-harbor-draft-2", clock, game, result: null };
const reveal = {
  round: 2,
  target: "star",
  seat: 0,
  challenger: 3,
  cards: ["wild", "sun"],
  penalized: 0,
  eliminated: null,
};
const cut = { ...game, phase: "cut", actor: 0, last: null, reveal };

test("六桌以空席接入原画和公开时钟，零序首帧可看，不生成玩家身份和决策入口", async () => {
  for (const [key, view, scene] of [
    ["x1", chess, "xv-board"],
    ["d1", poker, "dv-frame"],
    ["m1", standard, "mj-rack"],
    ["m2", sichuan, "m-sichuan"],
    ["fuse", fuse, "fw-gauge"],
    ["fog", fog, "fh-window"],
  ] as const) {
    const raw = packet(key, view);
    const before = structuredClone(raw);
    expect(isWatchPacket(raw)).toBe(true);
    const result = watchTable(raw, 9, 0);
    expect(result?.frame.epoch).toBe(9);
    expect(result?.frame.clock).toMatchObject(clock);
    expect(result?.frame.view).not.toHaveProperty("viewerSeat");
    expect(result?.frame).not.toHaveProperty("allowed");
    const page = await html(raw);
    expect(page).toContain(scene);
    expect(page).toContain("只读观战");
    expect(page).toContain("inert");
    expect(page).not.toMatch(/本人手牌|我的手牌|本手操作|确认剪断|确认给牌|秘密放回位置|申请悔棋/);
    expect(raw).toEqual(before);
    for (const bad of [
      { ...raw, self: 0 },
      { ...raw, roomId: "私密值" },
      { ...raw, phase: "finished" },
      { ...raw, frame: { ...raw.frame, game: "旧桌" } },
      { ...raw, frame: { ...raw.frame, clock: { ...clock, version: 3 } } },
      packet(key, { ...view, viewerSeat: 0 }),
      packet(key, { ...view, gameId: "旧局" }),
      packet(key, { ...view, stateVersion: 7 }),
    ]) {
      expect(isWatchPacket(bad)).toBe(false);
      expect(watchTable(bad, 1, 1)).toBeNull();
    }
  }
});

test("雾港先只见主题声明与牌背，质疑后才可见翻牌和受罚席，不生成剪线选项", async () => {
  const first = await html(packet("fog", fog));
  expect(first).toContain("fh-claim");
  expect(first).toContain("2 张星星");
  expect(first).not.toContain("fh-reveal");
  const shown = packet("fog", { ...fog, game: cut });
  const page = await html(shown);
  expect(page).toContain("fh-reveal");
  expect(page).toContain("魔术师");
  expect(page).toContain("1 号位正在选线");
  expect(page).not.toMatch(/fh-options|确认剪断|fh-wire-cut/);
  for (const extra of [
    { ownFuses: [1, 2] },
    { hand: [] },
    { legal: [] },
    { reveal: { ...reveal, wire: 1 } },
    { reveal: { ...reveal, cards: ["私密值"] } },
    { reveal: { ...reveal, round: 1 } },
    { last: game.last },
  ]) {
    expect(isWatchPacket(packet("fog", { ...fog, game: { ...cut, ...extra } }))).toBe(false);
  }
  const wrong = packet("fog", { ...fog, game: { ...game, reveal } });
  expect(await html(wrong)).not.toMatch(/fh-window|fh-reveal|魔术师/);
});

test("四桌拒绝私窗、暗牌以及公开字段内夹带的对象", () => {
  for (const bad of [
    packet("x1", { ...chess, pending: null }),
    packet("x1", { ...chess, legal: [] }),
    packet("x1", { ...chess, board: [{ kind: "K", color: "red", id: 5 }, ...board.slice(1)] }),
    packet("x1", { ...chess, line: [{ from: "h2", to: "e2", note: "私密值" }] }),
    packet("d1", { ...poker, self: { seat: 1, hand: [] } }),
    packet("d1", { ...poker, bottom: [1, 2, 3] }),
    packet("d1", { ...poker, played: [11] }),
    packet("m1", { ...standard, mine: { locked: "pass" } }),
    packet("m1", { ...standard, river: [{ ...standard.river[0], tile: 4 }] }),
    packet("m1", { ...standard, melds: [[{ kind: "concealedKong", faces: [0] }], [], [], []] }),
    packet("m2", { ...sichuan, missing: [0, 1, 2, 2] }),
    packet("m2", { ...sichuan, direction: 1 }),
    packet("m2", { ...sichuan, batches: [{ kind: "self", wins: [{ seat: 2, actions: [] }] }] }),
    packet("m2", { ...sichuan, counts: new Array(4) }),
  ]) {
    expect(isWatchPacket(bad)).toBe(false);
  }
});

test("炸弹猫只接公开阶段，拆除与放回看不到位置、动作、探雷和私有时钟", async () => {
  for (const stage of ["defuse", "reinsert"]) {
    const page = await html(packet("fuse", { ...fuse, stage, bombs: 3 }));
    expect(page).toContain("仅查看公开牌桌");
    expect(page).not.toMatch(/fw-insertion|fw-actions|秘密放回位置/);
  }
  for (const extra of [
    { stage: "request-target" },
    { stage: "give" },
    { self: { seat: 1 } },
    { deadline: 10000 },
    { baseVersion: null },
    { prediction: { depth: 1 } },
    { turn: { ...fuse.turn, target: 1 } },
    { players: fuse.players.map((p) => ({ ...p, hand: [] })) },
  ]) {
    expect(isWatchPacket(packet("fuse", { ...fuse, ...extra }))).toBe(false);
  }
});

test("观战只展示已公开的斗地主动作，保留上一手及过牌席位，不提前亮倍数", async () => {
  const publicTurn = {
    ...doubled,
    phase: "play",
    actor: 0,
    counts: [17, 19, 17],
    table: { seat: 1, cards: [8] },
    played: [8],
    seatActions: ["double", null, "pass"],
  };
  expect(isWatchPacket(packet("d1", publicTurn))).toBe(true);
  const content = await html(packet("d1", publicTurn));
  const summary = /<p\b[^>]*class="watch-description"[^>]*>([^<]*)<\/p>/.exec(content)?.[1];
  expect(summary).toContain("1 号位加倍，3 号位不要，2 号位打出 5");
  expect(content).toContain("不要");
  expect(
    isWatchPacket(packet("d1", { ...doubled, seatActions: ["noCall", "call", "noRob"] })),
  ).toBe(true);
  for (const seatActions of [
    [null, "double", null],
    [null, null, "pass"],
    ["call"],
    ["手牌", null, null],
  ]) {
    expect(isWatchPacket(packet("d1", { ...doubled, seatActions }))).toBe(false);
  }
});

test("终局切换和复核不造时钟，非法代次、序号与输入直接撤下桌面", async () => {
  const result = { winner: 1, reason: "resign" };
  const done = packet("x1", { ...chess, result, seconds: null }, true);
  expect(await html(done)).toContain("红方胜");
  expect(isWatchPacket(packet("x1", { ...chess, result }))).toBe(false);
  const review = { ...done, phase: "playing", game: "d1" };
  // 只有已亮底的加倍窗内分批离席才可能转入复核。
  const view = { ...doubled, phase: "review", seconds: null };
  expect(isWatchPacket({ ...review, frame: { ...done.frame, game: "d1", view } })).toBe(true);
  expect(isWatchPacket(packet("d1", doubled))).toBe(true);
  const played = {
    ...doubled,
    phase: "play",
    actor: 2,
    counts: [17, 19, 17],
    table: { seat: 1, cards: [8] },
    played: [8],
  };
  expect(isWatchPacket(packet("d1", played))).toBe(true);
  expect(isWatchPacket(packet("d1", { ...played, played: [9] }))).toBe(false);
  expect(isWatchPacket(packet("d1", { ...played, played: [9, 8] }))).toBe(false);
  for (const bad of [undefined, null, [], {}, { ...done, frame: null }]) {
    expect(isWatchPacket(bad)).toBe(false);
  }
  for (const invalid of [-1, 0.25, Number.NaN, Infinity]) {
    expect(watchTable(done, invalid, 0)).toBeNull();
    expect(await html(done, 1, invalid)).not.toContain("xv-board");
  }
});

test("两种麻将只接受各自的公示牌河、杠和胡牌批次，开局中止可没有换牌方向", async () => {
  const turn = {
    ...sichuan,
    stage: "turn",
    actor: 1,
    direction: 1,
    missing: [0, 2, 1, 2],
    river: [{ seat: 2, face: 7, taken: false }],
    batches: [{ kind: "discard", wins: [{ seat: 0 }, { seat: 3 }] }],
  };
  const page = await html(packet("m2", turn));
  expect(page).toContain("第 1 批胡");
  expect(page).not.toMatch(/换牌记录|我的手牌/);
  expect(isWatchPacket(packet("m2", { ...turn, river: standard.river }))).toBe(false);
  expect(
    isWatchPacket(
      packet("m2", { ...turn, batches: [{ kind: "self", wins: [{ seat: 0, id: 2 }] }] }),
    ),
  ).toBe(false);
  const early = { ...sichuan, stage: "end", seconds: null };
  expect(isWatchPacket(packet("m2", early, true))).toBe(true);
  const end = {
    ...standard,
    stage: "end",
    seconds: null,
    offer: null,
    result: { winners: [1, 2] },
    melds: [[{ kind: "concealedKong" }], [{ kind: "pong", faces: [8, 8, 8] }], [], []],
  };
  const standardPage = await html(packet("m1", end, true));
  expect(standardPage).toContain("暗杠");
  expect(standardPage).toContain("一炮双响");
  expect(isWatchPacket(packet("m1", { ...end, result: { winners: [1, 1] } }, true))).toBe(false);
});

test("工坊二至五席、同窗校时、无胜者和雾港无翻牌终局保持公开只读", async () => {
  for (const size of [2, 3, 4, 5]) {
    const current = {
      ...fuse,
      actor: 0,
      bombs: size - 1,
      players: fuse.players.slice(0, size),
      turn: { ...fuse.turn, seat: 0, extraBySeat: fuse.turn.extraBySeat.slice(0, size) },
    };
    const first = packet("fuse", current);
    const second = { ...first, frame: { ...first.frame, clock: { ...clock, now: 3000 } } };
    expect(watchTable(first, 3, 2)?.frame.clock).toEqual({ ...clock, version: 3 });
    expect(watchTable(second, 3, 2)?.frame.clock).toEqual({
      now: 3000,
      deadline: 9000,
      version: 3,
    });
  }
  const { turn: _turn, ...rest } = fuse;
  const end = {
    ...rest,
    phase: "end",
    stage: "end",
    actor: null,
    deadline: null,
    bombs: 0,
    players: fuse.players.map((p) => ({ ...p, count: 0, out: "exit" })),
  };
  expect(await html(packet("fuse", end, true))).toContain("本局无胜者");
  const finished = {
    ...fog,
    clock: null,
    result: { winner: 2, reason: "last" },
    game: {
      ...game,
      phase: "finished",
      actor: null,
      last: null,
      players: game.players.map((p) => (p.seat === 2 ? p : { ...p, active: false, count: 0 })),
    },
  };
  const page = await html(packet("fog", finished, true));
  expect(page).toContain("3 号位获胜");
  expect(page).not.toMatch(/fh-claim|fh-reveal|确认剪断/);
});

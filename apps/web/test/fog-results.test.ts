import { expect, test } from "vitest";
import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import FogTable from "../src/fog-harbor/FogTable.vue";
import { intent, receiver } from "../src/fog-harbor/projection.js";
import { type FogDelivery, fogTable } from "../src/fog-harbor/table.js";

const audience = { epoch: 1, roomId: "合成房", gameId: "合成局", seat: null };
const seats = [0, 1, 2, 3] as const;
const reveal = {
  round: 1,
  target: "sun",
  seat: 0,
  challenger: 3,
  cards: ["moon"],
  penalized: 0,
  eliminated: false,
} as const;
const room = {
  roomId: audience.roomId,
  gameId: audience.gameId,
  ruleVersion: "fog-harbor-draft-2",
  clock: { now: 50, deadline: 30050 },
  stateVersion: 5,
  self: null,
  game: {
    phase: "play",
    round: 2,
    actor: 3,
    target: "star",
    players: seats.map((seat) => ({
      seat,
      active: seat !== 0,
      count: seat === 0 ? 0 : 5,
      remainingFuses: seat === 0 ? 2 : 3,
    })),
    hand: [],
    legal: [],
    last: null,
    reveal,
  },
  result: null,
} as const;
const sync = (frame: FogDelivery["room"]) => fogTable().sync(audience, { epoch: 1, room: frame });

test("旁席离开不打断本人跟牌选择，旧按钮失效，只能按新版本和原截止提交", () => {
  const a = { ...audience, seat: 3 } as const;
  const accept = receiver();
  const table = fogTable();
  const hand = Array.from({ length: 5 }, (_, i) => ({
    id: `fog-1-${15 + i}`,
    rank: "star" as const,
  }));
  const selected = { type: "play", cardIds: hand.slice(0, 2).map((c) => c.id) } as const;
  function frame(version: number, deadline = 30001, epoch = 1) {
    const game = {
      ...room.game,
      round: 1,
      target: "sun",
      reveal: null,
      last: { seat: 0, count: 1 },
      players: seats.map((seat) => ({
        seat,
        active: seat !== 2 || version === 2,
        count: seat === 0 ? 4 : seat === 2 && version > 2 ? 0 : 5,
        remainingFuses: 3,
      })),
      hand,
      legal: ["play", "challenge"],
      ownFuses: [1, 2, 3],
    } as const;
    const who = { ...a, epoch };
    const f = table.sync(who, {
      epoch,
      room: { ...room, game, stateVersion: version, self: 3, clock: { now: 1, deadline } },
    });
    const received = accept(who, f, version);
    if (!received) throw Error("跟牌帧无效");
    return received;
  }
  const before = frame(2);
  const next = frame(3);
  expect(next.sameWindow).toBe(true);
  expect(next.end).toBe(before.end);
  expect(intent(next, before.key, selected, 10)).toBeNull();
  expect(intent(next, next.key, selected, 10)).toMatchObject({
    expectedVersion: 3,
    action: selected,
  });
  expect(intent(next, next.key, selected, 30002)).toBeNull();
  expect(frame(4, 90001).sameWindow).toBe(false);
  expect(frame(4, 90001, 2).sameWindow).toBe(false);
});

test("淘汰席换端和公开观战只显示余线数，不虚构已剪线位", async () => {
  for (const seat of [0, null] as const) {
    const delivery = { epoch: 2, room: { ...room, self: seat } };
    const html = await renderToString(
      createSSRApp(() => h(FogTable, { audience: { ...audience, epoch: 2, seat }, delivery })),
    );
    expect(html).toContain('aria-label="剩余 2 根引线"');
    expect(html).toContain(">余 2</text>");
    expect(html.includes("fh-wire-cut")).toBe(false);
    if (seat === 0) expect(html).toContain("已出局 · 观战中");
  }
});

test.each([
  { round: 1, remainingFuses: 3, stateVersion: 4 },
  { round: 2, remainingFuses: 2, stateVersion: 7 },
])(
  "待剪时对手离开，胜者还有 $remainingFuses 根线，公开终帧不推断剪中了安全线",
  async ({ round, remainingFuses, stateVersion }) => {
    // 若曾在上轮剪过安全线，单看终帧也不能把少掉的线归给本轮。
    const players = seats.map((seat) => ({
      seat,
      active: seat === 0,
      count: seat === 0 ? 4 : 0,
      remainingFuses: seat === 0 ? remainingFuses : 3,
    }));
    const end: FogDelivery["room"] = {
      ...room,
      stateVersion,
      clock: null,
      result: { reason: "last", winner: 0 },
      game: {
        ...room.game,
        phase: "finished",
        actor: null,
        round,
        target: reveal.target,
        reveal: { ...reveal, round },
        players,
      },
    };
    const html = await renderToString(
      createSSRApp(() => h(FogTable, { audience, delivery: { epoch: 1, room: end } })),
    );
    expect(html).toContain("4 号位质疑1 号位 · 1 号位获胜");
    expect(html).not.toMatch(/安全|剪断|fh-paint|fh-splashed/);
  },
);

test("安全剪线者在新轮首手前离席或超时，仍显示上轮安全，危险线出局不可复活", () => {
  const frame = sync(room);
  expect(frame?.players[0]?.active).toBe(false);
  expect(frame?.reveal?.outcome?.eliminated).toBe(false);
  const players = room.game.players.map((p) => ({ ...p, active: true, count: 5 }));
  const game = { ...room.game, players, reveal: { ...reveal, eliminated: true } };
  expect(sync({ ...room, game })).toBeNull();
  expect(sync({ ...room, game: { ...room.game, reveal: { ...reveal, round: 2 } } })).toBeNull();
});

test("同批清空全部席位且明确终局才显示无胜者", () => {
  const players = room.game.players.map((p) => ({ ...p, active: false, count: 0 }));
  const result = { reason: "all-left", winner: null } as const;
  const game = { ...room.game, phase: "finished", actor: null, reveal: null, players } as const;
  const end = { ...room, clock: null, game, result };
  expect(sync(end)?.winner).toBeNull();
  expect(sync({ ...end, result: null })).toBeNull();
  expect(sync({ ...room, result })).toBeNull();
  expect(sync({ ...end, game: { ...game, players: room.game.players } })).toBeNull();
  // 剪断安全线的同时退出，翻牌记录只描述剪线，最终名次仍由在场名单决定。
  const final = { ...game, reveal, round: reveal.round, target: reveal.target };
  const resolved = sync({ ...end, game: final });
  expect(resolved?.reveal?.outcome?.eliminated).toBe(false);
  expect(resolved?.winner).toBeNull();
  const live = players.map((p) => (p.seat === 3 ? { ...p, active: true, count: 1 } : p));
  const last = {
    ...end,
    result: { reason: "last", winner: 3 },
    game: { ...final, players: live },
  } as const;
  expect(sync(last)?.winner).toBe(3);
  for (const remainingFuses of [0, 3]) {
    const inconsistent = live.map((p) => (p.seat === 0 ? { ...p, remainingFuses } : p));
    expect(sync({ ...last, game: { ...final, players: inconsistent } })).toBeNull();
  }
});

test("补入旧胜席有席号但无旧手牌，只接收已结束的公开结果", () => {
  const players = room.game.players.map((p) => ({
    ...p,
    active: p.seat === 0,
    count: p.seat === 0 ? 4 : 0,
  }));
  const game = { ...room.game, phase: "finished", actor: null, reveal: null, players } as const;
  const delivery = {
    epoch: 1,
    room: { ...room, game, clock: null, self: 0, result: { reason: "last", winner: 0 } },
  } as const;
  const frame = fogTable().sync({ ...audience, seat: 0 }, delivery);
  expect(frame?.winner).toBe(0);
  expect(frame?.mine).toBeNull();
});

test("剪红后本人出牌仍见原线号，受罚时黄蓝分别提交相对槽 1 和 2，旁观无编号", () => {
  const players = room.game.players.map((p) => ({ ...p, active: true }));
  const game = {
    ...room.game,
    phase: "cut",
    target: "sun",
    actor: 0,
    players,
    reveal: { ...reveal, round: 2, eliminated: null },
    legal: ["cut"],
  } as const;
  const me = { ...audience, seat: 0 } as const;
  const ownFuses = [2, 3] as const;
  const packet = { epoch: 1, room: { ...room, self: 0, game: { ...game, ownFuses } } } as const;
  const read = (view: FogDelivery["room"]["game"]) =>
    fogTable().sync(me, { epoch: 1, room: { ...packet.room, game: view } });
  const playing = read({ ...room.game, players, ownFuses });
  expect(playing?.players[0]?.cut).toEqual([0]);
  expect(playing?.mine?.choices).toEqual([]);
  expect(read(game)).toBeNull();
  expect(read({ ...game, ownFuses: [2, 2] })).toBeNull();
  expect(read({ ...game, ownFuses: [2] })).toBeNull();
  const table = fogTable();
  expect(table.sync(me, packet)?.mine?.choices).toEqual([1, 2]);
  const command = {
    ...me,
    expectedVersion: room.stateVersion,
    action: { type: "cut", wire: 2 },
  } as const;
  const id = "00000000-0000-4000-8000-000000000001";
  expect(table.act({ ...command, action: { type: "cut", wire: 0 } }, id)).toBeNull();
  expect(table.act({ ...command, action: { type: "cut", wire: 1 } }, id)?.action).toEqual({
    type: "cut",
    slot: 1,
  });
  expect(table.act(command, id)?.action).toEqual({ type: "cut", slot: 2 });
  expect(sync({ ...room, game: { ...game, legal: [], ownFuses } })).toBeNull();
  expect(sync({ ...room, game: { ...game, legal: [] } })?.mine).toBeNull();
});

import type { Socket } from "socket.io-client";
import { expect, it, vi } from "vitest";
import { shallowRef } from "vue";
import { clubSocial } from "../src/club-social.js";
import type { FreeRoom } from "../src/free-room.js";

// 机密字段一旦被访问就令测试失败，包含展开整帧、序列化等间接访问。
function guard(data: object, ...keys: string[]) {
  const read = vi.fn(() => {
    throw Error("读取了非公开字段");
  });
  for (const key of keys) Object.defineProperty(data, key, { get: read, enumerable: true });
  return read;
}

function table(game: FreeRoom["game"]) {
  const current = shallowRef<FreeRoom | null>(null);
  const client = clubSocial(() => current.value);
  const roomId = "内部房号";
  const first = "内部局号";
  const socket = { emit: vi.fn() };
  client.bind(socket as unknown as Socket, true);
  function accept(next: FreeRoom) {
    const previous = current.value;
    current.value = next;
    client.transition(previous, next);
  }
  function play(values: object, gameId = first) {
    const view = { gameId, ...values };
    const privateRead = guard(
      view,
      "self",
      "mine",
      "legal",
      "pending",
      "offer",
      "bottom",
      "played",
      "multipliers",
      "missing",
      "melds",
      "direction",
      "counts",
      ...(game === "fuse" ? ["stage", "actor", "turn", "deadline", "baseVersion"] : []),
    );
    accept({
      game,
      roomId,
      gameId,
      phase: "playing",
      epoch: 2,
      self: 1,
      members: [{ seat: 1, online: true }],
      frame: { game, epoch: 2, view },
    } as unknown as FreeRoom);
    return privateRead;
  }
  function finish() {
    accept({ ...current.value, phase: "finished", summary: "本局已结束" } as FreeRoom);
  }
  function sync(gameId = first, phase = "playing", preferenceKey = "a".repeat(64)) {
    client.receiveHistory({
      gameId,
      roomId,
      phase,
      preferenceKey,
      messages: [],
      canText: false,
      canInteract: false,
      allowedPhrases: [],
      allowedEmojis: [],
      context: { game, phase, free: true, mode: "friends", role: "player", quick: false },
    });
  }
  function lines() {
    const feed = client.feed.value;
    if (!feed) throw Error("未获得当前房间的公开记录");
    expect(feed.messages).toEqual([]);
    expect(feed.effects).toBeUndefined();
    expect(JSON.stringify(feed.records)).not.toMatch(/内部|暗选|秘密|匿名键/);
    expect(socket.emit).not.toHaveBeenCalled();
    return feed.records.map((r) => r.text);
  }
  return { play, finish, sync, lines, client };
}

it("斗地主只记明示的叫抢、地主、公开出牌张数和过牌，同窗补帧不重复", () => {
  const t = table("d1");
  t.sync();
  t.play({ phase: "call", seatActions: ["noCall", null, null] });
  t.play({ phase: "double", landlord: 1, seatActions: ["noCall", "call", null] });
  const cards = [1, 2];
  const cardRead = guard(cards, "0", "1");
  const face = { phase: "play", landlord: 1, table: { seat: 1, cards } };
  t.play({ ...face, seatActions: ["double", "noDouble", "暗选"] });
  const read = t.play({ ...face, seatActions: [null, null, "pass"] });
  const records = t.client.feed.value?.records;
  t.sync();
  t.play({ ...face, seatActions: [null, null, "pass"] });
  expect(t.client.feed.value?.records).toBe(records);
  expect(t.lines()).toEqual([
    "1 号位不叫",
    "2 号位叫地主",
    "2 号位成为地主",
    "2 号位出牌 2 张",
    "3 号位过牌",
  ]);
  t.play({ phase: "play", landlord: 1, table: null });
  expect(t.lines()).toHaveLength(5);
  expect(read).not.toHaveBeenCalled();
  expect(cardRead).not.toHaveBeenCalled();
});

it("象棋只认当前有效主线，悔棋及同长度改线后撤下旧着，恢复仅显示最近一百手", () => {
  const t = table("x1");
  const a = { from: "h2", to: "e2" };
  const b = { from: "h9", to: "g7" };
  const read = t.play({ line: [a, b] });
  expect(t.client.feed.value).toBeNull();
  t.sync();
  expect(t.lines()).toEqual(["第 1 手 · h2 → e2", "第 2 手 · h9 → g7"]);
  t.play({ line: [a] });
  expect(t.lines()).toEqual(["第 1 手 · h2 → e2"]);
  t.play({ line: [b] });
  expect(t.lines()).toEqual(["第 1 手 · h9 → g7"]);
  t.play({ line: Array.from({ length: 104 }, (_, i) => (i % 2 ? b : a)) });
  expect(t.lines()).toHaveLength(100);
  expect(t.lines()[0]).toBe("第 5 手 · h2 → e2");
  expect(read).not.toHaveBeenCalled();
});

it.each(["m1", "m2"] as const)("%s 只记弃牌和四川已判胡牌，重复牌面不合并", (game) => {
  const t = table(game);
  t.sync();
  const tile = { seat: 3, face: 8 };
  const river = [tile, tile];
  const read = t.play({ river, batches: [], missing: ["秘密"] });
  t.play({ river, batches: [{ wins: [{ seat: 2 }, { seat: 1 }] }] });
  t.sync();
  expect(t.lines()).toEqual([
    "4 号位打出9万",
    "4 号位打出9万",
    ...(game === "m2" ? ["3、2 号位胡牌"] : []),
  ]);
  expect(read).not.toHaveBeenCalled();
});

it("骗子酒馆只展示暗出张数和已裁受罚者，不读牌或引线位置", () => {
  const t = table("fog");
  const game = { round: 2, phase: "play", last: { seat: 3, count: 2 } };
  const hidden = guard(game, "hand", "ownFuses", "legal");
  t.sync();
  t.play({ game });
  const reveal = { round: 2, seat: 3, challenger: 0, penalized: 3 };
  const cardRead = guard(reveal, "cards");
  t.play({ game: { round: 2, phase: "cut", last: null, reveal } });
  expect(t.lines()).toEqual([
    "第 2 轮 · 4 号位暗出 2 张",
    "第 2 轮 · 1 号位质疑 4 号位，4 号位受罚",
  ]);
  expect(hidden).not.toHaveBeenCalled();
  expect(cardRead).not.toHaveBeenCalled();
});

it("炸弹猫私有变化不留记录，公开出局只记一次，换局和撤权不继承", () => {
  const t = table("fuse");
  t.sync();
  const players = [
    { seat: 0, out: null },
    { seat: 1, out: null },
    { seat: 2, out: null },
  ];
  t.play({ players });
  const read = t.play({ players, stage: "秘密" });
  expect(t.lines()).toEqual([]);
  const after = [{ seat: 0, out: "blast" }, ...players.slice(1)];
  t.play({ players: after });
  t.play({ players: after });
  expect(t.lines()).toEqual(["1 号位因爆炸出局"]);
  t.sync(undefined, "finished");
  t.finish();
  expect(t.lines()).toEqual(["1 号位因爆炸出局", "本局已结束"]);
  t.play({ players }, "内部第二局");
  t.sync("内部第二局");
  expect(t.lines()).toEqual([]);
  t.play({ players: after }, "内部第二局");
  expect(t.lines()).toHaveLength(1);
  t.client.receiveHistory(null);
  expect(t.client.feed.value).toBeNull();
  t.play({ players }, "内部第二局");
  t.sync("内部第二局");
  expect(t.lines()).toEqual([]);
  expect(read).not.toHaveBeenCalled();
});

it("同桌同步保留草稿所属范围，换人或重连只恢复当下仍然公开的结果", () => {
  const t = table("d1");
  t.sync();
  t.play({ phase: "call", seatActions: ["noCall", null, null] });
  const original = t.client.feed.value?.scope;
  t.play({ phase: "play", landlord: 2, table: { seat: 2, cards: [1] } });
  t.sync();
  expect(t.client.feed.value?.scope).toBe(original);
  expect(t.lines()).toEqual(["1 号位不叫", "3 号位成为地主", "3 号位出牌 1 张"]);
  t.sync(undefined, "playing", "b".repeat(64));
  expect(t.client.feed.value?.scope).not.toBe(original);
  expect(t.lines()).toEqual(["3 号位成为地主", "3 号位出牌 1 张"]);
  t.play({ phase: "play", landlord: 2, table: null });
  t.client.close();
  t.client.bind({} as Socket, true);
  expect(t.client.feed.value).toBeNull();
  t.sync();
  expect(t.lines()).toEqual(["3 号位成为地主"]);
  t.sync(undefined, "finished", "c".repeat(64));
  t.finish();
  expect(t.lines()).toEqual(["本局已结束"]);
});

it("未获授权的整帧不提取操作，非法坐标和未确认字段不能成为文字", () => {
  const t = table("x1");
  const privateField = {};
  const read = guard(privateField, "from", "to");
  t.play({ line: [privateField] });
  expect(t.client.feed.value).toBeNull();
  t.play({
    line: [
      { from: "内部局号", to: "e2" },
      { from: "e2", to: "e2" },
    ],
  });
  t.sync();
  expect(read).not.toHaveBeenCalled();
  expect(t.lines()).toEqual([]);
  t.client.receiveHistory(null);
  t.play({ line: [privateField] });
  expect(read).not.toHaveBeenCalled();
  expect(t.client.feed.value).toBeNull();
});

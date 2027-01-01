import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { bluffEngine } from "@odysseia/bluff-deck";
import type { RoomChange, RoomJournal } from "@odysseia/database/rooms";
import { type Seat, seats } from "@odysseia/game-sdk";
import { it } from "vitest";
import { PrivateRooms } from "../src/rooms.js";

function check(value: unknown, label: string): asserts value {
  if (!value) throw new Error(label);
}

// 比较失败仅输出类别，避免将私牌或完整快照写入日志。
function same(actual: unknown, expected: unknown, label: string) {
  check(isDeepStrictEqual(actual, expected), label);
}

// 固定初始化抽值。超时、离席和跟牌均调用未经替换的真实引擎方法。
const fixed: typeof bluffEngine = {
  ...bluffEngine,
  init: (input, ctx) => bluffEngine.init(input, { ...ctx, random: () => 0 }),
};

async function openTable() {
  let now = 0;
  const changes: RoomChange[] = [];
  const journal: RoomJournal = {
    async load() {
      const latest = changes.at(-1);
      return latest ? [structuredClone(latest.record)] : [];
    },
    async receipt(owner, actionId) {
      const receipt = changes
        .flatMap((change) => change.receipts)
        .find((r) => r.owner === owner && r.actionId === actionId);
      return receipt?.digest ?? null;
    },
    async save(change) {
      changes.push(structuredClone(change));
    },
  };

  const rooms = new PrivateRooms(fixed, journal, () => now);
  await rooms.start();

  const users = seats.map((seat) => ({
    id: randomUUID(),
    displayName: `合成席${seat}`,
  }));

  function player(seat: Seat) {
    const p = users[seat];
    check(p, "缺少合成席位");
    return p;
  }

  function view(seat: Seat) {
    const v = rooms.view(player(seat).id);
    check(v && v.self === seat, "缺少本人房间投影");
    return v;
  }

  function moveTo(at: number) {
    check(Number.isSafeInteger(at) && at >= now, "合成时钟逆行");
    now = at;
  }

  async function pulseAt(at: number) {
    moveTo(at);
    await rooms.pulse();
  }

  const made = await rooms.command(player(0), {
    type: "create",
    actionId: randomUUID(),
    turnMs: 40000,
  });
  check(made.ok && made.room?.locator, "创建宽松计时房失败");
  const { locator, roomId } = made.room;

  for (const seat of [1, 2, 3] as const) {
    check(await rooms.join(player(seat), locator), "邀请入座失败");
    await rooms.presence(player(seat).id, true);
  }

  for (const seat of seats) {
    const ready = await rooms.command(player(seat), {
      type: "ready",
      actionId: randomUUID(),
      roomId,
      gameId: null,
      ready: true,
      readyEpoch: view(seat).readyEpoch,
    });
    check(ready.ok, "准备失败");
  }

  const gameId = view(0).gameId;
  check(gameId, "四席准备后未开局");

  return {
    rooms,
    player,
    view,
    moveTo,
    pulseAt,
    journal,
    changes,
    roomId,
    gameId,
    now: () => now,
  };
}

type Table = Awaited<ReturnType<typeof openTable>>;
type DStatus = "online" | "offline" | "expired";

// 固定初始化时按原牌池顺序发牌。
// 已出牌的 A、B 均移除自己发牌序中的第一张。
function expectedHand(seat: Seat, plays: 0 | 1 | 2) {
  const cards = Array.from({ length: 5 }, (_, offset) => {
    const index = seat * 5 + offset;
    return {
      id: `1-${index}`,
      rank: index < 8 ? 7 : index < 16 ? 8 : 9,
    };
  });
  return seat < plays ? cards.slice(1) : cards;
}

function checkTable(f: Table, plays: 0 | 1 | 2, status: DStatus) {
  const expired = status === "expired";
  const actor = plays;
  const deadline = plays === 0 ? 40000 : plays === 1 ? 80000 : 119999;
  const version = 1 + plays + Number(expired);
  const members = expired ? [0, 1, 2] : [0, 1, 2, 3];
  const last = plays === 0 ? null : { seat: plays - 1, count: 1 };

  const players = seats.map((seat) => ({
    seat,
    active: !(expired && seat === 3),
    count: expired && seat === 3 ? 0 : seat < plays ? 4 : 5,
    risk: 10,
  }));

  for (const seat of seats) {
    // 断线期间不假装 D 已收到客户端投影。
    if (seat === 3 && status !== "online") continue;

    const v = f.view(seat);
    check(v.roomId === f.roomId && v.gameId === f.gameId, "发生意外换房或换局");
    assert.equal(v.phase, "playing");
    assert.equal(v.turnMs, 40000);
    assert.equal(v.serverTime, f.now());
    assert.equal(v.deadline, deadline);
    assert.equal(v.stateVersion, version);
    assert.equal(v.eventSeq, version);
    assert.equal(v.result, null);

    same(
      v.members.map((m) => m.seat),
      members,
      "房间成员与保座状态不符",
    );

    for (const m of v.members) {
      const offline = status === "offline" && m.seat === 3;
      assert.equal(m.online, !offline);
      assert.equal(m.reconnectUntil, offline ? 61000 : null);
    }

    const legal = seat !== actor ? [] : plays === 0 ? ["play"] : ["play", "challenge"];

    // 完整字段比较同时阻止公开末手包含实体、真实牌面或旧揭示。
    same(
      v.game,
      {
        round: 1,
        target: 7,
        actor,
        players,
        last,
        reveal: null,
        hand: expectedHand(seat, plays),
        legal,
      },
      "本人手牌、公开末手或合法操作不符",
    );
  }

  if (expired) {
    const owner = f.player(3).id;
    check(f.rooms.view(owner) === null, "到期 D 仍能读取房间");
    check(f.rooms.publishableView(owner) === null, "到期 D 仍能收到投影");
  }
}

function checkSave(
  f: Table,
  index: number,
  kind: string,
  at: number,
  version: number,
  events: readonly unknown[],
) {
  const change = f.changes[index];
  check(change, "缺少预期的房间保存");
  check(change.record.id === f.roomId, "事件写入其他房间");

  same(
    change.event,
    {
      kind,
      draws: [],
      events,
      clockGen: 0,
      at,
      gameId: f.gameId,
      stateVersion: version,
      eventSeq: version,
    },
    "保存的时点、游戏事件或随机消费错误",
  );

  // 到期移出成员后仍保留唯一占席，直至原局终态提交。
  same(
    change.members,
    seats.map((seat) => ({ id: f.player(seat).id, seat })),
    "在局时出现提前释放或重复占席",
  );
}

it.each([59999, 60000])(
  "Y-0.3 四人40秒房，D正常断线后第%i毫秒重入，保留B的原行动窗",
  async (elapsed) => {
    const f = await openTable();
    const owner = f.player(3).id;
    const base = f.changes.length;
    const expired = elapsed === 60000;
    const status = expired ? "expired" : "online";

    checkTable(f, 0, "online");

    // 正常完成断线写入，再推进时间。这里没有人为阻塞存储。
    f.moveTo(1000);
    await f.rooms.presence(owner, false);
    assert.equal(f.changes.length, base + 1);
    checkSave(f, base, "disconnect", 1000, 1, []);
    checkTable(f, 0, "offline");

    const saved = f.changes[base]?.record.snapshot;
    check(
      saved && typeof saved === "object" && "members" in saved && Array.isArray(saved.members),
      "断线快照缺少成员",
    );
    const offline = saved.members.find((m: unknown) =>
      Boolean(m && typeof m === "object" && "seat" in m && m.seat === 3),
    );
    check(
      offline && typeof offline === "object" && "until" in offline && offline.until === 61000,
      "D 的保座截止没有正确保存",
    );

    await f.pulseAt(39999);
    checkTable(f, 0, "offline");
    assert.equal(f.changes.length, base + 1);

    await f.pulseAt(40000);
    checkTable(f, 1, "offline");
    assert.equal(f.changes.length, base + 2);
    checkSave(f, base + 1, "deadline", 40000, 2, [
      {
        type: "timeout-play",
        version: 2,
        now: 40000,
        round: 1,
        actor: 1,
        leaving: [],
      },
    ]);

    // 重复唤醒及经过截止后 1 毫秒不能再次代打。
    await f.rooms.pulse();
    await f.pulseAt(40001);
    checkTable(f, 1, "offline");
    assert.equal(f.changes.length, base + 2);

    // D 恢复前，B 已取得这一手的授权。离席可能让游戏版本前进，行动者和时限却不变。
    const earlier = f.view(1);
    const first = earlier.game?.hand[0];
    check(first && earlier.game?.legal.includes("play"), "重入前 B 缺少合法跟牌");

    // 直接由重入受理触发边界裁决，不能在此之前主动 pulse 或 sync。
    const backAt = 1000 + elapsed;
    f.moveTo(backAt);
    await f.rooms.presence(owner, true);
    assert.equal(f.changes.length, base + 3);

    if (expired) {
      checkSave(f, base + 2, "deadline", 61000, 3, [
        {
          type: "leave",
          version: 3,
          now: 61000,
          round: 1,
          actor: 1,
          leaving: [3],
        },
      ]);
    } else {
      checkSave(f, base + 2, "connect", 60999, 2, []);
    }

    checkTable(f, 1, status);

    const sync = await f.rooms.command(f.player(3), { type: "sync" });
    check(sync.ok, "D 的恢复同步失败");
    if (expired) {
      check(sync.room === null, "正点到期后仍恢复原席");

      const create = await f.rooms.command(f.player(3), {
        type: "create",
        actionId: randomUUID(),
        turnMs: 40000,
      });
      check(
        !create.ok && create.code === "ROOM_UNAVAILABLE",
        "已退出但原局未结束的 D 可以另行占席",
      );
    } else {
      same(sync.room, f.view(3), "提前恢复的 D 未取得正确本人投影");
      check(sync.room?.game?.hand.length === 5, "恢复后 D 的手牌缺失");
    }

    assert.equal(f.changes.length, base + 3);

    // 提前恢复分支越过原保座点，正点分支重复唤醒。
    await f.pulseAt(61000);
    await f.pulseAt(61001);
    checkTable(f, 1, status);
    assert.equal(f.changes.length, base + 3);

    if (expired) {
      const stale = await f.rooms.command(f.player(1), {
        type: "act",
        roomId: f.roomId,
        gameId: f.gameId,
        expectedVersion: earlier.stateVersion,
        actionId: randomUUID(),
        action: { type: "play", cardIds: [first.id] },
      });
      check(!stale.ok && stale.code === "STALE", "D 已离席仍接受 B 的旧版本跟牌");
      assert.equal(f.changes.length, base + 3);
      checkTable(f, 1, status);
    }

    // 使用最新本人投影重新确认同一张牌，验证原截止和操作权。
    await f.pulseAt(79999);
    checkTable(f, 1, status);
    const b = f.view(1);
    const card = b.game?.hand[0];
    check(card && b.game?.legal.includes("play"), "B 缺少合法跟牌");

    check(card.id === first.id, "D 重入改变了 B 的首张手牌");
    const actionId = randomUUID();
    const reply = await f.rooms.command(f.player(1), {
      type: "act",
      roomId: f.roomId,
      gameId: f.gameId,
      expectedVersion: b.stateVersion,
      actionId,
      action: { type: "play", cardIds: [card.id] },
    });

    check(reply.ok && reply.room, "B 在原截止前的合法跟牌被拒绝");
    same(reply.room, f.view(1), "跟牌回包与 B 的本人投影不一致");
    same(
      f.changes[base + 3]?.receipts.map((r) => [r.owner, r.actionId]),
      [[f.player(1).id, actionId]],
      "跟牌回执与 B 的本次请求不匹配",
    );
    const nextVersion = expired ? 4 : 3;
    assert.equal(reply.room.stateVersion, nextVersion);
    assert.equal(f.changes.length, base + 4);
    checkSave(f, base + 3, "turn", 79999, nextVersion, [
      {
        type: "play",
        version: nextVersion,
        now: 79999,
        round: 1,
        actor: 2,
        leaving: [],
      },
    ]);
    checkTable(f, 2, status);

    // B 的旧截止已经失效，C 获得完整的新行动窗。
    await f.pulseAt(80000);
    await f.rooms.pulse();
    checkTable(f, 2, status);
    assert.equal(f.changes.length, base + 4);
  },
);

function gameSnapshot(change: RoomChange) {
  const saved = change.record.snapshot;
  check(saved && typeof saved === "object" && "data" in saved && saved.data, "缺少已保存的牌局");
  return saved.data;
}

it.each(["play", "challenge"] as const)(
  "Y-0.3 四人40秒房，B 同毫秒先发 %s，停启后只重读受理的那一笔",
  async (first) => {
    const f = await openTable();
    checkTable(f, 0, "online");
    const { roomId, gameId } = f;
    const a = f.view(0);
    const lead = a.game?.hand[0];
    check(lead && lead.rank === 7, "首张牌不符合固定开局");
    f.moveTo(1000);
    const opened = await f.rooms.command(f.player(0), {
      type: "act",
      roomId,
      gameId,
      actionId: randomUUID(),
      expectedVersion: a.stateVersion,
      action: { type: "play", cardIds: [lead.id] },
    });
    check(opened.ok, "A 主动出牌失败");
    const b = f.view(1);
    const follow = b.game?.hand[0];
    check(follow && b.stateVersion === 2 && b.deadline === 41000, "B 未获得第二个行动窗");
    same(b.game?.legal, ["play", "challenge"], "两种意图必须同时合法");
    const common = { type: "act", roomId, gameId, expectedVersion: b.stateVersion };
    const play = {
      ...common,
      actionId: randomUUID(),
      action: { type: "play", cardIds: [follow.id] },
    };
    const challenge = { ...common, actionId: randomUUID(), action: { type: "challenge" } };
    const challenged = first === "challenge";
    const winner = challenged ? challenge : play;
    const other = challenged ? play : challenge;
    const owner = f.player(1);
    const base = f.changes.length;

    // 两次调用之间不让出事件循环，且使用同一合成时点和不同动作号。
    f.moveTo(2000);
    const [accepted, rejected] = await Promise.all([
      f.rooms.command(owner, winner),
      f.rooms.command(owner, other),
    ]);
    check(accepted.ok && accepted.room, "第一笔合法意图未获受理");
    check(!rejected.ok && rejected.code === "STALE", "第二笔意图未按旧版本拒绝");
    same(accepted.room, f.view(1), "同毫秒裁决回包与 B 本人投影不符");
    assert.equal(f.changes.length, base + 1);
    const change = f.changes[base];
    check(change && change.record.id === roomId, "未在当前房间保存唯一裁决");
    same(
      change.receipts.map((r) => [r.owner, r.actionId]),
      [[owner.id, winner.actionId]],
      "回执未唯一绑定首笔意图",
    );

    const event = change.event;
    check(
      event && typeof event === "object" && "draws" in event && Array.isArray(event.draws),
      "缺少抽值记录",
    );
    const draws: unknown[] = event.draws;
    const bounds = challenged ? [100, 3, ...Array.from({ length: 25 }, (_, i) => 26 - i)] : [];
    check(
      draws.length === bounds.length &&
        bounds.every((bound, i) => {
          const n = draws[i];
          return typeof n === "number" && Number.isInteger(n) && n >= 0 && n < bound;
        }),
      "抽值消费次数或范围错误",
    );
    const roll = challenged ? Number(draws[0]) + 1 : null;
    const eliminated = roll !== null && roll <= 10;
    const actor = challenged && !eliminated ? 1 : 2;
    const round = challenged ? 2 : 1;
    same(
      event,
      {
        kind: "turn",
        draws,
        events: [{ type: first, version: 3, now: 2000, round, actor, leaving: [] }],
        clockGen: 0,
        at: 2000,
        gameId,
        stateVersion: 3,
        eventSeq: 3,
      },
      "两种请求未产生唯一预期事件",
    );

    const players = seats.map((seat) => ({
      seat,
      active: !(eliminated && seat === 1),
      count: challenged ? (eliminated && seat === 1 ? 0 : 5) : seat < 2 ? 4 : 5,
      risk: challenged && !eliminated && seat === 1 ? 20 : 10,
    }));
    // 独立按抽值移出候选牌。前两笔是风险与目标，余下 25 笔决定新牌序。
    const pool = Array.from({ length: 26 }, (_, i) => (i < 24 ? 7 + Math.floor(i / 8) : "wild"));
    const dealt = challenged ? draws.slice(2).map((n) => pool.splice(Number(n), 1)[0]) : [];
    const views = seats.map((seat) => {
      const v = f.view(seat);
      const game = v.game;
      check(
        game &&
          v.deadline === 42000 &&
          v.stateVersion === 3 &&
          v.eventSeq === 3 &&
          v.gameId === gameId,
        "同毫秒裁决重复推进或截止错误",
      );
      const { hand, ...visible } = game;
      same(
        visible,
        {
          round,
          actor,
          players,
          target: challenged ? 7 + Number(draws[1]) : 7,
          last: challenged ? null : { seat: 1, count: 1 },
          reveal: challenged
            ? { seat: 0, cards: [7], challenger: 1, penalized: 1, roll, eliminated }
            : null,
          legal: seat !== actor ? [] : challenged ? ["play"] : ["play", "challenge"],
        },
        "公开信息或本席操作权与受理动作不符",
      );
      if (!challenged) same(hand, expectedHand(seat, 2), "跟牌后的私牌不符");
      else {
        const start = (eliminated && seat > 1 ? seat - 1 : seat) * 5;
        const cards = Array.from({ length: eliminated && seat === 1 ? 0 : 5 }, (_, i) => ({
          id: `2-${start + i}`,
          rank: dealt[start + i],
        }));
        same(hand, cards, "重发牌的本人实体、牌面或字段有误");
      }
      return game;
    });

    f.moveTo(5000);
    await f.rooms.pause();
    f.moveTo(5000 + 86400000);
    const restored = new PrivateRooms(fixed, f.journal, f.now);
    await restored.start();
    for (const seat of seats) await restored.presence(f.player(seat).id, true);
    const resumed = f.changes.slice(base + 1);
    same(
      resumed.map((c) => {
        const e = c.event;
        check(e && typeof e === "object" && "kind" in e, "缺少恢复事件");
        same(gameSnapshot(c), gameSnapshot(change), "停启或重连改写了游戏快照");
        check(c.receipts.length === 0, "停启时出现额外回执");
        return e.kind;
      }),
      ["pause", "restart", "connect", "connect", "connect", "connect"],
      "恢复期间出现意外写入",
    );
    for (const seat of seats) {
      const v = restored.view(f.player(seat).id);
      check(
        v &&
          v.self === seat &&
          v.roomId === roomId &&
          v.gameId === gameId &&
          v.stateVersion === 3 &&
          v.eventSeq === 3,
        "恢复后房、局、席或版本改变",
      );
      check(v.deadline === f.now() + 37000 && v.serverTime === f.now(), "停机时间计入行动窗");
      same(v.game, views[seat], "恢复后本人投影改变");
    }

    const current = restored.view(owner.id);
    check(current && current.version > accepted.room.version, "未取得跨实例恢复后的新房间版本");
    const count = f.changes.length;
    const replay = await restored.command(owner, winner);
    check(replay.ok, "受理动作未能跨实例重读");
    same(replay.room, current, "重读未返回恢复后的本人投影");
    const retry = await restored.command(owner, other);
    check(!retry.ok && retry.code === "STALE", "未受理意图在恢复后复活");
    check((await f.journal.receipt(owner.id, other.actionId)) === null, "旧版本拒绝产生了回执");
    assert.equal(f.changes.length, count);
    same(restored.view(owner.id), current, "重读改变了恢复后的房间");
  },
);

import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { bluffEngine, type State } from "@odysseia/bluff-deck";
import type { RoomChange, RoomJournal } from "@odysseia/database/rooms";
import {
  type Action,
  type GameCommand,
  type GameContext,
  type Seat,
  type Step,
  seats,
} from "@odysseia/game-sdk";
import { expect, it } from "vitest";
import { PrivateRooms } from "../src/rooms.js";

type RecordedEvent = {
  kind: string;
  at: number;
  gameId: string;
  stateVersion: number;
  eventSeq: number;
  draws: number[];
  events: unknown[];
  result?: unknown;
};

// 失败只报告检查位置，避免断言框架展开随机记录、快照和本人手牌。
function check(condition: unknown, label: string): asserts condition {
  if (!condition) throw Error(label);
}

const dealBounds = [3, ...Array.from({ length: 25 }, (_, i) => 26 - i)];

// 房间事件只记录抽值。由玩法的发牌与裁决次序独立给出每次抽取的上界。
function replayDraws(now: number, values: readonly number[], bounds: readonly number[]) {
  let used = 0;
  const ctx: GameContext = {
    now,
    random(max) {
      check(max === bounds[used], "抽取次序或上界错误");
      const value = values[used++];
      check(
        value !== undefined && Number.isSafeInteger(value) && value >= 0 && value < max,
        "抽值缺失或越界",
      );
      return value;
    },
  };
  function done() {
    check(used === bounds.length && used === values.length, "抽取次数不匹配");
    return used;
  }
  return { ctx, done };
}

it("Y-R5 开局少一笔、多一笔、越界或抽取次序错误都不能算作成功重放", () => {
  const bounds = [4, ...dealBounds];
  const normal = bounds.map(() => 0);
  const run = (values: number[], limits: number[]) => {
    const replay = replayDraws(0, values, limits);
    bluffEngine.init({ gameId: "test-replay", ruleVersion: "Y-0.3", turnMs: 20000 }, replay.ctx);
    return replay.done();
  };
  expect(run(normal, bounds)).toBe(27);
  expect(() => run(normal.slice(1), bounds)).toThrow(/抽值缺失/);
  expect(() => run([...normal, 0], bounds)).toThrow(/抽取次数/);
  expect(() => run([4, ...normal.slice(1)], bounds)).toThrow(/越界/);
  expect(() => run(normal, [3, 4, ...bounds.slice(2)])).toThrow(/抽取次序/);
});

it("Y-R5 原生随机整局按房间记录逐步重演，事件、抽值、四席投影及终局一致", async () => {
  const changes: RoomChange[] = [];
  const journal: RoomJournal = {
    async load() {
      return [];
    },
    async save(change) {
      changes.push(structuredClone(change));
    },
    async receipt(owner, actionId) {
      const receipt = changes
        .flatMap((change) => change.receipts)
        .find((r) => r.owner === owner && r.actionId === actionId);
      return receipt?.digest ?? null;
    },
  };

  let now = 100000;
  const rooms = new PrivateRooms(bluffEngine, journal, () => now);
  await rooms.start();
  const users = seats.map((seat) => ({ id: randomUUID(), displayName: `合成席${seat}` }));
  function player(seat: Seat) {
    const p = users[seat];
    check(p, "缺少合成席位");
    return p;
  }
  function view(seat: Seat) {
    const v = rooms.view(player(seat).id);
    check(v && v.self === seat, "本人房间投影不正确");
    return v;
  }

  const made = await rooms.command(player(0), {
    type: "create",
    turnMs: 20000,
    actionId: randomUUID(),
  });
  check(made.ok && made.room?.locator, "创建房间失败");
  const { roomId, locator } = made.room;
  for (const seat of [1, 2, 3] as const) {
    check(await rooms.join(player(seat), locator), "邀请入座失败");
    await rooms.presence(player(seat).id, true);
  }
  // 逐次保留发给房间的合成输入。第四席的确认与初始化在同一笔提交。
  const startReady = changes.length;
  for (const seat of seats) {
    const source = player(seat);
    const actionId = randomUUID();
    const cursor = changes.length;
    const ready = await rooms.command(source, {
      type: "ready",
      roomId,
      gameId: null,
      readyEpoch: view(seat).readyEpoch,
      ready: true,
      actionId,
    });
    check(ready.ok, "准备失败");
    const saved = changes[cursor];
    check(saved && changes.length === cursor + 1, "准备没有对应唯一一笔写入");
    check(saved.record.id === roomId, "准备写入了其他房间");
    const [receipt] = saved.receipts;
    check(saved.receipts.length === 1 && receipt, "准备回执数量不正确");
    check(receipt.owner === source.id, "准备回执归属不匹配");
    check(receipt.actionId === actionId, "准备回执动作号不匹配");
  }

  const { gameId, turnMs } = view(0);
  check(gameId, "未进入对局");
  const first = startReady + seats.length - 1;
  check(first === changes.length - 1, "开局与末席准备不在同一笔提交");

  // 房间事件没有完整命令。仅在本次测试内独立保留合成输入及当时的受众投影。
  function capture(input: GameCommand | null) {
    return { at: now, input, views: seats.map(view) };
  }
  const frames = [capture(null)];

  while (!view(0).result) {
    // 第六次受罚必淘汰，三名淘汰者各至多六次，胜者至多五次。每轮出一张并质疑。
    check(frames.length < 1 + 2 * (3 * 6 + 5), "质疑轨迹未在有限步内终局");
    const seat = view(0).game?.actor;
    check(seat !== null && seat !== undefined, "在局缺少行动席");
    const { game, stateVersion } = view(seat);
    check(game && game.actor === seat, "行动席投影不一致");

    let action: Action;
    if (frames.length % 2 === 0) {
      check(game.last && game.legal.includes("challenge"), "下一席无法质疑");
      action = { type: "challenge" };
    } else {
      const card = game.hand[0];
      check(!game.last && card && game.legal.includes("play"), "本人没有合法出牌");
      action = { type: "play", cardIds: [card.id] };
    }

    const input: GameCommand = {
      gameId,
      seat,
      actionId: randomUUID(),
      expectedVersion: stateVersion,
      action,
    };
    now += 100;
    const reply = await rooms.command(player(seat), {
      type: "act",
      roomId,
      gameId,
      actionId: input.actionId,
      expectedVersion: input.expectedVersion,
      action: structuredClone(action),
    });
    check(reply.ok && reply.room, "合法动作未提交");
    frames.push(capture(input));
  }

  check(changes.length - first === frames.length, "对局提交与输入数量不一致");
  const rounds = (frames.length - 1) / 2;
  check(Number.isInteger(rounds) && rounds >= 3 && rounds <= 23, "质疑次数越界");

  // 独立从初局重演，全程不使用持久化快照为引擎续接状态。
  let state: State | undefined;
  let seq = 0;
  let terminals = 0;
  let consumed = 0;
  for (const [i, frame] of frames.entries()) {
    const at = `第${i}步`;
    const change = changes[first + i];
    check(change && change.record.id === roomId, `${at}缺少原房提交`);
    check(change.record.revision === first + i + 1, `${at}房间修订不连续`);
    const event = change.event as RecordedEvent;
    const { input } = frame;
    check(event && event.gameId === gameId, `${at}局号不一致`);
    check(event.kind === (i === 0 ? "ready" : "turn"), `${at}事件类型不一致`);
    check(event.at === frame.at, `${at}受理时间不一致`);
    check(Array.isArray(event.draws) && Array.isArray(event.events), `${at}记录不完整`);
    check(change.receipts.length === 1, `${at}回执数量不正确`);

    const last = i === frames.length - 1;
    const bounds = !input
      ? [4, ...dealBounds]
      : input.action.type === "play"
        ? []
        : last
          ? [100]
          : [100, ...dealBounds];
    const { ctx, done } = replayDraws(event.at, event.draws, bounds);
    let step: Step<State> | null;
    if (i === 0) {
      check(input === null && !state, "初局输入不正确");
      step = bluffEngine.init({ gameId, turnMs, ruleVersion: "Y-0.3" }, ctx);
    } else {
      check(input && state, `${at}缺少前态或独立输入`);
      check(input.expectedVersion === i, `${at}动作版本不连续`);
      const receipt = change.receipts[0];
      check(
        receipt?.owner === player(input.seat).id && receipt.actionId === input.actionId,
        `${at}输入与持久化回执不匹配`,
      );
      step = bluffEngine.reduce(state, input, ctx);
    }

    check(step, `${at}重演拒绝已提交动作`);
    consumed += done();
    check(step.events.length === 1, `${at}引擎事件数量异常`);
    check(isDeepStrictEqual(step.events, event.events), `${at}引擎事件不一致`);
    state = step.state;
    seq += step.events.length;

    const snapshot = bluffEngine.snapshot(state);
    const stored = change.record.snapshot;
    check(
      typeof snapshot === "object" &&
        snapshot !== null &&
        "stateVersion" in snapshot &&
        "eventSeq" in snapshot &&
        "ruleVersion" in snapshot &&
        snapshot.ruleVersion === "Y-0.3",
      `${at}引擎快照缺少版本信息`,
    );
    check(
      typeof stored === "object" && stored !== null && "data" in stored,
      `${at}房间快照缺少游戏内容`,
    );
    check(event.stateVersion === i + 1, `${at}状态版本不连续`);
    check(event.eventSeq === seq, `${at}事件序号不连续`);
    check(
      snapshot.stateVersion === event.stateVersion && snapshot.eventSeq === seq,
      `${at}快照版本错误`,
    );
    check(isDeepStrictEqual(snapshot, stored.data), `${at}重演快照不一致`);

    const result = bluffEngine.finish(state);
    const deadline = bluffEngine.timer(state)?.deadline ?? null;
    const pub = bluffEngine.project(state, null);
    check(pub.hand.length === 0 && pub.legal.length === 0, `${at}公开投影越界`);
    if (result) {
      terminals++;
      check(i === frames.length - 1, `${at}出现提前终局`);
      check(isDeepStrictEqual(result, event.result), `${at}终局结果不一致`);
      check(result.reason === "last" && result.winner !== null, `${at}终局原因错误`);
      check(
        pub.players.filter((p) => p.active).length === 1 &&
          pub.players.some((p) => p.active && p.seat === result.winner),
        "胜者与存活席不一致",
      );
      check(deadline === null, `${at}终局仍有行动时钟`);
    } else {
      check(!("result" in event), `${at}未终局写入结果`);
      check(deadline === event.at + turnMs, `${at}行动截止无效`);
    }

    for (const seat of seats) {
      const v = frame.views[seat];
      check(v && v.self === seat && v.gameId === gameId, `${at}受众身份不一致`);
      check(v.roomId === roomId && v.version === change.record.revision, `${at}房间版本错误`);
      check(v.stateVersion === event.stateVersion && v.eventSeq === seq, `${at}投影序号错误`);
      check(v.serverTime === event.at && v.deadline === deadline, `${at}投影时钟错误`);
      check(v.phase === (result ? "finished" : "playing"), `${at}房间阶段错误`);
      check(isDeepStrictEqual(v.result, result), `${at}受众结果错误`);

      const active = pub.players.some((p) => p.seat === seat && p.active);
      const expected = active && !result ? bluffEngine.project(state, seat) : pub;
      check(v.game && isDeepStrictEqual(v.game, expected), `${at}本人投影不一致`);
      check(isDeepStrictEqual({ ...v.game, hand: [], legal: [] }, pub), `${at}四席公开信息不一致`);
    }
  }
  check(consumed === rounds * 27 + 1, "整局随机消费总数不匹配");
  check(terminals === 1, "整局必须且只能提交一次终局");
});

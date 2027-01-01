import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { bluffEngine as game, type State } from "@odysseia/bluff-deck";
import { type Card, seats } from "@odysseia/game-sdk";
import { test } from "vitest";
import { playMatch, type Turn } from "./match.mjs";

// 失败只输出检查类别，不将快照或私牌写入测试日志。
function same(actual: unknown, expected: unknown, label: string) {
  assert.ok(isDeepStrictEqual(actual, expected), label);
}

function restored(state: State) {
  const snapshot = game.snapshot(state);
  const copy = game.restore(JSON.parse(JSON.stringify(snapshot)));
  same(game.snapshot(copy), snapshot, "快照往返");
  same(game.timer(copy), game.timer(state), "恢复后的计时窗");
  same(game.finish(copy), game.finish(state), "恢复后的终局");
  return copy;
}

function keys(value: object, names: string) {
  same(Object.keys(value).sort(), names.split(" ").sort(), "投影存在未授权字段");
}

function checkViews(state: State) {
  const pub = game.project(state, null);
  keys(pub, "actor hand last legal players reveal round target");
  for (const p of pub.players) keys(p, "seat active count risk");
  if (pub.last) keys(pub.last, "seat count");
  if (pub.reveal) keys(pub.reveal, "seat cards challenger penalized roll eliminated");
  assert.equal(pub.players.length, seats.length);
  const ids = new Set<string>();
  for (const seat of seats) {
    const { hand, legal, ...shared } = game.project(state, seat);
    same({ ...shared, hand: [], legal: [] }, pub, "公共内容必须一致");
    const player = pub.players.find((p) => p.seat === seat);
    assert.ok(player);
    assert.equal(hand.length, player.active ? player.count : 0);
    for (const card of hand) {
      keys(card, "id rank");
      assert.ok(!ids.has(card.id), "同一实体跨席或重复出现");
      ids.add(card.id);
    }
    if (pub.actor !== seat) assert.equal(legal.length, 0);
  }
  return pub;
}

function forbidden(): never {
  throw new Error("拒绝路径消耗随机");
}

function interrupt({ before, step, command, timer, kind, replay }: Turn) {
  const copy = restored(before);
  const checkpoint = game.snapshot(copy);
  const due = { now: timer.deadline, random: forbidden };
  assert.ok(game.timeout(copy, timer, { ...due, now: timer.deadline - 1 }) === null);
  for (const late of [0, 1]) {
    assert.ok(game.reduce(copy, command, { ...due, now: timer.deadline + late }) === null);
  }
  same(game.snapshot(copy), checkpoint, "临界拒绝改变状态");
  const repeated = replay(copy);
  same(repeated, step, "恢复分支与连续分支的状态或事件不同");
  assert.ok(repeated);
  const after = restored(repeated.state);
  const accepted = game.snapshot(after);
  assert.ok(game.reduce(after, command, due) === null);
  if (kind === "leave") {
    // 此处特意退出无关席。旧命令已过版，原计时器仍有效。
    same(game.timer(after), timer, "无关席离开刷新了时钟");
    assert.ok(game.reduce(after, command, { ...due, now: timer.deadline - 1 }) === null);
  } else {
    const later = game.timer(after)?.deadline ?? timer.deadline;
    assert.ok(game.timeout(after, timer, { ...due, now: later }) === null);
  }
  if (game.finish(after)) {
    assert.equal(game.timer(after), null);
    assert.ok(game.leave(after, seats, due) === null);
    assert.ok(
      game.reduce(after, { ...command, expectedVersion: command.expectedVersion + 1 }, due) ===
        null,
    );
  }
  same(game.snapshot(after), accepted, "旧命令、计时或终局后离席改变状态");
  return after;
}

test.each([20000, 40000] as const)("Y-G2 %i 毫秒整局，逐步中断并对照无中断轨迹", (turnMs) => {
  const observed = new Set<string>();
  for (const seed of [1, 2, 3, 20144]) {
    let last: Card["rank"][] = [];
    let finishes = 0;
    const summary = playMatch(seed, turnMs, (turn) => {
      const { before, command, kind } = turn;
      if (command.expectedVersion === 1) {
        checkViews(before);
        assert.equal(turn.timer.deadline, turnMs);
      }
      const mine = game.project(before, command.seat);
      const after = interrupt(turn);
      const pub = checkViews(after);
      observed.add(kind);
      if (kind !== "leave" && game.timer(after)) {
        const elapsed = kind === "handoff" ? -2 : kind === "timeout" || kind === "forced" ? 0 : -1;
        assert.equal(game.timer(after)?.deadline, turn.timer.deadline + elapsed + turnMs);
      }
      if (kind === "leave" || kind === "handoff") {
        if (kind === "handoff") {
          assert.notEqual(pub.actor, command.seat);
        }
        same(pub.last, mine.last, "离席误揭上一手");
        assert.ok(pub.reveal === null);
      } else if (kind === "challenge" || kind === "forced" || kind === "batched") {
        assert.ok(pub.reveal);
        same(pub.reveal.cards, last, "质疑只能翻最近一手");
        assert.equal(pub.reveal.seat, mine.last?.seat);
        assert.equal(pub.reveal.challenger, command.seat);
        const truthful = last.every((rank) => rank === "wild" || rank === mine.target);
        assert.equal(pub.reveal.penalized, truthful ? command.seat : mine.last?.seat);
        if (kind === "batched") {
          assert.equal(pub.players.find((p) => p.seat === mine.last?.seat)?.active, false);
          assert.equal(pub.round, mine.round + 1);
        }
        observed.add(truthful ? "true" : "false");
        last = [];
      } else {
        assert.ok(pub.reveal === null);
        const action = command.action;
        const cards =
          kind === "timeout"
            ? mine.hand.slice(0, 1)
            : action.type === "play"
              ? action.cardIds.map((id) => mine.hand.find((c) => c.id === id))
              : [];
        last = cards.map((c) => {
          assert.ok(c);
          return c.rank;
        });
        same(pub.last, { seat: command.seat, count: last.length }, "声明与实际张数不符");
      }
      if (game.finish(after)) finishes++;
      return after;
    });
    assert.equal(finishes, 1);
    assert.ok(summary.result.winner !== null);
    assert.equal(summary.result.reason, "last");
    assert.equal(
      summary.result.netNumerators.reduce((sum, n) => sum + BigInt(n), 0n),
      0n,
    );
    same(summary, playMatch(seed, turnMs), "整局中断后终局或步数改变");
  }
  same(
    observed,
    new Set([
      "play",
      "challenge",
      "timeout",
      "forced",
      "leave",
      "handoff",
      "batched",
      "true",
      "false",
    ]),
    "完整轨迹覆盖不足",
  );
});

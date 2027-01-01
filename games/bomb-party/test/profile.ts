// 单进程、串行离线采样。编译后从本包正式入口运行，不涉及网络与并发。
// 先 tsc -b games/bomb-party，再将 test/profile.ts 以 NodeNext 编译到 dist/test，运行 node games/bomb-party/dist/test/profile.js。
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { bombParty as game, replay, type State, version } from "@odysseia/bomb-party";
import { seeded } from "./seed.js";

function play(count: number, seed: number) {
  const random = seeded(seed);
  const choose = seeded(10000 + seed);
  const gameId = `L-G2-${count}-${seed}`;
  const start = performance.now();
  const init = game.init({ gameId, ruleVersion: version, count }, { now: 0, random });
  const states: State[] = [init.state];
  const events = [...init.events];
  let s = init.state;
  let turns = 0;
  while (true) {
    const pub = game.project(s, null);
    const views = pub.players.map((p) => game.project(s, p.seat));
    if (pub.phase === "end") break;
    assert.ok(events.length < 256, "对局未收敛");
    const timer = game.timer(s);
    assert.ok(timer && pub.actor !== null && pub.baseVersion !== null);
    const actor = pub.actor;
    const own = views[actor];
    assert.ok(own?.self && own.baseVersion === pub.baseVersion);
    const actions = own.self.actions;
    const move = actions.length ? actions[choose(actions.length)] : null;
    const step = move
      ? game.reduce(
          s,
          {
            gameId,
            seat: actor,
            action: move,
            expectedVersion: own.baseVersion,
            actionId: `m${events.length}`,
          },
          { now: s.now + 1, random },
        )
      : game.timeout(s, timer, { now: timer.deadline, random });
    assert.ok(step, "投影动作或到期裁决被拒绝");
    if (
      move?.type === "skip" ||
      step.events.some((e) => e.effects.some((effect) => effect.type === "draw"))
    )
      turns++;
    events.push(...step.events);
    s = step.state;
    states.push(s);
  }
  const result = game.finish(s);
  const elapsed = performance.now() - start;
  assert.ok(result && result.winner !== null);
  assert.equal(result.placements.length, count);
  assert.equal(
    result.netNumerators.reduce((sum, n) => sum + Number(n), 0),
    0,
  );
  // 无离席时每回合抽一张或消耗一张跳过，只有拆弹能把抽走的一张补回。
  const initial = init.state;
  const resources = [...initial.deck, ...initial.players.flatMap((p) => p.hand)];
  const limit =
    initial.deck.length + resources.filter((c) => c.kind === "defuse" || c.kind === "skip").length;
  assert.ok(turns <= limit);
  const log = JSON.parse(JSON.stringify(events));
  const from = performance.now();
  const end = replay(null, log);
  const replayMs = performance.now() - from;
  assert.deepEqual(end, s);
  // 编码、峰值采样及回放校验均不计入单局计时。
  const bytes = (data: unknown) => Buffer.byteLength(JSON.stringify(data), "utf8");
  return {
    elapsed,
    replayMs,
    turns,
    limit,
    events: events.length,
    peakState: Math.max(...states.map(bytes)),
    peakSnapshot: Math.max(...states.map((state) => bytes(game.snapshot(state)))),
  };
}

// 每档先预热两局，再固定采 1～32。毫秒为单次本机观测值，不设速度门槛。
for (const count of [2, 3, 4, 5]) {
  play(count, 101);
  play(count, 102);
  const samples = Array.from({ length: 32 }, (_, i) => play(count, i + 1));
  const ms = samples.map((row) => row.elapsed).sort((a, b) => a - b);
  const lower = ms[ms.length / 2 - 1],
    upper = ms[ms.length / 2],
    p95 = ms[Math.ceil(ms.length * 0.95) - 1];
  assert.ok(lower !== undefined && upper !== undefined && p95 !== undefined);
  const peak = (key: keyof (typeof samples)[number]) => Math.max(...samples.map((row) => row[key]));
  console.info({
    人数: count,
    局数: samples.length,
    对局总毫秒: ms.reduce((a, b) => a + b, 0).toFixed(3),
    单局中位毫秒: ((lower + upper) / 2).toFixed(3),
    单局P95毫秒: p95.toFixed(3),
    回放总毫秒: samples.reduce((sum, row) => sum + row.replayMs, 0).toFixed(3),
    回合上界: peak("limit"),
    最多回合: peak("turns"),
    最多事件: peak("events"),
    最大状态字节: peak("peakState"),
    最大快照字节: peak("peakSnapshot"),
    最大快照首个种子: samples.findIndex((row) => row.peakSnapshot === peak("peakSnapshot")) + 1,
  });
}

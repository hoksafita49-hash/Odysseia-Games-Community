// 仅供开发验收。构建玩法包后运行，参数依次为起始种子、每种人数局数。无网络和外部账户。
import assert from "node:assert/strict";
import { checkCards } from "../dist/board.js";
import { deckSource, fenghuoEngine as engine, fenghuoVersion } from "../dist/index.js";

function sampler(seed) {
  let x = seed >>> 0;
  return (bound) => {
    assert(Number.isSafeInteger(bound) && bound > 0);
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    return Math.floor((x / 4294967296) * bound);
  };
}
function select(items, random) {
  return items[random(items.length)];
}
function subset(items, n, random) {
  const pool = [...items];
  const out = [];
  while (out.length < n) out.push(pool.splice(random(pool.length), 1)[0]);
  return out;
}
// 只从本人可见选项按固定抽样顺序取值，不读身份、牌堆或其他人的私有响应。
function intent(options, random) {
  const nonPass = options.filter((o) => o.type !== "pass" && o.type !== "end");
  const o = select(nonPass.length && random(10) > 0 ? nonPass : options, random);
  const count = (min, max) => min + random(max - min + 1);
  const cards = subset(o.ids, count(o.minCards, o.maxCards), random);
  const targets = o.pairs
    ? select(o.pairs, random)
    : subset(o.targets, count(o.minTargets, o.maxTargets), random);
  const action = { type: o.type, key: o.key, cards, targets };
  if (o.type === "order") action.split = random(cards.length + 1);
  return { action, skill: o.skill, face: o.face };
}

function simulate(seats, seed) {
  const random = sampler(seed);
  const choose = sampler(seed ^ 0x87564321);
  const gameId = `trial-${seats}-${seed}`;
  let now = 100;
  let state = engine.init({ gameId, seats, ruleVersion: fenghuoVersion }, { now, random }).state;
  let actions = 0,
    timeouts = 0,
    restores = 0,
    exits = 0;
  const heroes = new Set(),
    skills = new Set(),
    faces = new Set();
  function restore() {
    const saved = engine.snapshot(state);
    const recovered = engine.restore(JSON.parse(JSON.stringify(saved)));
    assert.deepEqual(recovered, state);
    assert.deepEqual(engine.timer(recovered), engine.timer(state));
    state = recovered;
    restores++;
  }
  try {
    for (let sequence = 1; sequence <= 6000; sequence++) {
      checkCards(state.board);
      const pub = engine.project(state, null);
      assert.equal(pub.self, null);
      assert.equal(pub.players.length, seats);
      for (const p of pub.players) {
        if (p.hero) heroes.add(p.hero);
        if (!p.dead && p.seat !== pub.lord && !pub.result) assert.equal(p.role, null);
      }
      if (pub.result) {
        assert.equal(heroes.size, seats);
        assert.equal(engine.timer(state), null);
        assert.deepEqual(engine.finish(state), pub.result);
        assert.ok(["lord", "rebel", "spy"].includes(pub.result.winner), pub.result.reason);
        assert.equal(pub.result.players.filter((p) => p.left).length, exits);
        for (const p of pub.result.players) {
          const camp = { R01: "lord", R02: "lord", R03: "rebel", R04: "spy" }[p.role];
          assert.equal(p.won, camp === pub.result.winner);
        }
        restore();
        assert.deepEqual(engine.finish(state), pub.result);
        return {
          winner: pub.result.winner,
          rounds: pub.round,
          actions,
          timeouts,
          restores,
          exits,
          heroes,
          skills,
          faces,
        };
      }
      if (sequence % 97 === 0 || (restores === 0 && pub.stage === "skill")) restore();
      const departed = pub.players.find((p) => p.dead && !p.left);
      if (departed && choose(2) === 0) {
        assert.equal(engine.project(state, departed.seat).self, null);
        const left = engine.leave(state, [departed.seat], { now, random });
        assert.ok(left);
        state = left.state;
        exits++;
        continue;
      }
      const timer = engine.timer(state);
      assert.ok(timer && timer.deadline > now);
      if (choose(15) === 0) {
        now = timer.deadline;
        state = engine.timeout(state, timer, { now, random }).state;
        timeouts++;
        continue;
      }
      const seatsToTry =
        pub.actor === null
          ? subset(
              pub.players.map((p) => p.seat),
              seats,
              choose,
            )
          : [pub.actor];
      let accepted = false;
      for (const seat of seatsToTry) {
        const mine = engine.project(state, seat);
        if (!mine.self?.actions.length) continue;
        const { action, skill, face } = intent(mine.self.actions, choose);
        const command = {
          gameId,
          expectedVersion: mine.baseVersion,
          actionId: `intent-${sequence}`,
          seat,
          action,
        };
        now = Math.min(now + 1, timer.deadline - 1);
        const step = engine.reduce(state, command, { now, random });
        assert.ok(step, `投影给出无法提交的操作 ${JSON.stringify(action)}`);
        state = step.state;
        assert.equal(engine.reduce(state, command, { now, random }), null);
        if (skill) skills.add(skill);
        if (face) faces.add(face);
        actions++;
        accepted = true;
        break;
      }
      assert.ok(accepted, "当前窗口没有可提交的操作");
    }
    throw new Error("超过单局脚本步数限制");
  } catch (e) {
    console.error(
      { seats, seed, actions, timeouts, stage: state.window?.stage, prompt: state.window?.prompt },
      e,
    );
    return null;
  }
}

const start = Number(process.argv[2] ?? 16001),
  count = Number(process.argv[3] ?? 10);
assert.ok(Number.isSafeInteger(start) && Number.isSafeInteger(count) && count > 0);
const results = [];
for (const seats of [5, 8]) {
  const r = {
    seats,
    start,
    count,
    failures: [],
    winners: { lord: 0, rebel: 0, spy: 0 },
    actions: 0,
    timeouts: 0,
    restores: 0,
    exits: 0,
    maxRounds: 0,
  };
  const heroes = new Set(),
    skills = new Set(),
    faces = new Set();
  for (let seed = start; seed < start + count; seed++) {
    const sample = simulate(seats, seed);
    if (!sample) {
      r.failures.push(seed);
      continue;
    }
    r.winners[sample.winner]++;
    for (const key of ["actions", "timeouts", "restores", "exits"]) r[key] += sample[key];
    r.maxRounds = Math.max(r.maxRounds, sample.rounds);
    for (const id of sample.heroes) heroes.add(id);
    for (const id of sample.skills) skills.add(id);
    for (const id of sample.faces) faces.add(id);
  }
  results.push({
    ...r,
    heroes: heroes.size,
    selectedSkills: [...skills].sort(),
    selectedFaces: faces.size,
  });
}
console.log(JSON.stringify({ ruleVersion: fenghuoVersion, deckSource, results }));
if (results.some((r) => r.failures.length)) process.exitCode = 1;

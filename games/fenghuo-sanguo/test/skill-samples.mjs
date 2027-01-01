// 使用两个独立的 Node 进程核对重启。快照只经标准输入传递，不在样例中落盘。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fenghuoVersion, fenghuoEngine as game } from "../dist/index.js";

function inspect(s, seat) {
  const pub = game.project(s, null);
  const mine = game.project(s, seat);
  const other = game.project(s, (seat + 1) % s.board.seats);
  assert.equal(pub.self, null);
  for (const v of [pub, mine, other]) {
    assert.equal(Object.hasOwn(v, "history"), false);
    for (const p of v.players) {
      if (!v.result && p.seat !== v.lord && p.seat !== v.self?.seat && !p.dead)
        assert.equal(p.role, null);
    }
  }
  return { pub, mine, other, timer: game.timer(s) };
}

if (process.argv[2] === "restore") {
  const { snapshot, seat } = JSON.parse(readFileSync(0, "utf8"));
  const s = game.restore(snapshot);
  process.stdout.write(JSON.stringify(inspect(s, seat)));
} else {
  for (const n of [5, 8]) generate(n);
}

function generate(seats) {
  const root = join("test-results", "fenghuo", "views", String(seats));
  mkdirSync(root, { recursive: true });
  const gameId = `fixture-${seats}`;
  let serial = 0;
  let seed = 0;
  let now = 1000;
  const random = (bound) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 4294967296) * bound);
  };
  // 选择主公能观星和出杀、下一席手中有闪的可复查种子。
  let s;
  function act(seat, key, cards = [], targets = [], split) {
    const o = game.project(s, seat).self.actions.find((x) => x.key === key);
    assert.ok(o);
    const action = { type: o.type, key, cards, targets };
    if (split !== undefined) action.split = split;
    const c = {
      gameId,
      seat,
      actionId: `sample-${serial++}`,
      expectedVersion: s.board.version,
      action,
    };
    const step = game.reduce(s, c, { now: ++now, random });
    assert.ok(step);
    s = step.state;
  }
  function capture(name, seat) {
    const before = inspect(s, seat);
    const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), "restore"], {
      input: JSON.stringify({ snapshot: game.snapshot(s), seat }),
      encoding: "utf8",
      windowsHide: true,
      timeout: 15000,
    });
    if (child.error) throw child.error;
    assert.equal(child.status, 0, child.stderr);
    const after = JSON.parse(child.stdout);
    assert.deepEqual(after, before);
    for (const audience of ["pub", "mine", "other"]) {
      writeFileSync(
        join(root, `${name}-${audience}.json`),
        `${JSON.stringify(after[audience], null, 2)}\n`,
        { flag: "w" },
      );
    }
  }
  for (let i = 1; i <= 2000; i++) {
    seed = i;
    s = game.init({ gameId, seats, ruleVersion: fenghuoVersion }, { now, random }).state;
    const { lord, pile } = s.board;
    if (
      !s.board.players[lord].candidates.includes("H16") ||
      !pile.slice(0, 4).some((c) => c.artId === "C01") ||
      !pile.slice(4, 8).some((c) => c.artId === "C04")
    )
      continue;
    const first = (lord + 1) % seats;
    capture("01-lord", lord);
    act(lord, "choose:H16");
    capture("02-candidates", first);
    const order = [];
    for (let j = 1; j < seats; j++) {
      const player = (lord + j) % seats;
      const options = game.project(s, player).self.actions;
      const candidate = options.find((o) => !["H18", "H30", "H47", "H43"].includes(o.hero));
      assert.ok(candidate);
      order.push(candidate.hero);
      act(player, candidate.key);
    }
    act(lord, "invoke");
    capture("03-private-order", lord);
    const cards = game.project(s, lord).self.privateCards.map((c) => c.id);
    act(lord, "hero:guanxing", cards.reverse(), [], 3);
    capture("04-play", lord);
    const slash = game
      .project(s, lord)
      .self.actions.find((o) => o.type === "play" && o.face === "C01");
    assert.ok(slash);
    act(lord, slash.key, slash.ids, [first]);
    assert.equal(s.window.stage, "respond");
    capture("05-response", first);
    const dodge = game
      .project(s, first)
      .self.actions.find((o) => o.type === "respond" && o.face === "C04");
    assert.ok(dodge);
    const waiting = game.snapshot(s);
    const hp = s.board.players[first].hp;
    act(first, "pass");
    assert.equal(s.board.players[first].hp, hp - 1);
    capture("06-after-hit", lord);
    s = game.restore(waiting);
    act(first, dodge.key, dodge.ids);
    assert.equal(s.board.players[first].hp, hp);
    capture("07-after-dodge", s.window.actor ?? lord);
    console.log(JSON.stringify({ seats, seed: i, lord, order, root, restored: 7, views: 21 }));
    return;
  }
  throw new Error("未找到可复查的观星开局");
}

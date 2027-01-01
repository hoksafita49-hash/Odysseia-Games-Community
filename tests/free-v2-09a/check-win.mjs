// Node 24。正式引擎、免费房与内存日志，无监听、无外部时钟。
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { m1Fixture } from "../free-v2-15/check-entries.mjs";
import { harness, mj } from "../free-v2-15/check-support.mjs";
import { launchPort } from "../free-v2-15/launch-port.mjs";

const plan = { game: "m1", count: 4 };
const port = launchPort(plan, mj);
function start(swaps) {
  // 恒等排列下庄前三轮各有四张同面。其余只给洗牌器指定必要的交换下标。
  let dealer = true;
  return mj.m1Free.init(randomUUID(), {
    now: 0,
    random(n) {
      if (dealer) {
        dealer = false;
        return 0;
      }
      return swaps[n - 1] ?? n - 1;
    },
  }).state;
}

test("M16 只投影正式自摸的公开终版和胜席，原号重读及停机恢复一致", async () => {
  const h = harness(plan, mj);
  const r = h.seed(start({ 52: 49 }), 0);
  const rooms = await h.open();
  for (const m of r.members) await rooms.presence(m.id, true);
  const owner = r.members[0];
  const turn = rooms.view(owner.id);
  const action = turn.frame.view.mine.actions.find((a) => a.kind === "self");
  assert.ok(action);
  assert.equal("mahjongWin" in turn, false);
  const request = {
    type: "act",
    roomId: r.id,
    gameId: r.gameId,
    expectedVersion: turn.stateVersion,
    actionId: randomUUID(),
    action,
  };
  const submit = () => rooms.command(owner, request, () => true);
  const reply = await submit();
  assert.ok(reply.ok);
  assert.equal(reply.room.version, turn.version + 1);
  const expected = { kind: "self", version: turn.stateVersion + 1, seats: [0] };
  const check = (api) => {
    for (const m of r.members) {
      const end = api.view(m.id);
      assert.equal(end.phase, "finished");
      assert.equal(end.summary, m.seat === 0 ? "胡牌获胜" : "未胡牌，本局落败");
      assert.deepEqual(end.mahjongWin, expected);
      assert.equal("frame" in end, false);
    }
  };
  check(rooms);
  assert.deepEqual(await submit(), reply);
  await rooms.pause();
  const restored = await h.open();
  check(restored);
  await restored.pause();
});

function play(state, seat, kind) {
  const { view } = mj.m1Free.project(state, seat, state.now);
  const action = view.mine.actions.find((a) =>
    a.kind === "respond" ? a.choice.kind === kind : a.kind === kind,
  );
  assert.ok(action);
  return mj.standardEngine.reduce(
    state,
    { gameId: view.gameId, expectedVersion: view.version, seat, actionId: randomUUID(), action },
    { now: state.now + 1 },
  ).state;
}

function expire(state) {
  const timer = port.timer(state);
  return port.timeout(state, timer, { now: timer.deadline }).state;
}

test("私锁过牌不增公开版，下一席自摸使用公开终版", () => {
  let s = m1Fixture().discard(start({ 53: 50 }), 0, 12);
  assert.ok(mj.m1Free.project(s, 1, s.now).view.mine.actions.some((a) => a.choice.kind === "win"));
  s = play(s, 1, "pass");
  assert.equal(port.version(s), 2);
  assert.equal(port.snapshot(s).stateVersion, 3);
  s = play(expire(s), 1, "self");
  assert.equal(port.snapshot(s).stateVersion, 5);
  assert.deepEqual(port.mahjongWin(port.finish(s)), { kind: "self", version: 4, seats: [1] });
});

test("杠补自摸只发 M16，暗杠本身和来源矛盾均无事件", () => {
  const s = play(start({ 135: 53, 50: 35, 49: 19 }), 0, "concealedKong");
  assert.equal(port.mahjongWin(port.finish(s)), null);
  const result = port.finish(play(s, 0, "self"));
  assert.equal(result.theory.wins[0].source, "kongDraw");
  assert.deepEqual(port.mahjongWin(result), { kind: "self", version: 3, seats: [0] });
  assert.equal(port.mahjongWin({ ...result, winners: [1] }), null);
  assert.equal(port.mahjongWin({ ...result, mode: "coins" }), null);
  result.theory.wins[0].source = "rob";
  assert.equal(port.mahjongWin(result), null);
});

test("真实点炮单胡、双响和全离终局保留原摘要，不触发自摸或抢杠胡", async () => {
  const s = start({});
  const tile = mj.m1Free.project(s, 0, 0).view.mine.hand.concealed.find((t) => mj.faceOf(t) === 12);
  const offer = mj.standardEngine.reduce(
    s,
    {
      gameId: port.id(s),
      expectedVersion: 1,
      seat: 0,
      actionId: randomUUID(),
      action: { kind: "discard", tile },
    },
    { now: 1 },
  ).state;
  const first = play(offer, 1, "win");
  const single = expire(first);
  assert.deepEqual(port.finish(single).winners, [1]);
  const won = expire(play(first, 2, "win"));
  assert.deepEqual(port.finish(won).winners, [1, 2]);
  const left = port.leave(s, [0, 1, 2, 3], { now: 1 }).state;
  assert.equal(port.finish(left).reason, "abandoned");
  for (const end of [single, won, left]) {
    const h = harness(plan, mj);
    const r = h.seed(end, end.now);
    const rooms = await h.open();
    for (const m of r.members) {
      const view = rooms.view(m.id);
      assert.equal(view.phase, "finished");
      assert.equal(view.summary, port.summary(port.finish(end), m.seat));
      if (end === won) {
        assert.deepEqual(view.mahjongWin, {
          kind: "discard",
          source: 0,
          version: 3,
          seats: [1, 2],
        });
      } else assert.equal("mahjongWin" in view, false);
    }
    await rooms.pause();
  }
});

function robWindow() {
  // 沿用引擎的抢杠判例，庄家首弃后也听同一张。先让席 1 碰，等其下次摸牌再补杠。
  const m = m1Fixture();
  const initial = m.fixture(
    [[2, ...m.B], [2, 2, 2, 27], m.B, m.C],
    {},
    { gameId: randomUUID(), mode: "free" },
  );
  const pong = expire(play(m.discard(initial, 0, 2), 1, "pong"));
  let state = expire(m.discard(pong, 1, 27));
  for (let i = 0; i < 3; i++) state = expire(expire(state));
  return play(state, 1, "addedKong");
}

test("M19 核整批，混入点炮、番项缺失、胡张不同或来源席混入均不发布", () => {
  const result = port.finish(expire(play(play(robWindow(), 3, "win"), 2, "win")));
  const { theory } = result;
  const [first, second] = theory.wins;
  assert.deepEqual(port.mahjongWin(result)?.seats, [2, 3]);
  for (const change of [
    { source: "discard" },
    { source: "kongDiscard" },
    { fan: {} },
    { face: theory.face + 1 },
  ]) {
    const wins = [first, { ...second, ...change }];
    assert.equal(port.mahjongWin({ ...result, theory: { ...theory, wins } }), null);
  }
  assert.equal(port.mahjongWin({ ...result, theory: { ...theory, sourceSeat: 2 } }), null);
  assert.equal(
    port.mahjongWin({ ...result, winners: [2, 2], theory: { ...theory, wins: [first, first] } }),
    null,
  );
});

function discardWindow(source) {
  // 首席弃牌可三响；若先打一张别的牌并收窗，则下一席弃同面可双响。
  const s = start({});
  const turn = source === 0 ? s : expire(play(s, 0, "discard"));
  return m1Fixture().discard(turn, source, 12);
}

test("M32 必须同一放铳者、同一胡张、每个胜席恰好对应本批一笔付款", () => {
  const end = expire(play(play(discardWindow(1), 3, "win"), 2, "win"));
  const result = port.finish(end);
  assert.deepEqual(result.winners, [2, 3]);
  assert.deepEqual(port.mahjongWin(result), {
    kind: "discard",
    source: 1,
    version: 5,
    seats: [2, 3],
  });
  const { theory } = result;
  const [a, b] = theory.transfers;
  const [first, second] = theory.wins;
  for (const patch of [
    { sourceSeat: 0 },
    { sourceSeat: 3 },
    { transfers: [a] },
    { transfers: [a, a] },
    { transfers: [a, { ...b, from: 0 }] },
    { transfers: [a, { ...b, eventId: "另一批" }] },
    { wins: [first, { ...second, face: theory.face + 1 }] },
    { wins: [first, { ...second, fan: { ...second.fan, 抢杠: 1 } }] },
    { wins: [first, { ...second, fan: { ...second.fan, 杠上炮: 1 } }] },
    { wins: [first, { ...second, source: "rob" }] },
    { wins: [first, { ...second, source: "kongDiscard" }] },
  ]) {
    assert.equal(port.mahjongWin({ ...result, theory: { ...theory, ...patch } }), null);
  }
});

function kongDiscardWindow() {
  return m1Fixture().discard(play(start({}), 0, "concealedKong"), 0, 12);
}

test("M32 杠上炮逐席核对同批裁决，公开弃牌多响仅标放铳席、公开终版与胜席", () => {
  const first = play(kongDiscardWindow(), 1, "win");
  assert.equal(port.mahjongWin(port.finish(expire(first))), null);
  const result = port.finish(expire(play(first, 2, "win")));
  const { theory } = result;
  assert.deepEqual(
    theory.wins.map((w) => w.source),
    ["kongDiscard", "kongDiscard"],
  );
  assert.deepEqual(port.mahjongWin(result), {
    kind: "discard",
    source: 0,
    version: 4,
    seats: [1, 2],
  });
  const [a, b] = theory.wins;
  const [p, q] = theory.transfers;
  for (const change of [
    { source: "discard" },
    { fan: {} },
    { fan: { 杠上炮: 2 } },
    { fan: { ...b.fan, 抢杠: 1 } },
    { fan: { ...b.fan, 杠上花: 1 } },
    { fan: { ...b.fan, 自摸: 1 } },
    { face: theory.face + 1 },
  ]) {
    const wins = [a, { ...b, ...change }];
    assert.equal(port.mahjongWin({ ...result, theory: { ...theory, wins } }), null);
  }
  for (const transfers of [
    [p, { ...q, from: 3 }],
    [p, { ...q, eventId: "另一批" }],
    [p, { ...q, weight: q.weight + 1 }],
  ]) {
    assert.equal(port.mahjongWin({ ...result, theory: { ...theory, transfers } }), null);
  }
});

for (const { count, kind, source, kong } of [
  ...[0, 1, 2, 3].map((count) => ({ count, kind: "rob", source: 1 })),
  { count: 2, kind: "discard", source: 1 },
  { count: 3, kind: "discard", source: 0 },
  ...[2, 3].map((count) => ({ count, kind: "discard", source: 0, kong: true })),
]) {
  const rob = kind === "rob";
  const label = rob ? "M19 抢杠窗" : kong ? "M32 杠上炮" : "M32 弃牌窗";
  test(`${label} ${count} 家胡，私锁不提前揭晓，收窗只发已裁定的整批`, async () => {
    const state = rob ? robWindow() : kong ? kongDiscardWindow() : discardWindow(source);
    const h = harness(plan, mj);
    const r = h.seed(state, state.now);
    let rooms = await h.open();
    for (const m of r.members) await rooms.presence(m.id, true);
    const views = () => r.members.map((m) => rooms.view(m.id));
    let start = views()[source];
    assert.deepEqual(start.frame.view.offer, { kind, source, face: rob ? 2 : 12 });
    const { deadline } = start.frame.clock;
    assert.equal(deadline - state.now, 6000);
    const seats = [3, 2, 1, 0].filter((i) => i !== source);
    const winners = seats.slice(0, count).reverse();
    for (const seat of seats) {
      const before = views();
      const choice = { kind: winners.includes(seat) ? "win" : "pass" };
      const request = {
        type: "act",
        actionId: randomUUID(),
        gameId: r.gameId,
        roomId: r.id,
        expectedVersion: start.stateVersion,
        action: { kind: "respond", choice },
      };
      const submit = () => rooms.command(r.members[seat], request, () => true);
      const reply = await submit();
      if (!before[seat].frame.view.mine.actions.length) {
        assert.equal(choice.kind, "pass");
        assert.equal(reply.ok, false);
        assert.deepEqual(views(), before);
        continue;
      }
      assert.ok(reply.ok);
      assert.deepEqual(reply.room.frame.view.mine.locked, choice);
      assert.deepEqual(await submit(), reply);
      for (const [i, room] of views().entries()) {
        if (i !== seat) assert.deepEqual(room, before[i]);
        assert.equal(room.version, start.version);
        assert.equal(room.stateVersion, start.stateVersion);
        assert.equal("mahjongWin" in room, false);
      }
      if (count === 2 && seat === 3) {
        // 首家锁胡后原席恢复，私锁只归本人，原截止和公开窗号不变。
        await rooms.pause();
        rooms = await h.open();
        for (const m of r.members) await rooms.presence(m.id, true);
        const recovered = views();
        assert.ok(recovered[source].epoch > start.epoch);
        for (const [i, room] of recovered.entries()) {
          assert.equal(room.frame.clock.deadline, deadline);
          assert.equal(room.stateVersion, start.stateVersion);
          assert.deepEqual(room.frame.view.mine.locked, i === seat ? choice : null);
          assert.equal("mahjongWin" in room, false);
        }
        assert.deepEqual((await submit()).room, recovered[seat]);
        start = recovered[source];
      }
    }
    // 同毫秒收齐，服务端在开窗 600ms 后裁决，公开倒计时仍保留原 6 秒。
    const closeAt = state.now + 600;
    h.set(closeAt - 1);
    await rooms.pulse();
    for (const room of views()) {
      assert.equal(room.phase, "playing");
      assert.equal(room.frame.clock.deadline, deadline);
      assert.equal(room.frame.view.seconds, 6);
      assert.deepEqual(room.frame.view.offer, start.frame.view.offer);
      assert.equal("mahjongWin" in room, false);
    }
    h.set(closeAt);
    await rooms.pulse();
    const expected = {
      kind,
      ...(rob ? {} : { source }),
      version: start.stateVersion + 1,
      seats: winners,
    };
    for (const room of views()) {
      assert.equal(room.version, start.version + 1);
      if (!count) {
        assert.equal(room.phase, "playing");
        assert.equal(room.frame.view.melds[1][0].kind, "addedKong");
        assert.equal("mahjongWin" in room, false);
      } else {
        assert.equal(room.phase, "finished");
        assert.equal("frame" in room, false);
        assert.deepEqual(room.mahjongWin, expected);
      }
    }
    await rooms.pause();
    if (count === 2) {
      const resumed = await h.open();
      for (const m of r.members) assert.deepEqual(resumed.view(m.id).mahjongWin, expected);
      await resumed.pause();
    }
  });
}

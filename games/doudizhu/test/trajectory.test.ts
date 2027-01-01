import { expect, it } from "vitest";
import {
  type Action,
  type Command,
  doudizhuEngine as game,
  legalActions,
  rank,
  type Seat,
  type State,
  seats,
} from "../src/index.js";
import { cards, ctx, fixture, input, need } from "./fixtures.js";

// 先用本人手牌把固定判例落到实体。仅测试端查询服务端枚举，投影中不加入候选。
function select(s: State, seat: Seat, intent: string | boolean, now: number): Action {
  const view = game.project(s, seat);
  const { hand } = need(view.self);
  const wanted = typeof intent === "string" ? cards(intent).map(rank) : [];
  const pool = [...hand];
  const ids = wanted.map((point) => {
    const i = pool.findIndex((id) => rank(id) === point);
    if (i < 0) throw new Error("本人投影中缺少指定牌");
    return need(pool.splice(i, 1)[0]);
  });
  for (const action of legalActions(s, seat, now)) {
    if (action.type === "play") {
      if (action.cards.length === ids.length && action.cards.every((id) => ids.includes(id)))
        return action;
    } else if (action.type === "pass") {
      if (intent === "") return action;
    } else if (action.type === view.phase && action.yes === intent) return action;
  }
  throw new Error(`${view.gameId} 第 ${view.version} 版缺少动作 ${intent}`);
}

function restore(s: State) {
  return game.restore(JSON.parse(JSON.stringify(game.snapshot(s))));
}

function trace(initial: State) {
  let state = initial;
  let uninterrupted = initial;
  let now = 0;
  const view = (seat: Seat | null = null) => game.project(state, seat);
  const timer = () => need(game.timer(state));

  // 每一步都从前一断点恢复后重做，对照不中断分支的事件、时钟、逐席投影与结果。
  function step(apply: (s: State) => ReturnType<typeof game.reduce>) {
    const checkpoint = game.snapshot(state);
    const resumed = restore(state);
    const live = need(apply(uninterrupted));
    uninterrupted = live.state;
    const replay = need(apply(resumed));
    expect(game.snapshot(state)).toEqual(checkpoint);
    expect(replay.events).toEqual(live.events);
    expect(replay.events.map((e) => e.seq)).toEqual(
      live.events.map((_, i) => checkpoint.eventSeq + i + 1),
    );
    state = replay.state;
    expect(game.timer(state)).toEqual(game.timer(live.state));
    expect(game.finish(state)).toEqual(game.finish(live.state));
    const shared = view();
    expect(shared.self).toBeNull();
    expect(shared).not.toHaveProperty("legalActions");
    expect(shared).not.toHaveProperty("actions");
    expect(shared).toEqual(game.project(live.state, null));
    for (const seat of seats) {
      const own = view(seat);
      expect(own).toEqual(game.project(live.state, seat));
      expect({ ...own, self: null }).toEqual(shared);
      if (own.self) {
        expect(own.self.seat).toBe(seat);
        expect(own.self.hand).toHaveLength(shared.counts[seat]);
      }
    }
  }

  function reject(cmd: Command, oldClock?: ReturnType<typeof timer>) {
    const before = game.snapshot(state);
    const random = (): number => {
      throw new Error("拒绝动作时不得消耗随机值");
    };
    if (oldClock) {
      expect(oldClock.windowId).not.toBe(timer().windowId);
      expect(timer()).toEqual({ ...oldClock, windowId: timer().windowId });
      expect(game.timeout(state, oldClock, { now: oldClock.deadline, random })).toBeNull();
    }
    expect(game.reduce(state, cmd, { now, random })).toBeNull();
    expect(game.snapshot(state)).toEqual(before);
  }

  function send(seat: Seat, intent: string | boolean) {
    now += 100;
    const before = view(seat);
    const cmd: Command = {
      gameId: before.gameId,
      seat,
      expectedVersion: before.version,
      actionId: `动作-${now}`,
      action: select(state, seat, intent, now),
    };
    const { action } = cmd;
    const publicBefore = view();
    step((s) => game.reduce(s, cmd, ctx(now)));
    reject(cmd);
    if (action.type === "double") {
      expect(view()).toEqual(publicBefore);
      expect(view(seat).self?.choice).toBe(intent);
    } else {
      expect(view().version).toBe(before.version + 1);
    }
    if (action.type === "play") {
      expect(view().table).toMatchObject({ seat, cards: action.cards });
      const remaining = need(before.self).hand.filter((id) => !action.cards.includes(id));
      expect(view(seat).self?.hand ?? []).toEqual(remaining);
    }
    return cmd;
  }

  function reveal() {
    const clock = timer();
    now = clock.deadline;
    step((s) => game.timeout(s, clock, ctx(now)));
    expect(game.timeout(state, clock, ctx(now))).toBeNull();
  }

  function result() {
    const end = restore(state);
    expect(game.timer(end)).toBeNull();
    const report = need(game.finish(end));
    expect(game.finish(state)).toEqual(report);
    expect(report).toMatchObject({
      seatOrder: [0, 1, 2],
      amountKind: "weight",
      denominator: "1",
      reason: "empty",
      history: view().history,
    });
    const net = [0, 0, 0];
    for (const edge of report.edges) {
      net[edge.from] = need(net[edge.from]) - Number(edge.numerator);
      net[edge.to] = need(net[edge.to]) + Number(edge.numerator);
    }
    expect(net.map(String)).toEqual(report.netNumerators);
    for (const seat of seats) {
      expect(game.project(end, seat).self).toBeNull();
      expect(legalActions(end, seat, now).next().done).toBe(true);
    }
    return report;
  }

  return { view, timer, send, reject, reveal, result };
}

// A、B、C 为判例中的地主、加倍农民、另一农民。平移首叫席，不改变锁定的原座序。
function opening(initial: State, a: Seat, b: Seat, c: Seat) {
  const t = trace(initial);
  t.send(a, true);
  t.send(b, true);
  t.send(c, false);
  t.send(a, true);
  expect(t.view()).toMatchObject({ phase: "double", landlord: a, actor: null });
  const clock = t.timer();
  t.send(c, false);
  t.send(b, true);
  t.send(a, false);
  expect(t.timer()).toEqual(clock);
  t.reveal();
  expect(t.view()).toMatchObject({ phase: "play", actor: a, table: null });
  return t;
}

it("D01 平移到 1 号地主，飞机带单、两过重领、春天", () => {
  const t = opening(
    fixture("", "3334445556667788999X", "", 1, { ...input, gameId: "D01-1" }),
    1,
    2,
    0,
  );
  t.send(1, "3334445556667788");
  t.send(2, "");
  t.send(0, "");
  expect(t.view()).toMatchObject({ table: null, actor: 1 });
  t.send(1, "999X");
  const r = t.result();
  expect(r).toMatchObject({
    spring: "spring",
    finisher: 1,
    plays: [0, 2, 0],
    netNumerators: ["-8", "24", "-16"],
  });
  expect(r.edges.map((e) => [e.from, e.to, e.raw, e.capped])).toEqual([
    [0, 1, 8, 8],
    [2, 1, 16, 16],
  ]);
});

it("D02 平移到 2 号地主，农民压单、重领走完反春，权重反向", () => {
  const t = opening(
    fixture("43334445556667788", "", "3", 2, { ...input, gameId: "D02-2", clock: "relaxed" }),
    2,
    0,
    1,
  );
  t.send(2, "3");
  t.send(0, "4");
  t.send(1, "");
  t.send(2, "");
  t.send(0, "3334445556667788");
  const r = t.result();
  expect(r.history.flatMap((f) => (f.type === "play" ? [[f.seat, f.pattern.kind]] : []))).toEqual([
    [2, "single"],
    [0, "single"],
    [0, "planeSingles"],
  ]);
  expect(r).toMatchObject({
    spring: "reverseSpring",
    finisher: 0,
    plays: [2, 0, 1],
    netNumerators: ["16", "8", "-24"],
  });
  expect(r.edges.map((e) => [e.from, e.to, e.raw, e.capped])).toEqual([
    [2, 0, 16, 16],
    [2, 1, 8, 8],
  ]);
});

it("D04 农民压过后地主炸弹、王炸走完，无春，逐边封顶", () => {
  const t = opening(
    fixture("5", "", "333456789TJQKA2222XY", 2, { ...input, gameId: "D04-2" }),
    2,
    0,
    1,
  );
  t.send(2, "3");
  t.send(0, "5");
  t.send(1, "");
  for (const text of ["2222", "456789TJQKA", "33"]) {
    t.send(2, text);
    t.send(0, "");
    t.send(1, "");
  }
  t.send(2, "XY");
  const r = t.result();
  expect(r).toMatchObject({
    spring: null,
    finisher: 2,
    plays: [1, 0, 5],
    netNumerators: ["-16", "-16", "32"],
  });
  expect(r.edges.map((e) => [e.from, e.to, e.raw, e.capped])).toEqual([
    [0, 2, 32, 16],
    [1, 2, 16, 16],
  ]);
  const bombs = r.history.flatMap((f) =>
    f.type === "play" && ["bomb", "rocket"].includes(f.pattern.kind) ? [f.id] : [],
  );
  expect(bombs).toHaveLength(2);
  for (const edge of r.edges) expect(edge.factorSources.slice(-2)).toEqual(bombs);
});

it("两局同席同窗：末次不叫、重发后首叫与首抢均隔离旧局命令和计时器", () => {
  const start = (gameId: string) => trace(fixture("Y", "", "", 2, { ...input, gameId }));
  const old = start("前局"),
    current = start("新局");
  for (const t of [old, current]) {
    t.send(2, false);
    t.send(0, false);
    expect(t.view()).toMatchObject({ deal: 1, first: 2, actor: 1, version: 3 });
    expect(t.view(0).self?.hand).toContain(53);
  }

  // 请求号在各局按相同的逻辑时间生成，只有局号和计时窗标识不同。
  function across(seat: Seat, yes: boolean) {
    const clock = old.timer();
    const cmd = old.send(seat, yes);
    current.reject(cmd, clock);
    const accepted = current.send(seat, yes);
    expect(accepted).toEqual({ ...cmd, gameId: "新局" });
  }

  across(1, false);
  expect(current.view()).toMatchObject({
    deal: 2,
    first: 0,
    actor: 0,
    phase: "call",
    version: 4,
    bottom: null,
    counts: [17, 17, 17],
  });
  expect(current.view(0).self?.hand).not.toContain(53);
  across(0, true);
  expect(current.view()).toMatchObject({ actor: 1, candidate: 0, phase: "rob", version: 5 });
  across(1, true);
  expect(current.view()).toMatchObject({ actor: 2, candidate: 1, phase: "rob", version: 6 });
  current.send(2, false);
  current.send(0, true);
  const v = current.view();
  expect(v).toMatchObject({
    phase: "double",
    version: 8,
    landlord: 0,
    bottom: [51, 52, 53],
    counts: [20, 17, 17],
  });
  expect(v.history.map((f) => f.type)).toEqual([
    "deal",
    "call",
    "call",
    "call",
    "deal",
    "call",
    "rob",
    "rob",
    "rob",
    "landlord",
  ]);
  expect(v.multipliers.map((m) => m.raw)).toEqual([4, 4]);
});

it("03 交互轨迹：同版明确拒绝后重选，实体 5 压 0，两过清台", () => {
  const t = trace(fixture("34", "", "4", 0, { ...input, gameId: "交互", mode: "free" }));
  t.send(0, true);
  t.send(1, false);
  t.send(2, false);
  const open = t.view();
  expect(open).toMatchObject({ phase: "double", actor: null, version: 4 });
  expect(open.multipliers.map((m) => m.raw)).toEqual([1, 1]);
  t.send(2, false);
  expect(t.view(2).self?.choice).toBe(false);
  expect(t.view(0).self?.choice).toBeNull();
  t.send(0, true);
  t.send(1, true);
  expect(t.view()).toEqual(open);
  t.reveal();

  const lead = t.view(0);
  expect(lead).toMatchObject({ phase: "play", actor: 0, version: 5, table: null });
  expect(lead.multipliers.map((m) => m.capped)).toEqual([4, 2]);
  expect(lead.self?.hand).toEqual(expect.arrayContaining([4, 0]));
  const invalid: Command = {
    gameId: lead.gameId,
    seat: 0,
    actionId: "异点两张",
    expectedVersion: lead.version,
    action: { type: "play", cards: [4, 0] },
  };
  t.reject(invalid);
  expect(t.view(0)).toEqual(lead);
  const retry = t.send(0, "3");
  expect(retry.actionId).not.toBe(invalid.actionId);
  expect(retry).toMatchObject({ expectedVersion: 5, action: { type: "play", cards: [0] } });
  t.send(1, "");
  expect(t.send(2, "4").action).toEqual({ type: "play", cards: [5] });
  expect(t.view(0)).toMatchObject({
    actor: 0,
    version: 8,
    counts: [19, 17, 16],
    table: { seat: 2, cards: [5] },
  });
  expect(t.view(0).self?.hand).not.toContain(0);
  t.send(0, "");
  t.send(1, "");
  expect(t.view()).toMatchObject({ actor: 2, version: 10, table: null });
});

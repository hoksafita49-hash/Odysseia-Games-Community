import { expect, it } from "vitest";
import {
  fuseRound as game,
  type RoundAction,
  type RoundSnapshot,
  type RoundState,
  roundKinds,
  roundVersion,
} from "../src/index.js";
import { seeded } from "./seed.js";
import { failRandom } from "./table.js";

function start(seed: number, seats = 3) {
  return game.init(
    { gameId: "工坊验证", ruleVersion: roundVersion, seats },
    { now: 0, random: seeded(seed) },
  ).state;
}
const view = game.project;
function command(
  s: RoundState,
  seat: number,
  kind: RoundAction["type"],
  filter: (a: RoundAction) => boolean = () => true,
) {
  const v = view(s, seat);
  const action = v.self?.actions.find((a) => a.type === kind && filter(a));
  if (!action || v.baseVersion === null) throw new Error(`席位 ${seat} 无合法 ${kind}`);
  return {
    gameId: v.gameId,
    seat,
    action,
    expectedVersion: v.baseVersion,
    actionId: `指令-${s.history.length}-${seat}`,
  };
}
function check(s: RoundState) {
  const b = s.board;
  const pending = Number(b.stage.type === "defuse" || b.stage.type === "reinsert");
  const all = [...b.deck, ...b.spent, ...b.players.flatMap((p) => p.hand.map((c) => c.kind))];
  if (pending) all.push("bomb");
  const n = b.players.length;
  const counts = [n - 1, n + 2, n + 1, n, n, n, n, n, n, n, n];
  expect(roundKinds.map((k) => all.filter((c) => c === k).length)).toEqual(counts);
  expect(b.deck.filter((c) => c === "bomb").length + pending).toBe(
    Math.max(0, b.players.filter((p) => !p.out).length - 1),
  );
  expect(view(s, null).self).toBeNull();
}
function recover(s: RoundState) {
  const copy = game.restore(JSON.parse(JSON.stringify(game.snapshot(s))));
  expect(copy).toStrictEqual(s);
  check(copy);
  for (const i of [null, ...s.board.players.keys()])
    expect(view(copy, i)).toStrictEqual(view(s, i));
  return copy;
}
function act(
  s: RoundState,
  seat: number,
  kind: RoundAction["type"],
  filter?: (a: RoundAction) => boolean,
) {
  const cmd = command(s, seat, kind, filter);
  const ctx = { now: s.board.now + 1, random: seeded(100) };
  const step = game.reduce(s, cmd, ctx);
  if (!step) throw new Error("拒绝了本人合法操作");
  const copy = recover(step.state);
  expect(game.reduce(copy, cmd, { now: copy.board.now, random: failRandom })).toBeNull();
  return copy;
}

it("二至五席按完整牌表发牌，起手、暗堆、先手与重连可复现", () => {
  for (const n of [2, 3, 4, 5]) {
    const first = new Set<number>();
    for (let seed = 1; seed <= 16; seed++) {
      const s = start(seed, n);
      check(s);
      const v = view(s, null);
      if (v.actor === null) throw new Error("缺少先手");
      first.add(v.actor);
      expect(v.remaining).toBe(3 * n + 2);
      expect(v.bombs).toBe(n - 1);
      expect(v.deadline).toBe(30000);
      expect(v.direction).toBe(1);
      expect(s.board.deck.filter((k) => k === "defuse")).toHaveLength(2);
      for (const p of s.board.players) {
        expect(p.hand).toHaveLength(8);
        expect(p.hand.filter((c) => c.kind === "defuse")).toHaveLength(1);
        expect(p.hand.some((c) => c.kind === "bomb")).toBe(false);
      }
      if (seed === 1) expect(recover(s)).toStrictEqual(start(seed, n));
    }
    expect(first.size).toBe(n);
  }
  for (const n of [1, 2.5, 6]) expect(() => start(1, n)).toThrow();
});

it("透视和预言只给本人，交换全部剩余手牌后可继续，洗牌清除侦查", () => {
  const s = act(act(start(2), 0, "peek"), 0, "predict");
  expect(view(s, 0).self?.peek).toEqual(["request", "predict", "shuffle"]);
  expect(view(s, 0).self?.prediction).toEqual({ depth: 4 });
  for (const seat of [1, 2]) {
    expect(view(s, seat).self?.peek).toBeNull();
    expect(view(s, seat).self?.prediction).toBeNull();
  }
  const shuffled = act(s, 0, "shuffle");
  expect(view(shuffled, 0).self?.peek).toBeNull();
  expect(view(shuffled, 0).self?.prediction).toBeNull();
  const open = act(s, 0, "swap");
  const next = act(open, 0, "swap-target", (a) => "target" in a && a.target === 1);
  expect(view(next, 0).self?.hand).toEqual(view(s, 1).self?.hand);
  expect(view(next, 1).self?.hand).toEqual(view(s, 0).self?.hand.filter((c) => c.kind !== "swap"));
  expect(view(next, 0).self?.prediction).toEqual({ depth: 4 });
  expect(view(next, 1).self?.prediction).toBeNull();
  expect(view(next, 0).actor).toBe(0);
  expect(view(next, null).discard).toBe("swap");
  const reversed = act(s, 0, "reverse");
  expect(view(reversed, null)).toMatchObject({ direction: -1, actor: 2 });
  expect(view(reversed, 0).self?.peek).toBeNull();
});

it("抽底遇险、拆除与本人秘密回插分窗，每个间隙都可选且合法揭示前不可区分", () => {
  const bomb = act(start(1), 1, "bottom");
  expect(view(bomb, null)).toMatchObject({
    stage: "defuse",
    deadline: 15001,
    bombs: 1,
    remaining: 10,
  });
  const choice = act(bomb, 1, "defuse");
  const v = view(choice, 1);
  expect(v.deadline).toBe(15002);
  const positions = Array.from({ length: 11 }, (_, i) => i + 1);
  expect(v.self?.actions).toEqual(positions.map((position) => ({ type: "reinsert", position })));
  for (const seat of [null, 0, 2]) {
    const other = view(choice, seat);
    expect(other.self?.actions ?? []).toEqual([]);
    expect(JSON.stringify(other)).not.toContain('"position"');
  }
  const cmd = command(choice, 1, "reinsert");
  for (const bad of [
    { ...cmd, seat: 0 },
    ...[0, 1.5, 12].map((position) => ({
      ...cmd,
      action: { type: "reinsert" as const, position },
    })),
  ])
    expect(game.reduce(choice, bad, { now: 3, random: failRandom })).toBeNull();
  const branches = positions.map((i) =>
    act(choice, 1, "reinsert", (a) => a.type === "reinsert" && a.position === i),
  );
  const reference = branches[0];
  if (!reference) throw new Error("缺少回插分支");
  for (const [i, branch] of branches.entries()) {
    expect(branch.board.deck).toEqual([
      ...choice.board.deck.slice(0, i),
      "bomb",
      ...choice.board.deck.slice(i),
    ]);
    expect(view(branch, null)).toMatchObject({
      actor: 2,
      bombs: 2,
      remaining: 11,
      discard: "defuse",
    });
    for (const seat of [null, 0, 1, 2])
      expect(view(branch, seat)).toStrictEqual(view(reference, seat));
    const seen = act(branch, 2, "predict");
    // 未回插时第十张已是另一枚炸弹。插入其后时预言仍应指向第十张。
    expect(view(seen, 2).self?.prediction?.depth).toBe(Math.min(i + 1, 10));
    for (const seat of [0, 1]) expect(view(seen, seat).self?.prediction).toBeNull();
  }
  const departed = game.leave(choice, [1], { now: 4, random: failRandom });
  if (!departed) throw new Error("持弹席离桌失败");
  expect(view(recover(departed.state), null)).toMatchObject({ actor: 2, bombs: 1, remaining: 10 });
});

it("甩锅必须指定他席，只增加一次，转移中保留剩余次数并逐回合清算", () => {
  const s = start(7);
  const open = act(s, 2, "delegate");
  expect(view(open, 2).self?.actions.map((a) => "target" in a && a.target)).toEqual([0, 1]);
  const a = act(open, 2, "delegate-target", (x) => "target" in x && x.target === 1);
  expect(view(a, null).turn?.extraBySeat).toEqual([0, 1, 0]);
  expect(view(act(a, 1, "skip"), null).turn).toEqual({
    seat: 0,
    kind: "normal",
    extraBySeat: [0, 0, 0],
  });
  const b = act(
    act(a, 1, "delegate"),
    1,
    "delegate-target",
    (x) => "target" in x && x.target === 0,
  );
  expect(view(b, null).turn?.extraBySeat).toEqual([2, 0, 0]);
  const c = act(b, 0, "draw");
  expect(view(c, null).turn?.extraBySeat).toEqual([1, 0, 0]);
  const normal = act(c, 0, "draw");
  expect(view(normal, null).turn).toEqual({ seat: 0, kind: "normal", extraBySeat: [0, 0, 0] });
  const expired = game.leave(b, [0], { now: 8, random: seeded(1) });
  if (!expired) throw new Error("承压席退出失败");
  expect(view(recover(expired.state), null).turn).toEqual({
    seat: 1,
    kind: "normal",
    extraBySeat: [0, 0, 0],
  });
});

it("索要不给第三席透露目标，答复者重连自选一张，未答离席解除私锁", () => {
  const open = act(start(9), 2, "request");
  const ask = (to: number) =>
    act(open, 2, "request-target", (a) => "target" in a && a.target === to);
  const s = ask(0);
  expect(view(s, null)).toStrictEqual(view(ask(1), null));
  expect(view(s, 1).self?.request).toBeUndefined();
  expect(view(s, 0).self?.actions).toHaveLength(8);
  expect(view(s, 0).deadline).toBe(15002);
  const given = act(s, 0, "give");
  expect(view(given, 2).self?.hand.at(-1)).toEqual(view(s, 0).self?.hand[0]);
  expect(view(given, 2).self?.request).toBeUndefined();
  const exit = game.leave(s, [0], { now: 4, random: seeded(6) });
  if (!exit) throw new Error("离席失效");
  const resumed = recover(exit.state);
  expect(view(resumed, 2).self?.hand).toStrictEqual(view(open, 2).self?.hand);
  expect(view(resumed, 0).self).toBeNull();
  expect(view(resumed, 2).stage).toBe("turn");
});

function noSurvivor(s: RoundState) {
  expect(game.finish(s)).toEqual({
    gameId: s.board.gameId,
    ruleVersion: roundVersion,
    winner: null,
  });
  const end = recover(s);
  expect(game.timer(end)).toBeNull();
  const publicView = view(end, null);
  expect(publicView).toMatchObject({
    phase: "end",
    stage: "end",
    actor: null,
    baseVersion: null,
    deadline: null,
    bombs: 0,
    self: null,
  });
  expect(publicView.players.every((p) => p.out !== null && p.count === 0)).toBe(true);
  for (const seat of end.board.players.keys()) expect(view(end, seat)).toStrictEqual(publicView);
  expect(game.leave(end, [0], { now: end.board.now, random: failRandom })).toBeNull();
}

it("同批离席先清完所有席再判无胜者，正反顺序都只减一弹", () => {
  const s = start(10, 2);
  for (const seats of [
    [0, 1],
    [1, 0],
  ]) {
    const bounds: number[] = [];
    const step = game.leave(s, seats, {
      now: 1,
      random: (n) => {
        bounds.push(n);
        return 0;
      },
    });
    if (!step) throw new Error("同批退出未生效");
    noSurvivor(step.state);
    expect(view(step.state, null).players.map((p) => p.out)).toEqual(["exit", "exit"]);
    expect(bounds).toEqual([1]);
  }
  // 两次独立裁决即使时刻相同，也不能追改第一笔已结清的胜者。
  const done = game.leave(s, [0], { now: 1, random: seeded(7) });
  if (!done) throw new Error("未得到独胜");
  const end = recover(done.state);
  expect(game.finish(end)?.winner).toBe(1);
  expect(game.leave(end, [1], { now: 1, random: failRandom })).toBeNull();
  expect(game.finish(end)?.winner).toBe(1);
});

it("同批先裁超时再清另一席，超时席重复离开不覆盖出局原因", () => {
  const s = start(10, 2);
  const timer = game.timer(s);
  if (!timer) throw new Error("缺少计时器");
  for (const leaving of [[0], [1, 0]]) {
    const step = game.timeout(s, timer, { now: timer.deadline, leaving, random: seeded(1) });
    if (!step) throw new Error("超时未生效");
    noSurvivor(step.state);
    expect(view(step.state, null).players.map((p) => p.out)).toEqual(["exit", "timeout"]);
    expect(game.timeout(step.state, timer, { now: timer.deadline, random: failRandom })).toBeNull();
  }
});

it("同批清理暂扣炸弹或合法摸牌爆炸后另一席退出，炸弹只移出一次", () => {
  let s = start(10, 2);
  for (const seat of [1, 0]) {
    const choice = act(act(s, seat, "draw"), seat, "defuse");
    const step = game.leave(choice, [1 - seat, seat], {
      now: choice.board.now,
      random: failRandom,
    });
    if (!step) throw new Error("回插期间退出未生效");
    noSurvivor(step.state);
    s = act(choice, seat, "reinsert", (a) => a.type === "reinsert" && a.position === 1);
  }
  const step = game.reduce(s, command(s, 1, "draw"), {
    now: s.board.now + 1,
    leaving: [0],
    random: failRandom,
  });
  if (!step) throw new Error("合法摸牌未生效");
  noSurvivor(step.state);
  expect(view(step.state, null).players.map((p) => p.out)).toEqual(["exit", "blast"]);
});

function reconnect(s: RoundState, seat: number) {
  const off = game.presence(s, seat, "offline", { now: s.board.now + 1, random: failRandom });
  if (!off) throw new Error("断线未生效");
  const on = game.presence(recover(off.state), seat, "online", {
    now: s.board.now + 2,
    random: failRandom,
  });
  if (!on) throw new Error("重连失败");
  return recover(on.state);
}

// 合成回放样本，发牌复用同种子抽值，接回和原截止固定为旧格式。
function oldTimeout(): RoundSnapshot {
  return {
    ruleVersion: "fuse-round-1",
    stateVersion: 5,
    eventSeq: 5,
    data: [
      ...game.snapshot(start(2)).data,
      { intent: { type: "presence", seat: 1, status: "offline" }, at: 1, leaving: [], rolls: [] },
      { intent: { type: "presence", seat: 1, status: "online" }, at: 2, leaving: [], rolls: [] },
      {
        intent: {
          type: "act",
          command: {
            gameId: "工坊验证",
            seat: 0,
            action: { type: "draw" },
            expectedVersion: 1,
            actionId: "指令-3-0",
          },
        },
        at: 3,
        leaving: [],
        rolls: [],
      },
      {
        intent: { type: "timeout", timer: { generation: 4, deadline: 30003 } },
        at: 30003,
        leaving: [],
        rolls: [{ bound: 2, value: 0 }],
      },
    ],
  };
}

it("旧接回按原截止重放超时，续局另一席短断保留宽限，混合日志再恢复不改旧事件", () => {
  const saved = oldTimeout();
  const past = game.restore(saved);
  expect(game.snapshot(past)).toStrictEqual(saved);
  expect(view(past, null).players[1]?.out).toBe("timeout");
  expect(game.timer(past)).toEqual({ generation: 5, deadline: 60003 });
  const next = act(reconnect(past, 0), 2, "draw");
  expect(view(next, 0)).toMatchObject({ actor: 0, deadline: 120006 });
  expect(game.snapshot(next).data.slice(0, saved.eventSeq)).toStrictEqual(saved.data);
});

it("旧档截在离线时，新接回保留宽限，拒绝原截止和不合时机的保留标记", () => {
  const old = oldTimeout();
  const prefix = { ...old, data: old.data.slice(0, 2), eventSeq: 2, stateVersion: 2 };
  const on = game.presence(game.restore(prefix), 1, "online", { now: 2, random: failRandom });
  if (!on) throw new Error("旧档接回失败");
  const live = act(recover(on.state), 0, "draw");
  expect(game.timer(live)).toEqual({ generation: 4, deadline: 90003 });
  const mixed = { ...old, data: [...live.history, ...old.data.slice(4)] };
  expect(() => game.restore(mixed)).toThrow("工坊快照动作不符");
  const off = prefix.data[1];
  if (!off) throw new Error("缺少离线事件");
  Reflect.set(off.intent, "keepGrace", true);
  expect(() => game.restore(prefix)).toThrow("工坊快照动作不符");
});

it("旁席短断接回后，首次轮到本人仍加时，恢复和再次断线不叠加", () => {
  const first = start(2);
  const back = reconnect(first, 1);
  expect(view(back, 0)).toStrictEqual(view(first, 0));
  const turn = act(back, 0, "draw");
  expect(view(turn, 1)).toMatchObject({ actor: 1, stage: "turn", deadline: 90003 });
  const again = reconnect(turn, 1);
  expect(view(again, 1)).toStrictEqual(view(turn, 1));
  const due = game.timer(again);
  if (!due) throw new Error("缺少本人计时器");
  expect(due.deadline).toBe(90003);
  expect(game.timeout(again, due, { now: 30003, random: failRandom })).toBeNull();
});

it("旁席短断接回后先被索要，宽限只用于这次给牌，旁观和无关席看不到私有截止", () => {
  const back = reconnect(start(9), 0);
  const open = act(back, 2, "request");
  const asked = act(open, 2, "request-target", (a) => "target" in a && a.target === 0);
  expect(game.timer(asked)?.deadline).toBe(75004);
  for (const seat of [0, 2])
    expect(view(asked, seat)).toMatchObject({ actor: 0, stage: "give", deadline: 75004 });
  for (const seat of [null, 1]) expect(view(asked, seat)).toStrictEqual(view(back, seat));
  const again = reconnect(asked, 0);
  expect(game.timer(again)?.deadline).toBe(75004);
  const step = game.reduce(again, command(again, 0, "give"), { now: 15004, random: failRandom });
  if (!step) throw new Error("原截止时刻未能在宽限内给牌");
  const turn = act(recover(step.state), 2, "skip");
  expect(view(turn, 0)).toMatchObject({ actor: 0, stage: "turn", deadline: 45005 });
});

it.each([0, 1])("索要者选人同批退出，未生效的给牌窗不占用 %i 号席首次宽限", (target) => {
  const open = act(reconnect(start(9), target), 2, "request");
  const select = command(open, 2, "request-target", (a) => "target" in a && a.target === target);
  const chosen = game.reduce(open, select, { now: 4, random: seeded(1), leaving: [2] });
  if (!chosen) throw new Error("同批选人和退出未结清");
  const after = recover(chosen.state);
  expect(view(after, target).self?.request).toBeUndefined();
  expect(view(after, null)).toMatchObject({ stage: "turn", actor: 0, bombs: 1 });
  const turn = target === 0 ? after : act(after, 0, "skip");
  expect(view(turn, target)).toMatchObject({ actor: target, deadline: turn.board.now + 90000 });
  expect(game.timer(reconnect(turn, target))?.deadline).toBe(turn.board.now + 90000);

  // 旧局只记录选人和同批退出，已经按原来的三十秒结算。
  const old = game.snapshot(turn);
  const entry = old.data[open.history.length];
  if (entry?.intent.type !== "act") throw new Error("缺少选人日志");
  delete entry.intent.keepGrace;
  const legacy = game.restore(old);
  const due = game.timer(legacy);
  if (!due) throw new Error("旧局没有行动截止");
  expect(due.deadline).toBe(turn.board.now + 30000);
  expect(game.timeout(turn, due, { now: due.deadline, random: failRandom })).toBeNull();
  const expired = game.timeout(legacy, due, { now: due.deadline, random: seeded(1) });
  if (!expired) throw new Error("旧局未按原截止结算");
  expect(game.finish(recover(expired.state))?.winner).toBe(1 - target);

  // 已单独生效的给牌窗即使随后同毫秒撤销，也已经给过宽限。
  const asked = game.reduce(open, select, { now: 4, random: failRandom });
  if (!asked) throw new Error("选人未生效");
  expect(view(asked.state, target)).toMatchObject({ stage: "give", deadline: 75004 });
  const exited = game.leave(asked.state, [2], { now: 4, random: seeded(1) });
  if (!exited) throw new Error("未能退出给牌窗");
  const resumed = target === 0 ? recover(exited.state) : act(exited.state, 0, "skip");
  expect(view(resumed, target).deadline).toBe(resumed.board.now + 30000);
  const bad = game.snapshot(asked.state);
  const selection = bad.data.at(-1);
  if (selection?.intent.type !== "act") throw new Error("缺少给牌日志");
  selection.intent.keepGrace = true;
  expect(() => game.restore(bad)).toThrow("工坊快照动作不符");
});

it("首次断线只延长本人一次，拒绝旧计时器和截止动作，宽限超时与离席只结一次", () => {
  const s = start(2);
  const old = game.timer(s);
  const off = game.presence(s, 0, "offline", { now: 5000, random: failRandom });
  if (!off || !old) throw new Error("未生效");
  const on = game.presence(recover(off.state), 0, "online", { now: 6000, random: failRandom });
  if (!on) throw new Error("重连失败");
  const again = game.presence(on.state, 0, "offline", { now: 7000, random: failRandom });
  if (!again) throw new Error("二次掉线失败");
  const due = game.timer(again.state);
  if (!due) throw new Error("计时器丢失");
  expect(due.deadline).toBe(90000);
  expect(game.timeout(again.state, old, { now: 30000, random: failRandom })).toBeNull();
  const cmd = command(again.state, 0, "draw");
  expect(game.reduce(again.state, cmd, { now: 90000, random: failRandom })).toBeNull();
  const step = game.timeout(again.state, due, { now: 90000, random: seeded(1), leaving: [2] });
  if (!step) throw new Error("未结算");
  const end = recover(step.state);
  expect(view(end, null).players.map((p) => p.out)).toEqual(["timeout", null, "exit"]);
  expect(game.finish(end)?.winner).toBe(1);
  expect(view(end, 1).self).toBeNull();
  expect(game.timeout(end, due, { now: 90000, random: failRandom })).toBeNull();
  expect(game.leave(end, [1], { now: 90001, random: failRandom })).toBeNull();
});

it("最后一张炸弹暂扣时仍能回插，截止、越权、篡改回放都不能替本人选位", () => {
  let s = game.init(
    { gameId: "末张", ruleVersion: roundVersion, seats: 2 },
    { now: 0, random: (n) => n - 1 },
  ).state;
  for (let i = 0; i < 8; i++) s = act(s, s.board.owner, "draw");
  const owner = s.board.owner;
  const pending = act(s, owner, "defuse");
  expect(view(pending, 1 - owner).self?.actions).toEqual([]);
  expect(view(pending, null).self).toBeNull();
  expect(view(pending, owner)).toMatchObject({
    remaining: 0,
    bombs: 0,
    stage: "reinsert",
    self: { actions: [{ type: "reinsert", position: 1 }] },
  });
  const timed = game.timer(pending);
  if (!timed) throw new Error("回插缺少截止");
  const cmd = command(pending, owner, "reinsert");
  const ctx = { now: timed.deadline, random: failRandom };
  expect(game.reduce(pending, cmd, ctx)).toBeNull();
  const lost = game.timeout(pending, timed, ctx);
  if (!lost) throw new Error("暂扣炸弹未结清");
  expect(game.finish(recover(lost.state))?.winner).toBe(1 - owner);
  const back = act(pending, owner, "reinsert");
  expect(view(back, null)).toMatchObject({ remaining: 1, bombs: 1, actor: 1 - owner });
  const bad = game.snapshot(back);
  const roll = bad.data[0]?.rolls[0];
  if (!roll) throw new Error("开局缺少抽值");
  roll.value = roll.bound;
  expect(() => game.restore(bad)).toThrow();
  const old = game.snapshot(back);
  Reflect.set(old, "ruleVersion", "L-workshop-fixture");
  expect(() => game.restore(old)).toThrow();
});

it("给牌者超时只淘汰本人，原行动席剩余时间不刷新，侦查随减弹清除", () => {
  const a = act(act(start(9), 2, "peek"), 2, "predict");
  const b = act(a, 2, "request");
  const asked = act(b, 2, "request-target", (x) => "target" in x && x.target === 0);
  const other = view(asked, 1);
  const off = game.presence(asked, 0, "offline", { now: 9, random: failRandom });
  if (!off) throw new Error("断线未生效");
  const due = game.timer(off.state);
  if (!due) throw new Error("缺少给牌截止");
  expect(due.deadline).toBe(75004);
  expect(view(off.state, 1).deadline).toBe(other.deadline);
  expect(view(off.state, 0).deadline).toBe(due.deadline);
  const expired = game.timeout(off.state, due, { now: due.deadline, random: seeded(17) });
  if (!expired) throw new Error("宽限到期未处理");
  const after = recover(expired.state);
  expect(view(after, 2)).toMatchObject({
    actor: 2,
    stage: "turn",
    deadline: due.deadline + 29997,
    bombs: 1,
    self: { peek: null, prediction: null },
  });
  expect(view(after, null).players[0]?.out).toBe("timeout");
  expect(view(after, 0).self).toBeNull();
});

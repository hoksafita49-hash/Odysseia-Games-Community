import { expect, it } from "vitest";
import { type Action, bombParty as game, replay, type State } from "../src/index.js";
import { command, failRandom, fixture, show, Table, tape } from "./table.js";

const A = 0,
  B = 1,
  C = 2;
const transfer = { type: "transfer", target: B } as const;
const take = { type: "take", target: B } as const;
const counter = { type: "counter" } as const;
const draw = { type: "draw" } as const;
const pass = { type: "pass" } as const;
it("L31 每张余手各占一个槽，拆弹可取，只有一张也可取", () => {
  for (const [i, kind] of ["defuse", "defuse", "skip"].entries()) {
    const t = new Table(fixture(["取", "拆拆跳", ""], "爆爆"), (bound) => {
      expect(bound).toBe(3);
      return i;
    });
    t.move(A, take);
    t.tick();
    const exchange = { from: B, to: A, kind };
    expect(game.project(t.s, A).self?.exchange).toEqual(exchange);
    expect(game.project(t.s, B).self?.exchange).toEqual(exchange);
    expect(game.project(t.s, C).self?.exchange).toBeNull();
    expect(game.project(t.s, null).self).toBeNull();
    expect(t.s.turn).toBe(A);
  }
  const t = new Table(fixture(["取取", "拆"], "爆"), tape([0]));
  t.move(A, take);
  t.tick();
  t.reject(A, take);
  expect(show(t.s.players[A]?.hand ?? [])).toBe("取拆");
});
it("L32 末张挡被消耗后拿牌落空，不再抽取随机数", () => {
  const t = new Table(fixture(["取挡", "挡"], "爆"));
  t.move(A, take);
  t.move(B, counter);
  t.tick();
  t.move(A, counter);
  t.tick();
  t.move(B, pass);
  t.tick();
  expect(t.s.players.map((p) => p.hand)).toEqual([[], []]);
  expect(show(t.s.deck)).toBe("爆");
  expect(t.s.turn).toBe(A);
  expect(game.project(t.s, A).self?.exchange).toBeNull();
});
it("L33～34 私下锁挡不提前公示，恰到截止视为超时，平台暂停不消耗逻辑时间", () => {
  const t = new Table(fixture(["转挡跳", "挡", "挡"], "看爆爆"));
  t.move(A, transfer);
  const publicBefore = game.project(t.s, null);
  const otherBefore = game.project(t.s, A);
  t.reject(C, counter);
  t.reject(A, { type: "skip" });
  t.move(B, counter, 1000);
  expect(game.project(t.s, null)).toEqual(publicBefore);
  expect(game.project(t.s, A)).toEqual(otherBefore);
  expect(game.project(t.s, B).self?.locked).toBe("counter");
  expect(game.project(t.s, B).self?.actions).toEqual([]);
  const timer = game.timer(t.s);
  if (!timer) throw new Error("缺少反制计时器");
  expect(timer.deadline - t.s.now).toBe(3000);
  expect(game.timeout(t.s, timer, t.context(3999))).toBeNull();
  t.tick();
  expect(game.timeout(t.s, timer, t.context(4000))).toBeNull();
  expect(game.project(t.s, null).last.played).toEqual({ seat: B, kind: "counter" });
  expect(game.timer(t.s)?.deadline).toBe(8000);
  t.reject(A, counter, 8000);
  t.tick();
  expect(t.s.turn).toBe(B);
  expect(show(t.s.players[A]?.hand ?? [])).toBe("挡跳看");
});
it("L35 拿拆后转移另开一条链，代抽新拆归下家，代抽爆则无保护", () => {
  for (const deck of ["拆爆爆", "爆看爆"]) {
    const t = new Table(fixture(["取转", "拆", ""], deck), tape([0]));
    t.move(A, take);
    t.tick();
    t.move(A, transfer);
    expect(game.project(t.s, null).chain?.blocks).toBe(0);
    t.tick();
    if (deck.startsWith("拆")) {
      expect(show(t.s.players[B]?.hand ?? [])).toBe("拆");
      expect(t.s.turn).toBe(B);
    } else {
      t.tick();
      expect(t.s.players[B]?.out).toBe("blast");
      expect(t.s.turn).toBe(C);
      expect(game.project(t.s, B)).toEqual(game.project(t.s, null));
    }
  }
});
it("L36 唯一位置，指定拆弹实体，秘密深度仅本人可见，最后一颗炸弹离场即胜", () => {
  const t = new Table(fixture(["拆拆", ""], "爆"));
  const id = t.s.players[A]?.hand[1]?.id;
  if (id === undefined) throw new Error("缺少第二张拆");
  t.reject(A, { type: "defuse", id });
  t.move(A, draw);
  expect(t.s.timer?.deadline).toBe(5000);
  const before = game.project(t.s, B);
  t.reject(B, { type: "defuse", id });
  t.reject(A, { type: "defuse", id: 999 });
  t.move(A, { type: "defuse", id });
  expect(game.project(t.s, B)).toEqual(before);
  t.tick();
  expect(t.s.spent.at(-1)?.id).toBe(id);
  expect(game.project(t.s, A).self?.actions).toEqual([{ type: "return", depth: 1 }]);
  expect(t.s.timer?.deadline).toBe(11000);
  const view = game.project(t.s, null);
  for (const depth of [-1, 0, 1.5, 2]) t.reject(A, { type: "return", depth });
  t.move(A, { type: "return", depth: 1 });
  expect(game.project(t.s, A).self?.locked).toBe(1);
  expect(game.project(t.s, null)).toEqual(view);
  t.tick();
  expect(show(t.s.deck)).toBe("爆");
  t.move(B, draw);
  t.tick();
  expect(game.finish(t.s)?.winner).toBe(A);
});
it("奇数反制取消拿牌，不反取，空挡也等满试桌窗口", () => {
  const t = new Table(fixture(["取看", "挡跳"], "爆"));
  t.move(A, take);
  t.move(B, counter);
  t.tick();
  expect(game.project(t.s, A).self?.actions).toEqual([pass]);
  t.move(A, pass, 4001);
  t.reject(A, draw, 7999);
  t.tick();
  expect(t.s.players.map((p) => show(p.hand))).toEqual(["看", "跳"]);
  expect(t.s.now).toBe(8000);
});
it("普通行动中他席离开不刷新时限，改找新下家；拿牌发起者退出不补抽", () => {
  const t = new Table(fixture(["取", "看", "拆", "跳"], "洗爆爆爆"), tape([0, 0, 0]));
  t.apply(game.leave(t.s, [B], t.context(9000)));
  expect(t.s.timer?.deadline).toBe(12000);
  t.reject(A, take);
  t.move(A, { type: "take", target: C }, 9999, [A]);
  t.tick();
  expect(t.s.turn).toBe(C);
  expect(show(t.s.players[A]?.sealed ?? [])).toBe("拆");
  expect(show(t.s.deck)).toBe("洗爆");
});
it("分批全退无胜者，后退者并列第一，净额仅报精确权重", () => {
  const t = new Table(fixture(["看", "转", "拆"], "爆爆"), tape([0]));
  t.apply(game.leave(t.s, [A], t.context(1)));
  t.apply(game.leave(t.s, [B, C], t.context(2)));
  expect(game.finish(t.s)).toMatchObject({
    winner: null,
    placements: [[B, C], [A]],
    netNumerators: ["-2", "1", "1"],
  });
  expect(game.finish(t.s)?.outcomes.every((p) => p.winsDelta === 0)).toBe(true);
});
it("越席、伪目标、额外字段、旧版本、重复和跨局命令拒绝，原状态不变", () => {
  const s = fixture(["洗转", "跳", "拆"], "爆爆看");
  const t = new Table(s);
  t.reject(A, { type: "transfer", target: C });
  t.reject(B, draw);
  t.reject(A, pass);
  t.reject(A, { type: "shuffle", seed: 3 } as Action);
  const cmd = command(s, A, { type: "shuffle" });
  for (const patch of [
    { actionId: "" },
    { gameId: "其他局" },
    { expectedVersion: 0 },
    { seat: 4 as const },
  ]) {
    expect(game.reduce(s, { ...cmd, ...patch }, t.context(0))).toBeNull();
  }
  const before = structuredClone(s);
  t.random = tape([0, 0]);
  t.apply(game.reduce(t.s, cmd, t.context(2)));
  expect(s).toEqual(before);
  expect(game.reduce(t.s, cmd, { now: 3, random: failRandom })).toBeNull();
  t.reject(A, draw, 1);
});
it("恢复拒绝重复实体、伪造窗口、错序、跨局或缺失随机带", () => {
  const s = fixture(["洗", "拆"], "看看爆");
  const before = game.snapshot(s);
  const t = new Table(s, tape([0, 0]));
  t.move(A, { type: "shuffle" });
  for (const change of [
    (x: State) => x.deck.reverse().pop(),
    (x: State) => x.deck.push(...x.deck),
    (x: State) => {
      x.timer = null;
    },
    (x: State) => {
      x.turn = 4;
    },
  ]) {
    const bad = game.snapshot(s);
    change(bad.data);
    expect(() => game.restore(bad)).toThrow();
  }
  const event = t.events[0];
  if (!event) throw new Error("缺少重放输入");
  for (const patch of [{ seq: 3 }, { rolls: [] }, { gameId: "其他局" }]) {
    expect(() => replay(before, [{ ...event, ...patch }])).toThrow();
  }
  expect(() => game.restore({ ...before, eventSeq: 99 })).toThrow();
});
it("取牌目标仅余拆且中途退出，先取拆再减弹，不改派第三人", () => {
  const t = new Table(fixture(["取", "拆", "看"], "爆洗爆"), tape([0, 1]));
  t.move(A, take);
  t.apply(game.leave(t.s, [B], t.context(1000)));
  expect(t.s.players[B]?.out).toBeNull();
  expect(show(t.s.players[B]?.hand ?? [])).toBe("拆");
  t.tick();
  expect(t.s.now).toBe(4000);
  expect(t.events.at(-1)?.effects.map((e) => e.type)).toEqual(["exchange", "remove", "out"]);
  expect(t.s.turn).toBe(A);
  expect(t.s.players.map((p) => show(p.hand))).toEqual(["拆", "", "看"]);
  expect(t.s.players[B]?.sealed).toEqual([]);
  expect(show(t.s.deck)).toBe("爆洗");
});
it("五人把十张反制全部打完，最后仍须等一次放行，总计 44 秒只代抽一次", () => {
  const t = new Table(fixture(["转挡挡挡挡挡", "挡挡挡挡挡", "", "", ""], "看爆爆爆爆"));
  t.move(A, transfer);
  for (let layer = 0; layer < 10; layer++) {
    t.move(layer % 2 ? A : B, counter);
    t.tick();
    expect(game.project(t.s, null).chain?.blocks).toBe(layer + 1);
  }
  t.reject(B, counter);
  t.tick();
  expect(t.s.now).toBe(44000);
  expect(show(t.s.players[B]?.hand ?? [])).toBe("看");
  expect(t.s.turn).toBe(B);
  expect(t.events.flatMap((e) => e.effects).filter((e) => e.type === "draw")).toHaveLength(1);
});

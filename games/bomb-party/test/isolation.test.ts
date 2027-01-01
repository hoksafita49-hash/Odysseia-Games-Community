import { expect, it } from "vitest";
import { bombParty as game, replay, trial, version } from "../src/index.js";
import { failRandom, fixture, Table, tape } from "./table.js";

it("不同对手暗牌及私锁对本人和观战投影不可区分", () => {
  const x = new Table(fixture(["转", "挡", "拆"], "看爆爆"));
  const y = new Table(fixture(["转", "跳", "拆"], "看爆爆"));
  for (const t of [x, y]) t.move(0, { type: "transfer", target: 1 });
  x.move(1, { type: "counter" }, 500);
  y.move(1, { type: "pass" }, 3200);
  for (const viewer of [0, 2, null] as const)
    expect(game.project(x.s, viewer)).toEqual(game.project(y.s, viewer));
  expect(game.project(x.s, 1)).not.toEqual(game.project(y.s, 1));
  const before = game.project(x.s, null);
  x.apply(game.leave(x.s, [1], x.context(3500)));
  expect(game.project(x.s, null)).toEqual(before);
  expect(game.project(x.s, 1)).toEqual(before);
});
it("偷看和洗牌只改变本人知识，视图不反向引用牌局", () => {
  const t = new Table(fixture(["看洗", "拆"], "洗跳爆"), tape([0, 1]));
  t.move(0, { type: "peek" });
  const own = game.project(t.s, 0);
  expect(own.self?.peek).toEqual(["shuffle", "skip"]);
  expect(game.project(t.s, 1).self?.peek).toEqual([]);
  expect(game.project(t.s, null).self).toBeNull();
  own.self?.hand.pop();
  own.self?.peek.pop();
  own.players.pop();
  expect(game.project(t.s, 0).self?.peek).toHaveLength(2);
  expect(t.s.players).toHaveLength(2);
  t.move(0, { type: "shuffle" });
  expect(game.project(t.s, 0).self?.peek).toEqual([]);
});
it("放顶和放底对其余席及观战不可区分，锁定后不能改选", () => {
  const tables = [1, 3].map((depth) => {
    const t = new Table(fixture(["拆", "看"], "爆挡取"));
    t.move(0, { type: "draw" });
    t.tick();
    t.move(0, { type: "return", depth });
    t.reject(0, { type: "return", depth: 2 });
    expect(game.project(t.s, 0).self?.locked).toBe(depth);
    t.tick();
    return t.s;
  });
  const [a, b] = tables;
  if (!a || !b) throw new Error("缺少对照组");
  expect(a.deck).not.toEqual(b.deck);
  for (const seat of [null, 1] as const)
    expect(game.project(a, seat)).toEqual(game.project(b, seat));
});
it("两局计时器代次和截止相同，旧局回调不能作用到新局", () => {
  const start = (gameId: string) =>
    game.init({ gameId, count: 2, ruleVersion: version }, { now: 0, random: () => 0 }).state;
  const timer = game.timer(start("旧局"));
  if (!timer) throw new Error("缺少计时器");
  expect(
    game.timeout(start("新局"), timer, { now: timer.deadline, random: failRandom }),
  ).toBeNull();
});
it("回放核对受保护事件的实际后果", () => {
  const s = fixture(["跳", "看"], "挡爆");
  const t = new Table(s);
  t.move(0, { type: "draw" });
  const altered = t.events.map((e) => ({ ...e, effects: [] }));
  expect(() => replay(game.snapshot(s), altered)).toThrow();
});
it("可信预设开局后锁定，非法时限不消费随机", () => {
  const timing = { ...trial, act: 24000 };
  const input = { gameId: "计时", count: 4, ruleVersion: version, timing } as const;
  const s = game.init(input, { now: 1000, random: () => 0 }).state;
  timing.act = 0;
  expect(s.timing.act).toBe(24000);
  expect(s.timer?.deadline).toBe(25000);
  expect(() => game.init(input, { now: 0, random: failRandom })).toThrow("状态校验失败");
});
it("主动放行与缺选同一结果，公开终局不泄露提交次数", () => {
  const results = [true, false].map((lock) => {
    const t = new Table(fixture(["转", "挡"], "爆"));
    t.move(0, { type: "transfer", target: 1 });
    if (lock) t.move(1, { type: "pass" });
    t.tick();
    t.tick();
    return game.finish(t.s);
  });
  expect(results[0]).toEqual(results[1]);
});

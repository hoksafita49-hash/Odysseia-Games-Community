import { describe, expect, it } from "vitest";
import { checkCards, need } from "../src/board.js";
import {
  type Card,
  deck,
  type FenghuoAction,
  type FenghuoState,
  fenghuoVersion,
  fenghuoEngine as game,
  roster,
} from "../src/index.js";
import { trial } from "../src/trial.js";

// 只控制服务端洗牌抽值。选将、发牌、计时和重启均经过 SDK，不改引擎状态或快照。
function permutation<T>(items: readonly T[], first: T[]) {
  const remaining = [...items];
  const order = [...first, ...items.filter((x) => !first.includes(x))];
  const rolls: number[] = [];
  for (let i = items.length - 1; i > 0; i--) {
    const target = need(order[i]);
    const j = remaining.indexOf(target);
    if (j < 0 || j > i) throw new Error("测试排列无效");
    rolls.push(j);
    remaining[j] = need(remaining[i]);
    remaining[i] = target;
  }
  return rolls;
}

function open(seats: 5 | 8, hero: string, first: Card[], afterDeal: Card[]) {
  const pool: string[] = roster.map((h) => h.artId);
  const extras = pool.filter((x) => !trial.lordPool.some((h) => h === x));
  const fill = deck.filter((c) => !first.includes(c) && !afterDeal.includes(c));
  const top = [...first, ...fill.slice(0, seats * trial.opening - first.length), ...afterDeal];
  const rest = pool.filter((x) => x !== hero);
  const picks = ["H14", "H15", "H17", "H20", "H21", "H26", "H12"].slice(0, seats - 1);
  const candidates = rest.filter((x) => !picks.includes(x));
  const expected = picks.flatMap((h) => [h, ...candidates.splice(0, trial.candidates - 1)]);
  const rolls = [
    ...Array.from({ length: seats - 1 }, (_, i) => seats - 1 - i),
    0,
    ...permutation(extras, extras.includes(hero) ? [hero] : []),
    ...permutation(deck, top),
    ...permutation(rest, expected),
  ];
  const random = (bound: number) => {
    const value = need(rolls.shift());
    if (value >= bound) throw new Error("测试抽值和引擎洗牌次序不一致");
    return value;
  };
  const gameId = `skill-${seats}-${hero}`;
  let now = 100;
  let s: FenghuoState = game.init(
    { gameId, ruleVersion: fenghuoVersion, seats },
    { now, random },
  ).state;
  const current = (seat: number | null = 0) => game.project(s, seat);
  const timer = () => need(game.timer(s));
  const actions = (seat = 0) => need(current(seat).self).actions;
  const command = (seat: number, action: FenghuoAction) => ({
    seat,
    gameId,
    expectedVersion: need(current(seat).baseVersion),
    actionId: `step-${s.history.length}`,
    action,
  });
  function send(
    seat: number,
    key: string,
    cards: string[] = [],
    targets: number[] = [],
    split?: number,
  ) {
    const op = need(actions(seat).find((o) => o.key === key));
    const a: FenghuoAction = { type: op.type, key, cards, targets };
    if (split !== undefined) a.split = split;
    const c = command(seat, a);
    const step = need(game.reduce(s, c, { now: ++now, random }));
    s = step.state;
    checkCards(s.board);
    expect(game.reduce(s, c, { now, random })).toBeNull();
  }
  function timeout() {
    const due = timer();
    now = due.deadline;
    s = need(game.timeout(s, due, { now, random })).state;
    expect(game.timeout(s, due, { now, random })).toBeNull();
    checkCards(s.board);
  }
  function reconnect(seat: number) {
    const before = current(seat);
    const old = timer();
    const offer = need(actions(seat)[0]);
    const c = command(seat, {
      type: offer.type,
      key: offer.key,
      cards: offer.ids.slice(0, offer.minCards),
      targets: offer.targets.slice(0, offer.minTargets),
      ...(offer.type === "order" ? { split: 0 } : {}),
    });
    s = need(game.presence(s, seat, "offline", { now: ++now, random })).state;
    expect(game.reduce(s, c, { now, random })).toBeNull();
    const restored = game.restore(JSON.parse(JSON.stringify(game.snapshot(s))));
    expect(restored).toEqual(s);
    expect(game.timer(restored)?.deadline).toBe(old.deadline);
    s = need(game.presence(restored, seat, "online", { now: ++now, random })).state;
    expect(current(seat)).toEqual(before);
    expect(game.reduce(s, c, { now: old.deadline, random })).toBeNull();
    expect(need(game.timer(s)).deadline).toBe(old.deadline);
    checkCards(s.board);
  }
  send(0, `choose:${hero}`);
  for (const [i, other] of picks.entries()) {
    const seat = i + 1;
    send(seat, `choose:${other}`);
    if (seat === 1) {
      expect(current(seat).self?.selected).toBe(other);
      expect(current(2).players[seat]?.hero).toBeNull();
      s = game.restore(JSON.parse(JSON.stringify(game.snapshot(s))));
      expect(actions(seat)).toEqual([]);
    }
  }
  expect(rolls).toEqual([]);
  return { current, actions, send, reconnect, timeout, timer, state: () => s };
}

function card(face: string) {
  return need(deck.find((c) => c.artId === face));
}

describe.each([5, 8] as const)("%i 席·技能在 SDK 短断及进程恢复后不重复结算", (seats) => {
  it("观星私选、置底、摸牌和超时均可恢复，错误 split 不消耗时间或随机", () => {
    const initial = deck.slice(-5);
    const t = open(seats, "H16", [], initial);
    t.send(0, "invoke");
    const cards = initial.map((c) => c.id).reverse();
    expect(t.current().self?.privateCards).toEqual(initial);
    expect(t.current(null).self).toBeNull();
    expect(t.current(1).self?.privateCards).toEqual([]);
    const s = t.state();
    const token = t.timer();
    for (const split of [-1, 6, 0.5]) {
      expect(
        game.reduce(
          s,
          {
            gameId: s.board.gameId,
            expectedVersion: need(t.current().baseVersion),
            seat: 0,
            actionId: "invalid",
            action: { type: "order", key: "hero:guanxing", cards, targets: [], split },
          },
          {
            now: token.deadline - 1,
            random: () => {
              throw new Error("拒绝路径不应抽值");
            },
          },
        ),
      ).toBeNull();
    }
    expect(t.timer()).toEqual(token);
    t.reconnect(0);
    t.send(0, "hero:guanxing", cards, [], 2);
    expect(
      t
        .current()
        .self?.hand.slice(-2)
        .map((c) => c.id),
    ).toEqual(cards.slice(0, 2));
    expect(
      t
        .state()
        .board.pile.slice(-3)
        .map((c) => c.id),
    ).toEqual(cards.slice(2));
    t.reconnect(0);
    const b = open(seats, "H16", [], initial);
    b.send(0, "invoke");
    b.reconnect(0);
    b.timeout();
    expect(b.current().self?.hand.slice(-2)).toEqual(initial.slice(0, 2));
  });
  it("洛神两次黑牌后恢复，下一次红牌自动停止，不再发放已得牌", () => {
    const black = deck.filter((c) => ["club", "spade"].includes(c.suit)).slice(0, 2);
    const red = need(deck.find((c) => c.suit === "diamond"));
    const t = open(seats, "H07", [], [...black, red]);
    for (let i = 0; i < 2; i++) {
      t.send(0, "invoke");
      t.reconnect(0);
      expect(t.current().self?.hand.slice(4)).toEqual(black.slice(0, i + 1));
    }
    t.send(0, "invoke");
    expect(t.current().stage).toBe("play");
    expect(t.current().self?.hand).toHaveLength(8);
    expect(t.state().board.discard).toEqual([red]);
    t.reconnect(0);
  });
  it("神速跳摸牌、弃装备、翻面三次结算，恢复后沿用原闪窗", () => {
    const weapon = card("C22"),
      q = seats - 2;
    const t = open(seats, "H09", [weapon], []);
    t.send(0, "hero:shensu-prepare", [], [q]);
    t.reconnect(q);
    t.timeout();
    expect(t.current().phase).toBe("play");
    expect(t.current().self?.hand).toHaveLength(4);
    t.send(0, "hero:shensu-play", [weapon.id], [q]);
    t.reconnect(q);
    t.timeout();
    t.send(0, "hero:shensu-discard", [], [q]);
    t.reconnect(q);
    t.timeout();
    expect(t.current().players[0]?.flipped).toBe(true);
    expect(t.current().players[0]?.count).toBe(3);
    expect(t.current().players[q]?.hp).toBe(need(t.current().players[q]).maxHp - 3);
    expect(t.state().board.discard.filter((c) => c.id === weapon.id)).toHaveLength(1);
    expect(t.current().turn).toBe(1);
  });
  it("乱武各席响应时恢复，返回原出牌剩余时限，限定技不重开", () => {
    const t = open(seats, "H46", [], []);
    const start = t.timer().deadline;
    t.send(0, "hero:luanwu");
    for (let i = 1; i < seats; i++) {
      expect(t.current(i).actor).toBe(i);
      t.reconnect(i);
      t.timeout();
    }
    expect(t.current().stage).toBe("play");
    expect(t.timer().deadline).toBe(start + trial.ms.respond * (seats - 1));
    expect(t.actions().some((a) => a.skill === "乱武")).toBe(false);
    expect(
      t
        .current()
        .players.slice(1)
        .every((q) => q.hp === q.maxHp - 1),
    ).toBe(true);
    expect(t.state().board.players[0]?.spent).toEqual(["乱武"]);
    t.reconnect(0);
  });
});

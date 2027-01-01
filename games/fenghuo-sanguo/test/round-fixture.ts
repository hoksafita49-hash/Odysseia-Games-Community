import { checkCards, need } from "../src/board.js";
import { roster } from "../src/catalog.js";
import { deck } from "../src/deck.js";
import { fenghuoEngine as engine, type FenghuoState } from "../src/engine.js";
import { type FenghuoAction, type FenghuoOption, fenghuoVersion } from "../src/protocol.js";
import { trial } from "../src/trial.js";

type Face = string | [string, string];
function take<T>(pool: T[], predicate: (t: T) => boolean) {
  const index = pool.findIndex(predicate);
  if (index < 0) throw new Error("试局候选或实体不足");
  return need(pool.splice(index, 1)[0]);
}

function draws<T>(original: readonly T[], top: T[]) {
  const rest = original.filter((c) => !top.includes(c));
  const order = [...top, ...rest];
  const current = [...original];
  const plan = [];
  for (let i = current.length - 1; i > 0; i--) {
    const j = current.indexOf(need(order[i]));
    plan.push({ bound: i + 1, value: j });
    const old = need(current[i]);
    current[i] = need(current[j]);
    current[j] = old;
  }
  return plan;
}

/** 只用 SDK 注入的抽值构造开局。所有窗口的复原均从引擎写出的日志开始。 */
export class Round {
  state: FenghuoState;
  now = 500;
  serial = 0;
  randomCalls = 0;
  plan: { bound: number; value: number }[];
  heroes: string[];
  constructor(heroes: string[], hands: Face[][] = [], after: Face[] = [], delay = false) {
    const seats = heroes.length;
    if (seats !== 5 && seats !== 8) throw new Error("试局人数错误");
    this.heroes = heroes;
    const lord = need(heroes[0]);
    const extras = roster
      .filter((h) => !trial.lordPool.some((k) => k === h.artId))
      .map((h) => String(h.artId));
    const remaining = roster.filter((h) => h.artId !== lord).map((h) => String(h.artId));
    const bench = remaining.filter((id) => !heroes.includes(id));
    const order = heroes.slice(1).flatMap((h) => [h, ...bench.splice(0, 4)]);
    const pool = deck.slice();
    const choose = (f: Face) =>
      take(pool, (c) =>
        typeof f === "string" ? c.artId === f : c.artId === f[0] && c.suit === f[1],
      );
    const selected = hands.map((a) => a.map(choose));
    const later = after.map(choose);
    const deals = heroes.flatMap((_, i) => {
      const wanted = selected[i] ?? [];
      return [...wanted, ...pool.splice(0, 4 - wanted.length)];
    });
    this.plan = [
      ...Array.from({ length: seats - 1 }, (_, i) => ({ bound: seats - i, value: seats - i - 1 })),
      { bound: 5, value: 4 },
      ...draws(extras, extras.includes(lord) ? [lord] : []),
      ...draws(deck, [...deals, ...later]),
      ...draws(remaining, order),
    ];
    this.state = engine.init(
      { gameId: "test-round", ruleVersion: fenghuoVersion, seats },
      this.ctx(),
    ).state;
    if (!delay) for (let i = 0; i < seats; i++) this.choose(i);
  }
  ctx() {
    return {
      now: this.now,
      random: (bound: number) => {
        this.randomCalls++;
        const r = this.plan.shift();
        if (!r) return bound - 1;
        if (r.bound !== bound) throw new Error("开局抽值次序不符");
        return r.value;
      },
    };
  }
  view(seat: number | null = null) {
    return engine.project(this.state, seat);
  }
  get b() {
    return this.state.board;
  }
  get window() {
    return need(this.state.window);
  }
  get due() {
    return need(engine.timer(this.state)).deadline;
  }
  menu(seat: number) {
    return need(this.view(seat).self).actions;
  }
  action(o: FenghuoOption, targets?: number[], cards?: string[]): FenghuoAction {
    return {
      type: o.type,
      key: o.key,
      cards: cards ?? o.ids.slice(0, o.minCards),
      targets: targets ?? o.pairs?.[0] ?? o.targets.slice(0, o.minTargets),
    };
  }
  command(seat: number, action: FenghuoAction) {
    return {
      gameId: this.b.gameId,
      seat,
      action,
      expectedVersion: this.b.version,
      actionId: `act-${++this.serial}`,
    };
  }
  act(seat: number, choice: (o: FenghuoOption) => boolean, targets?: number[], cards?: string[]) {
    const menu = this.menu(seat);
    const option = menu.find(choice);
    if (!option)
      throw new Error(
        `席位 ${seat} 缺少所需操作，当前 ${this.window.prompt}，可选 ${menu.map((o) => o.key)}`,
      );
    this.now++;
    const command = this.command(seat, this.action(option, targets, cards));
    this.state = need(engine.reduce(this.state, command, this.ctx())).state;
    checkCards(this.b);
    return command;
  }
  choose(seat: number) {
    return this.act(seat, (o) => o.hero === this.heroes[seat]);
  }
  play(seat: number, face: string, targets?: number[]) {
    return this.act(seat, (o) => o.face === face && o.type === "play", targets);
  }
  pass(seat = need(this.window.actor)) {
    return this.act(seat, (o) => o.type === "pass");
  }
  timeout() {
    const timer = need(engine.timer(this.state));
    this.now = timer.deadline;
    this.state = need(engine.timeout(this.state, timer, this.ctx())).state;
    return timer;
  }
  restore() {
    this.state = engine.restore(JSON.parse(JSON.stringify(engine.snapshot(this.state))));
  }
  leave(...seats: number[]) {
    this.state = need(engine.leave(this.state, seats, this.ctx())).state;
  }
}
export const plain = ["H15", "H14", "H17", "H19", "H12"];
export const eight = [...plain, "H26", "H28", "H32"];

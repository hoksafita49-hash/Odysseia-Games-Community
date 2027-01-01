import { createBoard, need } from "../src/board.js";
import type { Hit } from "../src/damage.js";
import type { Card } from "../src/deck.js";
import { type FenghuoAction, type FenghuoPhase, fenghuoVersion } from "../src/protocol.js";
import type { Flow, Hero, Request, SkillApi } from "../src/skill-api.js";
import { activeSkills, phaseSkills, useSkill } from "../src/skills.js";
import { Tricks } from "../src/tricks.js";
import { expire, legal, type Window } from "../src/window.js";

let serial = 0;
// 仅给定点判例补入可控的单张牌。整副牌和守恒检查使用引擎开局牌堆。
export function sample(artId: string, suit: Card["suit"] = "club", rank = 6): Card {
  return { id: `test-${serial++}`, artId, suit, rank };
}
export function pick(targets: number[] = [], cards: string[] = [], key?: string, split?: number) {
  return { targets, cards, key, split };
}
type Choice = ReturnType<typeof pick> | "timeout";
function windowOf(r: Request): Window {
  return { ...r, opened: 100, answers: [] };
}

function answer(w: Window, c: Choice) {
  if (c === "timeout") {
    expire(w);
    return w.answers;
  }
  const menu = need(w.menus[0]);
  const op = need(c.key ? menu.options.find((o) => o.key === c.key) : menu.options[0]);
  const action: FenghuoAction = { type: op.type, key: op.key, cards: c.cards, targets: c.targets };
  if (c.split !== undefined) action.split = c.split;
  if (!legal(w, menu.seat, action)) throw new Error(`非法测试操作 ${JSON.stringify(action)}`);
  return [{ seat: menu.seat, action, timedOut: false, elapsed: 1 }];
}

export function resolve(flow: Flow, step: IteratorResult<Request, void>, choices: Choice[]) {
  const requests: Request[] = [];
  for (const c of choices) {
    if (step.done) throw new Error("多余的测试操作");
    requests.push(step.value);
    step = flow.next(answer(windowOf(step.value), c));
  }
  if (!step.done) throw new Error(`未处理窗口 ${step.value.prompt}`);
  return requests;
}

/** 真实选牌校验、牌区移动、拼点、判定和时限。战斗入口单独记录，便于断言发动顺序。 */
class SkillTable extends Tricks implements SkillApi {
  requests: Request[] = [];
  damageLog: number[][] = [];
  duels: number[][] = [];
  chaos: [number, number[]][] = [];
  slashes: number[][] = [];
  randomCalls = 0;
  constructor(hero: string) {
    const board = createBoard(
      { gameId: "test", ruleVersion: fenghuoVersion, seats: 5 },
      (n) => n - 1,
    );
    super(board, () => {
      this.randomCalls++;
      return 0;
    });
    board.turn = 0;
    board.lord = 4;
    board.phase = "play";
    for (const p of this.players) {
      p.hero = need([hero, "H14", "H15", "H17", "H20"][p.seat]);
      p.role = need((["R04", "R02", "R03", "R03", "R01"] as const)[p.seat]);
      p.hp = p.maxHp = 4;
      p.hand = Array.from({ length: 4 }, () => {
        const i = board.pile.findIndex((c) => c.artId === "C01");
        if (i < 0) throw new Error("缺少普通杀");
        return need(board.pile.splice(i, 1)[0]);
      });
    }
  }
  extract(face: string) {
    const i = this.b.pile.findIndex((c) => c.artId === face);
    if (i < 0) throw new Error("测试牌不在牌堆");
    return need(this.b.pile.splice(i, 1)[0]);
  }
  get seats() {
    return [this.at(0), this.at(1), this.at(2), this.at(3), this.at(4)] as const;
  }
  can(skill: string) {
    return activeSkills(this).some((o) => o.skill === skill);
  }
  menu(skill: string, withCost = false) {
    return need(activeSkills(this).find((o) => o.skill === skill && (!withCost || o.minCards > 0)));
  }
  action(skill: string, targets: number[], cards: string[] = []): FenghuoAction {
    const options = activeSkills(this);
    const o = this.menu(skill, !!cards.length);
    const action = { type: o.type, key: o.key, cards, targets };
    const w = windowOf({
      stage: "play",
      prompt: "出牌",
      actor: 0,
      source: null,
      target: null,
      face: null,
      table: [],
      menus: [{ seat: 0, options, privateCards: [] }],
      ms: 1000,
    });
    if (!legal(w, 0, action)) throw new Error("测试选择不合法");
    return action;
  }
  override *damage(source: Hero | null, q: Hero, n: number, hit: Hit = {}): Flow {
    this.damageLog.push([source?.seat ?? -1, q.seat, n]);
    yield* super.damage(source, q, n, hit);
  }
  override *duel(p: Hero, q: Hero): Flow {
    this.duels.push([p.seat, q.seat]);
    yield* super.duel(p, q);
  }
  override *slash(p: Hero, q: Hero): Flow {
    this.slashes.push([p.seat, q.seat]);
    yield* super.slash(p, q);
  }
  override *requestSlash(p: Hero, targets: Hero[], prompt: string): Flow<boolean> {
    this.chaos.push([p.seat, targets.map((q) => q.seat)]);
    return yield* super.requestSlash(p, targets, prompt);
  }
}
export const table = (hero: string) => new SkillTable(hero);
export function play(
  t: SkillTable,
  name: string,
  targets: number[] = [],
  cards: string[] = [],
  choices: Choice[] = [],
) {
  const flow = useSkill(t, t.action(name, targets, cards));
  t.requests = resolve(flow, flow.next(), choices);
}
export function phase(t: SkillTable, stage: FenghuoPhase, choices: Choice[] = []) {
  t.b.phase = stage;
  const flow = phaseSkills(t);
  t.requests = resolve(flow, flow.next(), choices);
}

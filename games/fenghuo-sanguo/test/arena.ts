import { checkCards, createBoard, heroOf, need } from "../src/board.js";
import type { Card } from "../src/deck.js";
import { Match } from "../src/match.js";
import { type FenghuoAction, type FenghuoOption, fenghuoVersion } from "../src/protocol.js";
import type { Answer, Flow, Request } from "../src/skill-api.js";
import { EndOfGame } from "../src/table.js";
import { expire, legal, type Window } from "../src/window.js";

type Choice = Partial<Pick<FenghuoOption, "key" | "skill" | "face" | "type">> & {
  seat?: number;
  targets?: number[];
  cards?: string[];
};
export type Decision = Choice | "pass" | "timeout";
export const play = (face: string, ...targets: number[]): Choice => ({
  face,
  type: "play",
  targets,
});
export const skill = (name: string, ...targets: number[]): Choice => ({ skill: name, targets });
export const respond = (face: string): Choice => ({ face, type: "respond" });

function reply(w: Window, decision: Decision): Answer[] {
  if (decision === "timeout") {
    expire(w);
    return w.answers;
  }
  const pick: Choice = decision === "pass" ? { type: "pass" } : decision;
  const menu = need(w.menus.find((m) => pick.seat === undefined || m.seat === pick.seat));
  const o = menu.options.find((option) =>
    (["key", "skill", "type", "face"] as const).every(
      (k) => pick[k] === undefined || pick[k] === option[k],
    ),
  );
  if (!o)
    throw new Error(
      `未找到 ${JSON.stringify(pick)}，当前窗口为 ${w.prompt}，选项 ${menu.options.map((o) => o.key)}`,
    );
  const action: FenghuoAction = {
    key: o.key,
    type: o.type,
    cards: pick.cards ?? o.ids.slice(0, o.minCards),
    targets: pick.targets ?? o.pairs?.[0] ?? o.targets.slice(0, o.minTargets),
  };
  if (!legal(w, menu.seat, action)) throw new Error(`动作未获授权 ${JSON.stringify(action)}`);
  return [{ action, seat: menu.seat, timedOut: false, elapsed: 1 }];
}

/** 从完整牌堆抽取实牌作指定局面，不另造同号实体。每次中断也检查全部区域。 */
export class Arena extends Match {
  requests: Request[] = [];
  constructor(...heroes: string[]) {
    const b = createBoard(
      { gameId: "card-case", ruleVersion: fenghuoVersion, seats: 5 },
      (n) => n - 1,
    );
    super(b, (n) => n - 1);
    b.phase = "play";
    b.round = 1;
    b.playMs = 40_000;
    const extra = ["H15", "H17", "H14", "H26", "H12", "H28", "H13", "H35", "H41"].filter(
      (id) => !heroes.includes(id),
    );
    for (const p of this.players) {
      p.candidates = [];
      p.hero = heroes[p.seat] ?? need(extra.shift());
      p.hp = p.maxHp = heroOf(p).baseHp + Number(p.seat === 0);
    }
  }
  get p() {
    return this.at(0);
  }
  get q() {
    return this.at(1);
  }
  get t() {
    return this.at(2);
  }
  extract(artId: string, suit?: Card["suit"], rank?: number) {
    const i = this.b.pile.findIndex(
      (c) => c.artId === artId && (!suit || c.suit === suit) && (!rank || c.rank === rank),
    );
    if (i < 0) throw new Error(`缺少 ${artId} ${suit} ${rank} 的测试实体`);
    return need(this.b.pile.splice(i, 1)[0]);
  }
  hand(seat: number, face: string, suit?: Card["suit"]) {
    const c = this.extract(face, suit);
    this.at(seat).hand.push(c);
    return c;
  }
  arm(seat: number, face: string) {
    const c = this.extract(face);
    this.at(seat).equipment.push(c);
    return c;
  }
  // 拼点和判定只指定花色与点数，从当局牌堆提取符合条件的实体。
  value(suit: Card["suit"], rank: number) {
    const c = need(this.b.pile.find((x) => x.suit === suit && x.rank === rank));
    return this.extract(c.artId, suit, rank);
  }
  top(suit: Card["suit"], rank?: number) {
    const c = rank === undefined ? this.extract("C01", suit) : this.value(suit, rank);
    this.b.pile.unshift(c);
    return c;
  }
  run(flow: Flow, ...choices: Decision[]) {
    try {
      let r = flow.next();
      while (!r.done) {
        checkCards(this.b);
        const w: Window = { ...r.value, opened: 0, answers: [] };
        this.requests.push(structuredClone(r.value));
        const d = choices.shift();
        if (!d) throw new Error(`缺少答案 ${w.prompt}`);
        r = flow.next(reply(w, d));
      }
    } catch (e) {
      if (!(e instanceof EndOfGame)) throw e;
    }
    if (choices.length) throw new Error(`存在多余的测试答案 ${JSON.stringify(choices)}`);
    checkCards(this.b);
  }
  use(...choices: Decision[]) {
    this.run(this.playOne(), ...choices);
  }
}

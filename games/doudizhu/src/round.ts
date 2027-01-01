import { beats, type Card, classify, rank } from "./cards.js";
import {
  type Action,
  type Board,
  bySeat,
  type Event,
  type Fact,
  type Input,
  type Seat,
  seats,
} from "./model.js";
import { settle, springFor } from "./result.js";

const next = [1, 2, 0] as const;
export type Draw = (limit: number) => number;
export function recordingDraw(random: Draw, draws: number[]): Draw {
  return (limit) => {
    const value = random(limit);
    if (!Number.isInteger(value) || value < 0 || value >= limit) throw new Error("随机输入越界");
    draws.push(value);
    return value;
  };
}

export class Round {
  readonly events: Event[] = [];
  readonly input: Input;
  readonly board: Board;
  readonly now: number;
  constructor(input: Input, board: Board, now: number) {
    this.input = input;
    this.board = board;
    this.now = now;
  }

  private emit(fact: Event["fact"]) {
    this.events.push({ seq: ++this.board.eventSeq, fact });
  }
  private record(fact: Fact) {
    const { history } = this.board;
    const suffix = fact.type === "end" ? "终局" : String(history.length + 1).padStart(2, "0");
    const item = { ...fact, id: `${this.input.gameId}/${suffix}` };
    history.push(item);
    this.emit(item);
  }

  private open(phase: "call" | "rob" | "double" | "play", actor: Seat | null) {
    const b = this.board;
    b.phase = phase;
    b.actor = actor;
    b.version++;
    const duration = phase === "play" ? 20000 : 8000;
    b.deadline = this.now + duration * (this.input.clock === "relaxed" ? 2 : 1);
  }

  deal(draw: Draw) {
    const b = this.board;
    if (b.deal) b.first = next[b.first];
    b.deal++;
    const deck = Array.from({ length: 54 }, (_, i) => i);
    // 每次从剩余实体中等概率抽一张，末三张按抽取顺序作底牌。
    const take = () => {
      const card = deck.splice(deck.length === 1 ? 0 : draw(deck.length), 1)[0];
      if (card === undefined) throw new Error("发牌超出牌堆");
      return card;
    };
    b.hands = bySeat(() => []);
    for (let i = 0; i < 17; i++) for (const seat of seats) b.hands[seat].push(take());
    b.bottom = [take(), take(), take()];
    this.record({ type: "deal", deal: b.deal, first: b.first });
    this.open("call", b.first);
  }

  private appoint(seat: Seat, forced = false) {
    const b = this.board;
    b.landlord = seat;
    b.hands[seat].push(...b.bottom);
    this.record({ type: "landlord", seat, bottom: b.bottom, forced });
    this.open("double", null);
  }

  private bid(seat: Seat, yes: boolean, draw: Draw) {
    const b = this.board;
    const following = next[seat];
    if (b.phase === "call") {
      this.record({ type: "call", seat, yes });
      if (yes) {
        b.caller = seat;
        b.candidate = seat;
        if (following === b.first) this.appoint(seat);
        else this.open("rob", following);
      } else if (following !== b.first) this.open("call", following);
      else if (b.deal < 3) this.deal(draw);
      else this.appoint(b.first, true);
      return;
    }
    if (b.caller === null || b.candidate === null) throw new Error("缺少首叫者");
    this.record({ type: "rob", seat, yes });
    if (yes) b.candidate = seat;
    if (seat === b.caller) this.appoint(b.candidate);
    else if (following !== b.first) this.open("rob", following);
    else if (b.candidate !== b.caller) this.open("rob", b.caller);
    else this.appoint(b.caller);
  }

  private finish(finisher: Seat | null, leaving: Seat[]) {
    const b = this.board;
    b.phase = "finished";
    b.actor = null;
    b.version++;
    const spring =
      finisher !== null && b.landlord !== null ? springFor(b.landlord, finisher, b.plays) : null;
    if (spring) this.record({ type: spring });
    this.record({ type: "end", leaving });
    b.result = settle(this.input, b, finisher, leaving, spring);
  }

  private play(seat: Seat, cards: readonly Card[]) {
    const b = this.board;
    const pattern = classify(cards);
    if (
      !pattern ||
      (b.table && !beats(pattern, b.table.pattern)) ||
      !cards.every((c) => b.hands[seat].includes(c))
    )
      return false;
    b.hands[seat] = b.hands[seat].filter((c) => !cards.includes(c));
    b.plays[seat]++;
    b.table = { seat, cards: [...cards], pattern };
    this.record({ type: "play", ...b.table });
    if (!b.hands[seat].length) this.finish(seat, []);
    else this.open("play", next[seat]);
    return true;
  }

  act(seat: Seat, action: Action, draw: Draw): boolean {
    const b = this.board;
    if (
      !action ||
      typeof action !== "object" ||
      (action.type !== "pass" && Object.keys(action).length !== 2)
    )
      return false;
    if (action.type === "double") {
      if (
        b.phase !== "double" ||
        b.pending.length ||
        b.choices[seat] !== null ||
        typeof action.yes !== "boolean"
      )
        return false;
      b.choices[seat] = action.yes;
      this.emit({ type: "lock", seat, yes: action.yes });
      return true;
    }
    if (b.actor !== seat) return false;
    if (action.type === "call" || action.type === "rob") {
      if (action.type !== b.phase || typeof action.yes !== "boolean") return false;
      this.bid(seat, action.yes, draw);
      return true;
    }
    if (b.phase !== "play") return false;
    if (action.type === "play") return this.play(seat, action.cards);
    if (action.type !== "pass" || Object.keys(action).length !== 1 || !b.table) return false;
    this.record({ type: "pass", seat });
    if (next[seat] === b.table.seat) b.table = null;
    this.open("play", next[seat]);
    return true;
  }

  expire(draw: Draw) {
    const b = this.board;
    if (b.phase === "double") {
      if (b.pending.length) {
        b.choices = [null, null, null];
        this.record({ type: "cancel" });
        if (b.multipleBatches) {
          // 先后两批退出仍待开发者裁决。不得把合并或忽略后退者当作既定规则。
          b.phase = "review";
          b.version++;
        } else this.finish(null, b.pending);
      } else {
        this.record({ type: "reveal", choices: bySeat((s) => b.choices[s] ?? false) });
        this.open("play", b.landlord);
      }
      return;
    }
    const seat = b.actor;
    if (seat === null) throw new Error("当前阶段没有行动席");
    if (b.phase === "call" || b.phase === "rob") this.bid(seat, false, draw);
    else if (b.table) this.act(seat, { type: "pass" }, draw);
    else {
      const card = b.hands[seat].reduce((a, c) => (rank(c) < rank(a) ? c : a));
      if (!this.play(seat, [card])) throw new Error("超时领出失败");
    }
  }

  depart(batch: Seat[]) {
    const b = this.board;
    if (!batch.length || b.phase === "finished" || b.phase === "review") return;
    if (b.phase !== "double") return this.finish(null, batch);
    const fresh = batch.filter((s) => !b.pending.includes(s));
    if (!fresh.length) return;
    if (b.pendingAt !== null && b.pendingAt !== this.now) b.multipleBatches = true;
    b.pendingAt = this.now;
    b.pending = seats.filter((s) => b.pending.includes(s) || fresh.includes(s));
    this.emit({ type: "pending", seats: fresh });
  }
}

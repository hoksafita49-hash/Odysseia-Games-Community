import { type Card, type Kind, pick, type Random, shuffle } from "./deck.js";
import {
  type Action,
  actor,
  type Effect,
  next,
  type Phase,
  player,
  type Seat,
  type State,
} from "./model.js";

function remove(cards: Card[], index: number) {
  const card = index >= 0 ? cards.splice(index, 1)[0] : undefined;
  if (!card) throw new Error("缺少待裁决的实体牌");
  return card;
}

// 只修改本步的独立副本。固定窗内的选择和待离席均不切换计时器。
export class Resolution {
  readonly state: State;
  readonly random: Random;
  readonly effects: Effect[] = [];
  constructor(state: State, random: Random) {
    this.state = state;
    this.random = random;
  }
  open(
    phase: Exclude<Phase, { type: "end" }>,
    deadline = this.state.now + this.state.timing[phase.type],
  ) {
    const s = this.state;
    if (!Number.isSafeInteger(deadline)) throw new RangeError("截止时间越界");
    s.phase = phase;
    const generation = (s.timer?.generation ?? 0) + 1;
    s.timer = { generation, deadline, windowId: `${s.gameId}:${generation}` };
  }
  private forgetTop() {
    for (const p of this.state.players) p.peek = [];
  }
  private play(seat: Seat, kind: Kind, id?: number) {
    const hand = player(this.state, seat).hand;
    const card = remove(
      hand,
      hand.findIndex((c) => c.kind === kind && (id === undefined || c.id === id)),
    );
    this.state.spent.push(card);
    this.effects.push({ type: "play", seat, card });
  }
  private draw(seat: Seat) {
    const s = this.state;
    const card = remove(s.deck, 0);
    this.effects.push({ type: "draw", seat, card });
    for (const p of s.players) p.peek.shift();
    if (card.kind === "bomb") this.open({ type: "blast", drawer: seat, bomb: card, locked: null });
    else {
      player(s, seat).hand.push(card);
      this.settle(true);
    }
  }
  private take(target: Seat) {
    const s = this.state;
    const hand = player(s, target).hand;
    if (!hand.length) return;
    const card = remove(hand, pick(hand.length, this.random));
    player(s, s.turn).hand.push(card);
    const exchange = { from: target, to: s.turn, kind: card.kind };
    player(s, target).exchange = exchange;
    player(s, s.turn).exchange = exchange;
    this.effects.push({ type: "exchange", from: target, to: s.turn, card });
  }
  move(a: Action) {
    const s = this.state;
    const p = s.phase;
    if (p.type === "counter" && (a.type === "pass" || a.type === "counter")) {
      p.locked = a.type;
      return;
    }
    if (p.type === "blast" && a.type === "defuse") {
      p.locked = a.id;
      return;
    }
    if (p.type === "return" && a.type === "return") {
      p.locked = a.depth;
      return;
    }
    if (p.type !== "act") throw new Error("阶段与动作不符");
    if (a.type === "draw") return this.draw(s.turn);
    if (a.type === "pass" || a.type === "return" || a.type === "defuse" || a.type === "counter")
      throw new Error("非行动牌");
    this.play(s.turn, a.type);
    switch (a.type) {
      case "transfer":
      case "take":
        this.open({ type: "counter", target: a.target, tool: a.type, blocks: 0, locked: null });
        return;
      case "skip":
        return this.settle(true);
      case "peek":
        player(s, s.turn).peek = s.deck.slice(0, 2).map((c) => c.kind);
        break;
      case "shuffle":
        shuffle(s.deck, this.random);
        this.forgetTop();
        break;
    }
    this.settle(false);
  }
  close() {
    const s = this.state;
    const p = s.phase;
    switch (p.type) {
      case "act":
        return this.draw(s.turn);
      case "counter": {
        const responder = actor(s);
        if (responder === null) throw new Error("缺少响应席");
        if (p.locked === "counter") {
          this.play(responder, "counter");
          this.open({ ...p, blocks: p.blocks + 1, locked: null });
          return;
        }
        // 放行时的响应者承担唯一一次抽牌。拿牌被挡时不反向执行。
        if (p.tool === "transfer") return this.draw(responder);
        if (p.blocks % 2 === 0) this.take(p.target);
        return this.settle(false);
      }
      case "blast": {
        const kit = player(s, p.drawer).hand.find((c) => c.kind === "defuse");
        if (!kit) {
          s.spent.push(p.bomb);
          return this.settle(true, p.drawer);
        }
        this.play(p.drawer, "defuse", p.locked ?? kit.id);
        this.open({ type: "return", drawer: p.drawer, bomb: p.bomb, locked: null });
        return;
      }
      case "return": {
        const depth = p.locked ?? 1 + pick(s.deck.length + 1, this.random);
        s.deck.splice(depth - 1, 0, p.bomb);
        this.forgetTop();
        this.effects.push({ type: "return", seat: p.drawer, depth });
        return this.settle(true);
      }
      case "end":
        throw new Error("已终局");
    }
  }
  // 完成强制后果后才合批。保留原行动席直到找到下一存活席，代抽不会额外跳过下家。
  settle(advance: boolean, blast: Seat | null = null, preserveClock = false) {
    const s = this.state;
    const out: Seat[] = [];
    for (const p of s.players) {
      if (p.out || (!s.pending.includes(p.seat) && p.seat !== blast)) continue;
      p.out = p.seat === blast ? "blast" : "left";
      p.sealed = p.hand;
      p.hand = [];
      p.peek = [];
      p.exchange = null;
      out.push(p.seat);
    }
    s.pending = [];
    const live = s.players.filter((p) => !p.out);
    if (out.length) {
      s.eliminated.push(out);
      if (live.length) {
        for (const seat of out) {
          if (seat === blast) continue;
          const bombs = s.deck.filter((c) => c.kind === "bomb");
          const chosen = bombs[pick(bombs.length, this.random)];
          if (!chosen) throw new Error("缺少待移除的炸弹");
          const card = remove(s.deck, s.deck.indexOf(chosen));
          s.spent.push(card);
          this.effects.push({ type: "remove", card });
          this.forgetTop();
        }
      }
      this.effects.push({ type: "out", seats: out, blast });
    }
    if (live.length <= 1) {
      s.phase = { type: "end" };
      s.timer = null;
      return;
    }
    if (advance || player(s, s.turn).out) s.turn = next(s);
    // 普通行动时他席离开会公开改变局面和可选目标，废止旧命令，保留原截止。
    else if (preserveClock && s.timer) return this.open({ type: "act" }, s.timer.deadline);
    this.open({ type: "act" });
  }
}

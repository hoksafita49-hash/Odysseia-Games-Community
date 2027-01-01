import { pick, type Random, shuffle } from "./deck.js";
import {
  type Board,
  living,
  nextSeat,
  type Out,
  player,
  type RoundAction,
  setStage,
  startTurn,
  targets,
} from "./round-board.js";

function take(b: Board, seat: number, id: number) {
  const hand = player(b, seat).hand;
  const index = hand.findIndex((c) => c.id === id);
  const card = index < 0 ? undefined : hand.splice(index, 1)[0];
  if (!card) throw new Error("已锁定的手牌不存在");
  return card;
}

function complete(b: Board) {
  if (b.pressure > 0) b.pressure--;
  if (!b.pressure) {
    b.owner = nextSeat(b, b.resumeFrom ?? b.owner);
    b.resumeFrom = null;
  }
  startTurn(b);
}

// 暂扣的危险同样计入存活人数约束，离席时不能自动替玩家选择位置。
function dangerPending(b: Board) {
  return b.stage.type === "defuse" || b.stage.type === "reinsert";
}

function removeDanger(b: Board, random: Random) {
  const indexes = b.deck.flatMap((k, i) => (k === "bomb" ? [i] : []));
  const at = indexes[pick(indexes.length, random)];
  if (at === undefined) throw new Error("在堆危险数量不符");
  b.deck.splice(at, 1);
  b.spent.push("bomb");
  b.peek = null;
  b.prediction = null;
}

export function eliminate(b: Board, seat: number, reason: Out, random: Random) {
  const p = player(b, seat);
  if (p.out || b.stage.type === "end") return;
  const before = living(b);
  // 同批最后一席仍须清手牌，倒数第二席已经结清最后一枚炸弹。
  if (before > 1) {
    if (reason === "blast" || (dangerPending(b) && (seat === b.owner || before === 2))) {
      b.spent.push("bomb");
    } else removeDanger(b, random);
  }

  p.out = reason;
  b.spent.push(...p.hand.map((c) => c.kind));
  p.hand = [];

  b.deadlines[seat] = null;
  if (before <= 2) return;
  if (seat === b.owner) {
    b.owner = nextSeat(b, b.resumeFrom ?? b.owner);
    b.pressure = 0;
    b.resumeFrom = null;
    startTurn(b);
    return;
  }
  // 索要未答复时尚未成交。若对象离席，解除私锁，保留原回合剩余时间。
  const stage = b.stage;
  if (
    (stage.type === "give" && stage.target === seat) ||
    (stage.type === "request-target" && !targets(b, true).length)
  )
    setStage(b, { type: "turn" });
}

// 动作、超时和同批离席全部结清后才判终局，避免给短暂留在场上的一席提前判胜。
export function settleBatch(b: Board) {
  const count = living(b);
  if (count > 1) return;
  if (count === 1) b.owner = b.players.findIndex((p) => !p.out);
  b.pressure = 0;
  b.resumeFrom = null;
  b.peek = null;
  b.prediction = null;
  setStage(b, { type: "end" });
}

function draw(b: Board, bottom: boolean, random: Random) {
  const card = bottom ? b.deck.pop() : b.deck.shift();
  const p = player(b, b.owner);
  b.peek = null;
  b.prediction = null;
  if (!card) throw new Error("存活多人时牌堆为空");
  if (card === "bomb") {
    if (!p.hand.some((c) => c.kind === "defuse")) eliminate(b, b.owner, "blast", random);
    else setStage(b, { type: "defuse" });
    return;
  }
  p.hand.push({ id: b.nextId++, kind: card });
  complete(b);
}

function spend(b: Board, id: number) {
  const card = take(b, b.owner, id);
  b.spent.push(card.kind);
  b.discard = card.kind;
}

// 选人只锁定牌，确认目标（索要则是给牌）后才一次性生效。
export function play(b: Board, seat: number, a: RoundAction, random: Random) {
  const owner = player(b, b.owner);
  const stage = b.stage;
  switch (a.type) {
    case "draw":
      return draw(b, false, random);
    case "reinsert":
      b.deck.splice(a.position - 1, 0, "bomb");
      return complete(b);
    case "request":
    case "swap":
    case "delegate":
      return setStage(b, {
        type:
          a.type === "request"
            ? "request-target"
            : a.type === "swap"
              ? "swap-target"
              : "delegate-target",
        id: a.id,
      });
    case "request-target":
      return setStage(b, { type: "give", target: a.target, id: a.id });
    case "swap-target": {
      spend(b, a.id);
      const other = player(b, a.target);
      [owner.hand, other.hand] = [other.hand, owner.hand];
      return setStage(b, { type: "turn" });
    }
    case "delegate-target":
      spend(b, a.id);
      // 每张恰好追加一次。沿用立即插入试算，若连续转移保留尚未完成的压力。
      b.pressure++;
      b.resumeFrom ??= b.owner;
      b.owner = a.target;
      return startTurn(b);
    case "give":
      if (stage.type !== "give") throw new Error("没有待答复的索要");
      spend(b, stage.id);
      owner.hand.push(take(b, seat, a.id));
      return setStage(b, { type: "turn" });
  }
  spend(b, a.id);
  switch (a.type) {
    case "peek":
      b.peek = b.deck.slice(0, 3);
      return;
    case "predict": {
      const i = b.deck.indexOf("bomb");
      b.prediction = { depth: i < 0 ? null : i + 1 };
      return;
    }
    case "shuffle":
      shuffle(b.deck, random);
      b.peek = null;
      b.prediction = null;
      return;
    case "bottom":
      return draw(b, true, random);
    case "defuse":
      return setStage(b, { type: "reinsert" });
    case "reverse":
      b.direction = b.direction === 1 ? -1 : 1;
      return complete(b);
    case "skip":
      return complete(b);
  }
}

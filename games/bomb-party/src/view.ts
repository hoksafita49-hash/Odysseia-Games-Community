import { isSeat } from "@odysseia/game-sdk";
import { actor, legal, player, type Seat, type State } from "./model.js";

export function project(s: State, seat: Seat | null) {
  const phase = s.phase;
  const visible = {
    last: {
      played: s.last.played ? { seat: s.last.played.seat, kind: s.last.played.kind } : null,
      drawnBy: s.last.drawnBy,
      removed: s.last.removed,
    },
    // 同一固定窗内私锁和待退不改变开窗版本，重连也沿用该值。
    baseVersion: s.timer?.generation ?? null,
    gameId: s.gameId,
    ruleVersion: s.ruleVersion,
    players: s.players.map((p) => ({ seat: p.seat, count: p.hand.length, out: p.out })),
    remaining: s.deck.length,
    turn: phase.type === "end" ? null : s.turn,
    actor: actor(s),
    phase: phase.type,
    deadline: s.timer?.deadline ?? null,
    chain:
      phase.type === "counter"
        ? { tool: phase.tool, target: phase.target, blocks: phase.blocks }
        : null,
  };
  if (!isSeat(seat, s.players.length) || player(s, seat).out || s.pending.includes(seat))
    return { ...visible, self: null };
  const p = player(s, seat);
  const locked =
    actor(s) === seat && phase.type !== "act" && phase.type !== "end" ? phase.locked : null;
  return {
    ...visible,
    self: {
      seat,
      hand: p.hand.map(({ id, kind }) => ({ id, kind })),
      peek: p.peek.slice(),
      exchange: p.exchange
        ? { from: p.exchange.from, to: p.exchange.to, kind: p.exchange.kind }
        : null,
      locked,
      actions: legal(s, seat),
    },
  };
}

export function finish(s: State) {
  if (s.phase.type !== "end") return null;
  const winner = s.players.find((p) => !p.out)?.seat ?? null;
  const placements = s.eliminated.map((g) => g.slice()).reverse();
  if (winner !== null) placements.unshift([winner]);
  // 并列占 a 至 b 位，平均权重 N+1-a-b。只交净额权重，不虚构付款边。
  const netNumerators = s.players.map(() => "0");
  let a = 1;
  for (const group of placements) {
    const b = a + group.length - 1;
    for (const seat of group) netNumerators[seat] = String(s.players.length + 1 - a - b);
    a = b + 1;
  }
  return {
    gameId: s.gameId,
    ruleVersion: s.ruleVersion,
    winner,
    placements,
    reason: winner === null ? "all-left" : "last",
    basis: "netOnly",
    amountKind: "weight",
    edges: [],
    denominator: "1",
    netNumerators,
    outcomes: s.players.map((p) => ({
      seat: p.seat,
      out: p.out,
      winsDelta: Number(p.seat === winner),
      gamesDelta: 1,
    })),
  } as const;
}

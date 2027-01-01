import {
  type Board,
  boardEnd,
  type Color,
  inCheck,
  legal,
  type Move,
  other,
  type Piece,
  play,
} from "./board.js";

export type Threat =
  | { type: "quiet" | "check" | "kill" | "unresolved" }
  | { type: "chase"; target: number; rook: boolean; loose: boolean; joint: boolean };

function mates(board: Board, side: Color) {
  for (const move of legal(board, side)) {
    const result = play(board, side, move);
    if (result && inCheck(result, other(side)) && boardEnd(result, other(side)) === "checkmate")
      return true;
  }
  return false;
}

function captures(board: Board, side: Color, to: number) {
  const result: { piece: Piece; after: Board; from: number }[] = [];
  for (const [from, piece] of board.entries()) {
    if (piece?.color !== side) continue;
    const after = play(board, side, { from, to });
    if (after) result.push({ piece, after, from });
  }
  return result;
}

// 棋例取证只沿将军着展开，所有合法应将都满足才算证明，不向玩家提供走法。
// 限制单次取证工作量，分支过多时交上层隔离。
type Proof = "proven" | "absent" | "unresolved";
function forcing(board: Board, side: Color, rook: number | null = null): Proof {
  const foe = other(side);
  let budget = 2400;
  const path = new Set<string>();
  function prove(b: Board, depth: number): Proof {
    if (--budget < 0) return "unresolved";
    if (
      rook !== null &&
      b[rook]?.kind === "R" &&
      captures(b, side, rook).some(
        (c) =>
          (c.piece.kind !== "R" || !captures(c.after, foe, rook).length) && !mates(c.after, foe),
      )
    )
      return "proven";
    const key = positionKey(b, side);
    if (path.has(key)) return "absent";
    path.add(key);
    let result: Proof = "absent";
    for (const m of legal(b, side)) {
      if (budget < 0) {
        result = "unresolved";
        break;
      }
      const check = play(b, side, m);
      if (!check || !inCheck(check, foe)) continue;
      if (!depth) {
        result = "unresolved";
        break;
      }
      let branch: Proof = "proven",
        hasReply = false;
      for (const reply of [...legal(check, foe)].sort(
        (a, b) => Number(!!check[b.to]) - Number(!!check[a.to]),
      )) {
        hasReply = true;
        const answer = play(check, foe, reply);
        const proof = reply.from === rook || !answer ? "absent" : prove(answer, depth - 1);
        if (proof === "absent") {
          branch = "absent";
          break;
        }
        if (proof === "unresolved") branch = "unresolved";
      }
      if (branch === "proven" && (rook === null || hasReply)) {
        result = "proven";
        break;
      }
      if (branch === "unresolved") result = "unresolved";
    }
    path.delete(key);
    return result;
  }
  return prove(board, 12);
}

// 互吃只比较规则能确定的子力关系，不按自定义分值估价。
function balance(won: Piece[], lost: Piece[]) {
  const tally = (kind: string) =>
    won.filter((p) => kind.includes(p.kind)).length -
    lost.filter((p) => kind.includes(p.kind)).length;
  if (!lost.length) return won.length ? 1 : 0;
  if (!won.length) return -1;
  if (tally("R")) return tally("R");
  if (tally("CH")) return tally("CH");
  if (won.every((p) => p.kind === "P") || lost.every((p) => p.kind === "P")) return 0;
  return tally("AE");
}

function exchange(
  b: Board,
  to: number,
  side: Color,
  won: Piece[],
  lost: Piece[],
  depth = 0,
): number | null {
  const occupant = b[to];
  if (!occupant || occupant.kind === "K") return balance(won, lost);
  const responses = captures(b, side, to);
  if (!responses.length) return balance(won, lost);
  if (depth >= 6) return null;
  let best = balance(won, lost);
  for (const r of responses) {
    if (mates(r.after, other(side))) continue;
    const value = exchange(r.after, to, other(side), lost, [...won, occupant], depth + 1);
    if (value === null) return null;
    best = Math.max(best, -value);
  }
  return best;
}

// 吃子离开炮架或保护线后，不能漏算对方立即吃掉的本方车。
function exposedRook(before: Board, board: Board, side: Color, from: number, to: number) {
  return board.some(
    (p, i) =>
      p?.color === side &&
      p.kind === "R" &&
      (!captures(before, other(side), i).length ||
        (before[from]?.kind === "C" &&
          (i - from) * (i - to) < 0 &&
          (from % 9 === to % 9 ? i % 9 === to % 9 : Math.floor(i / 9) === Math.floor(to / 9)))) &&
      captures(board, other(side), i).some(
        (c) => c.piece.kind !== "R" || !captures(c.after, side, i).length,
      ),
  );
}

function gain(board: Board, side: Color, to: number, target: Piece): Threat {
  const foe = other(side);
  const threats = captures(board, side, to);
  let uncertain = false;
  let joint: Threat | null = null;
  for (const { piece, after, from } of threats) {
    const replies = captures(after, foe, to);
    if (mates(after, foe)) continue;
    if (piece.kind === target.kind) {
      const offered = play(board, foe, { from: to, to: from });
      if (offered && !mates(offered, side) && !captures(offered, side, from).length) continue;
    }
    if (piece.kind === "K" || piece.kind === "P") {
      if (piece.kind === "P" && inCheck(after, foe)) {
        const without = after.slice();
        without[to] = null;
        if (inCheck(without, foe)) uncertain = true;
      }
      continue;
    }
    if (target.kind !== "R" && exposedRook(board, after, side, from, to) && !inCheck(after, foe))
      continue;
    const evaluation = exchange(after, to, foe, [], [target]);
    if (evaluation === null) {
      uncertain = true;
      continue;
    }
    if (evaluation >= 0) continue;
    const screen =
      piece.kind === "C" &&
      board.some(
        (p, i) =>
          p?.color === side &&
          (from % 9 === to % 9 ? i % 9 === to % 9 : Math.floor(i / 9) === Math.floor(to / 9)) &&
          (i - from) * (i - to) < 0,
      );
    const solo = balance([target], [piece]) > 0 || !replies.length;
    const threat = {
      type: "chase",
      target: target.id,
      rook: target.kind === "R",
      loose: !replies.length,
      joint: screen || !solo,
    } as const;
    if (!threat.joint) return threat;
    joint = threat;
  }
  return joint ?? { type: uncertain ? "unresolved" : "quiet" };
}

export function classify(
  before: Board,
  after: Board,
  side: Color,
  move: Move,
  previous?: Move,
): Threat {
  const foe = other(side);
  const moved = after[move.to];
  if (!moved) throw new Error("走子后缺少棋子");
  if (inCheck(after, foe)) return { type: "check" };
  const escaping = inCheck(before, side);
  if (escaping && moved.kind === "K") return { type: "quiet" };
  const kill = forcing(after, side);
  if (kill === "proven" && (!escaping || forcing(before, side) !== "proven"))
    return { type: "kill" };
  let best: Threat = kill === "unresolved" ? { type: "unresolved" } : { type: "quiet" };
  for (const [to, p] of after.entries()) {
    if (p?.color !== foe || p.kind === "K") continue;
    if (p.kind === "P") {
      const crossed = (i: number) => (foe === "red" ? i >= 45 : i < 45);
      if (!crossed(to) || (previous?.to === to && !crossed(previous.from))) continue;
    }
    let now = gain(after, side, to, p);
    if (p.kind === "R" && now.type === "quiet") {
      const chase = forcing(after, side, to);
      if (chase === "unresolved") return { type: "unresolved" };
      if (chase === "proven") {
        const prior = forcing(before, side, to);
        if (prior === "unresolved") return { type: "unresolved" };
        if (prior === "absent")
          now = { type: "chase", target: p.id, rook: true, joint: false, loose: true };
      }
    }
    if (now.type === "quiet") continue;
    const old = gain(before, side, to, p);
    if (old.type === "chase") {
      const attackers = captures(before, side, to);
      // 新增参捉者、脱离连将抽车后恢复的净取，不能被同一个受攻格掩盖。
      const fresh = captures(after, side, to).some(
        (c) => !attackers.some((a) => a.piece.id === c.piece.id),
      );
      const freed = attackers.some(
        (a) =>
          a.piece.kind === "R" &&
          a.from !== move.from &&
          forcing(a.after, foe, to) === "proven" &&
          captures(after, side, to).some(
            (c) => c.piece.id === a.piece.id && forcing(c.after, foe, to) === "absent",
          ),
      );
      if (!fresh && !freed) continue;
    }
    if (
      "AE".includes(p.kind) &&
      after.filter((q) => q?.color === side && "RHCP".includes(q.kind)).length === 1
    ) {
      if (forcing(before, foe) === "proven" && forcing(after, foe) === "absent") continue;
      best = { type: "unresolved" };
    } else if (now.type === "unresolved" || old.type === "unresolved")
      best = { type: "unresolved" };
    else if (
      now.type === "chase" &&
      best.type !== "unresolved" &&
      (best.type !== "chase" || now.rook || (now.loose && !best.rook))
    )
      best = now;
  }
  return best;
}

export type Ply = Move & { side: Color; key: string; capture: boolean; threat: Threat };
export function positionKey(board: Board, turn: Color) {
  return (
    turn +
    board.map((p) => (p ? (p.color === "red" ? p.kind : p.kind.toLowerCase()) : ".")).join("")
  );
}

export type Decision =
  | { type: "loss"; side: Color; article: "23.5.1" | "23.5.2" }
  | { type: "draw"; article: "23.5.2" | "22" }
  | { type: "review"; article: "24-26" | "23.4" }
  | Obligation;
export type Obligation = {
  type: "change";
  side: Color | null;
  article: "23.4" | "23.5.2";
  start: number;
  period: number;
  elapsed: number;
};

function repeated(line: readonly Ply[]): number {
  // 局面键含轮走方。首着可从外来点进入，后续每一步仍要依次吻合。
  for (let n = 4; n * 3 <= line.length; n += 2) {
    const start = line.length - 3 * n;
    if (line[start]?.capture) continue;
    let i = start + n;
    while (i < line.length && line[i]?.key === line[i - n]?.key) i++;
    if (i === line.length) return n;
  }
  return 0;
}

function category(moves: readonly Threat[]) {
  const check = moves.every((t) => t.type === "check");
  const forbidden = moves.every((t) => t.type !== "quiet");
  const severe =
    forbidden &&
    moves.every(
      (t) => t.type === "kill" || t.type === "check" || (t.type === "chase" && (t.rook || t.loose)),
    );
  const alone = moves.every((t) => t.type === "chase" && !t.joint);
  const joint = moves.every((t) => t.type === "chase" && t.joint);
  const rook = moves.every((t) => t.type === "chase" && t.rook);
  const loose = moves.every((t) => t.type === "chase" && t.loose);
  return { check, forbidden, severe, alone, joint, rook, loose };
}

export function responsibility(
  red: readonly Threat[],
  black: readonly Threat[],
  ply: number,
): Color | null | "review" {
  if ([...red, ...black].some((t) => t.type === "unresolved")) return "review";
  const r = category(red),
    b = category(black);
  if (r.forbidden !== b.forbidden) return r.forbidden ? "red" : "black";
  if (r.forbidden) {
    if (r.severe !== b.severe) return r.severe ? "red" : "black";
    if ((r.rook && b.rook) || (r.loose && b.loose)) {
      if (r.alone && b.joint) return "red";
      if (b.alone && r.joint) return "black";
    }
  }
  return ply <= 50 ? "red" : null;
}

// 第22条的双向提请按 X1 试桌方案单独核算，不把固定半回合数作为结果。
export function naturalLimit(line: readonly Ply[]) {
  const since = line.slice(line.findLastIndex((p) => p.capture) + 1);
  if (since.length < 120) return false;
  const enough = (side: Color, claim: boolean) => {
    const moves = since.filter((p) => p.side === side);
    const extra = claim
      ? Math.max(0, moves.filter((p) => p.threat.type === "check").length - 10)
      : 0;
    return moves.length - extra >= 60;
  };
  return (
    (enough("red", true) && enough("black", false)) ||
    (enough("red", false) && enough("black", true))
  );
}

export function decide(line: readonly Ply[], pending: Obligation | null): Decision | null {
  const last = line.at(-1);
  if (!last) return null;
  if (pending?.article === "23.4") {
    const review = { type: "review", article: "23.4" } as const;
    if (!pending.side || last.threat.type === "unresolved") return review;
    if (last.side === pending.side && last.threat.type === "quiet") return null;
    if (last.capture) return review;
    if (last.side !== pending.side) {
      // 对方先脱离特殊轨迹时，不能套用普通同盘循环。
      const prior = line.at(-1 - pending.period);
      if (!prior || prior.to !== last.to || prior.threat.type !== last.threat.type) return review;
    }
    if (last.side === pending.side && pending.elapsed >= 2)
      return { type: "loss", side: last.side, article: "23.5.2" };
    return { ...pending, elapsed: pending.elapsed + 1 };
  }
  if (last.capture) return null;
  if (pending) {
    if (last.key === line.at(-1 - pending.period)?.key) {
      const elapsed = pending.elapsed + 1;
      if (pending.side === last.side && elapsed >= 3)
        return { type: "loss", side: last.side, article: "23.5.2" };
      if (elapsed === 4) return { type: "draw", article: "23.5.2" };
      return { ...pending, elapsed };
    }
  }
  const since = line.slice(line.findLastIndex((p) => p.capture) + 1);
  const period = repeated(since);
  const tail = since.slice(-18);
  // 只接受可逐点复核的周期。非等周期、两种审查重叠等争议保留原谱待核。
  let special = 0;
  if (tail.length === 18)
    for (const side of ["red", "black"] as const) {
      const own = tail.filter((p) => p.side === side);
      if (own.some((p) => p.threat.type === "quiet") || new Set(own.map((p) => p.to)).size < 3)
        continue;
      const cycle = [3, 4].find((n) =>
        own.every(
          (p, i) => i < n || (p.to === own[i - n]?.to && p.threat.type === own[i - n]?.threat.type),
        ),
      );
      if (!cycle || special || period) return { type: "review", article: "23.4" };
      special = cycle * 2;
    }
  if (period || special) {
    const cycle = period ? since.slice(-period * 3) : tail;
    const threats = (side: Color) => cycle.filter((p) => p.side === side).map((p) => p.threat);
    const red = threats("red"),
      black = threats("black");
    if (category(red).check !== category(black).check)
      return { type: "loss", side: category(red).check ? "red" : "black", article: "23.5.1" };
    const side = responsibility(red, black, line.length);
    if (side === "review" || (special && side === null))
      return { type: "review", article: period ? "24-26" : "23.4" };
    return {
      type: "change",
      side,
      period: period || special,
      article: period ? "23.5.2" : "23.4",
      start: line.length - cycle.length,
      elapsed: 0,
    };
  }
  return naturalLimit(line) ? { type: "draw", article: "22" } : null;
}

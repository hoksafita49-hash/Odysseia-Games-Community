export type Color = "red" | "black";
export type Kind = "K" | "A" | "E" | "H" | "R" | "C" | "P";
export type Piece = Readonly<{ color: Color; kind: Kind; id: number }>;
export type Board = readonly (Piece | null)[];
export type Move = { from: number; to: number };

export function other(side: Color): Color {
  return side === "red" ? "black" : "red";
}

export function square(label: string): number {
  if (typeof label !== "string" || !/^[a-i][0-9]$/.test(label)) throw new Error("交点无效");
  return Number(label[1]) * 9 + label.charCodeAt(0) - 97;
}

export function label(i: number): string {
  return String.fromCharCode(97 + (i % 9)) + Math.floor(i / 9);
}

export function initialBoard(): Board {
  const board = Array<Piece | null>(90).fill(null);
  for (const color of ["red", "black"] as const) {
    function place(i: number, kind: Kind) {
      const id = color === "red" ? i : (9 - Math.floor(i / 9)) * 9 + (i % 9);
      board[id] = { id, kind, color };
    }
    (["R", "H", "E", "A", "K", "A", "E", "H", "R"] as const).forEach((kind, i) => {
      place(i, kind);
    });
    for (const i of [19, 25]) place(i, "C");
    for (const i of [27, 29, 31, 33, 35]) place(i, "P");
  }
  return board;
}

// 仅判断行棋几何与炮架，送将和照面在试走后的盘面检查。
function reaches(board: Board, from: number, to: number, piece: Piece): boolean {
  if (from === to) return false;
  const x = to % 9,
    y = Math.floor(to / 9);
  const dx = x - (from % 9),
    dy = y - Math.floor(from / 9);
  const a = Math.abs(dx),
    b = Math.abs(dy);
  const red = piece.color === "red";
  const palace = x >= 3 && x <= 5 && (red ? y <= 2 : y >= 7);
  switch (piece.kind) {
    case "K":
      return palace && a + b === 1;
    case "A":
      return palace && a === 1 && b === 1;
    case "E":
      return a === 2 && b === 2 && (red ? y <= 4 : y >= 5) && !board[(from + to) / 2];
    case "P":
      return (dx === 0 && dy === (red ? 1 : -1)) || (a === 1 && b === 0 && (red ? y >= 5 : y <= 4));
    case "H":
      return a * b === 2 && !board[from + (a === 2 ? dx / 2 : (9 * dy) / 2)];
    case "R":
    case "C": {
      if (dx && dy) return false;
      const step = dx ? Math.sign(dx) : Math.sign(dy) * 9;
      let screens = piece.kind === "C" && board[to] ? 1 : 0;
      for (let i = from + step; i !== to; i += step) if (board[i] && --screens < 0) return false;
      return screens === 0;
    }
  }
}

export function inCheck(board: Board, side: Color): boolean {
  const king = board.findIndex((p) => p?.kind === "K" && p.color === side);
  if (king < 0) throw new Error("缺少将帅");
  return board.some((p, i) => {
    if (!p || p.color === side) return false;
    if (p.kind === "K" && king % 9 === i % 9) {
      for (let j = Math.min(king, i) + 9; j < Math.max(king, i); j += 9) if (board[j]) return false;
      return true;
    }
    return reaches(board, i, king, p);
  });
}

export function play(board: Board, side: Color, { from, to }: Move): Board | null {
  const p = board[from];
  if (
    !Number.isInteger(from) ||
    !Number.isInteger(to) ||
    to < 0 ||
    to >= 90 ||
    !p ||
    p.color !== side ||
    board[to]?.color === side ||
    board[to]?.kind === "K" ||
    !reaches(board, from, to, p)
  )
    return null;
  const next = board.slice();
  next[from] = null;
  next[to] = p;
  return inCheck(next, side) ? null : next;
}

export function* legal(board: Board, side: Color): Generator<Move> {
  for (let from = 0; from < 90; from++) {
    if (board[from]?.color !== side) continue;
    for (let to = 0; to < 90; to++) if (play(board, side, { from, to })) yield { from, to };
  }
}

export function boardEnd(board: Board, side: Color) {
  if (legal(board, side).next().done) return inCheck(board, side) ? "checkmate" : "stalemate";
  if (!board.some((p) => p && "RCHP".includes(p.kind))) return "insufficient";
  return null;
}

import { type Kind, type Piece, square } from "../src/board.js";

export function position(text: string) {
  const board = Array<Piece | null>(90).fill(null);
  for (const token of text.split(" ")) {
    const id = square(token.slice(1));
    const kind = token.charAt(0).toUpperCase() as Kind;
    board[id] = { kind, id, color: token.startsWith(kind) ? "red" : "black" };
  }
  return board;
}

export function move(text: string) {
  return { from: square(text.slice(0, 2)), to: square(text.slice(2)) };
}

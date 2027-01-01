import {
  faceOf,
  type Hand,
  isRun,
  nextSeat,
  playableResponses,
  type Response,
  type Seat,
  type Tile,
  type Window,
  winningShapes,
} from "../core/index.js";

export type TurnAction =
  { kind: "discard" | "addedKong" | "concealedKong"; tile: Tile } | { kind: "self" };
export type StandardAction = TurnAction | { kind: "respond"; choice: Response };
export function turnOptions(hand: Hand, drawn: Tile | null, hasWall: boolean): TurnAction[] {
  const actions: TurnAction[] = hand.concealed.map((tile) => ({ kind: "discard", tile }));
  if (drawn === null) return actions;
  if (winningShapes(hand, 136).length) actions.push({ kind: "self" });
  if (!hasWall) return actions;
  for (const tile of hand.concealed) {
    const same = hand.concealed.filter((t) => faceOf(t) === faceOf(tile));
    if (same.length === 4 && tile === same[0]) actions.push({ kind: "concealedKong", tile });
    if (
      hand.melds.some((m) => m.kind === "pong" && m.tiles.some((t) => faceOf(t) === faceOf(tile)))
    )
      actions.push({ kind: "addedKong", tile });
  }
  return actions;
}
export function responseOptions(hand: Hand, w: Window, seat: Seat, hasWall: boolean): Response[] {
  if (seat === w.source || w.choices[seat]) return [];
  const actions: Response[] = [{ kind: "pass" }];
  if (winningShapes({ ...hand, concealed: [...hand.concealed, w.tile] }, 136).length)
    actions.push({ kind: "win" });
  if (w.kind === "rob" || !hasWall) return playableResponses(w, actions);
  const face = faceOf(w.tile);
  const matching = hand.concealed.filter((t) => faceOf(t) === face);
  if (matching.length === 3) actions.push({ kind: "openKong", tiles: matching });
  for (const [index, a] of hand.concealed.entries()) {
    for (const b of hand.concealed.slice(index + 1)) {
      const x = faceOf(a),
        y = faceOf(b);
      if (x === face && y === face) actions.push({ kind: "pong", tiles: [a, b] });
      if (seat !== nextSeat(w.source)) continue;
      const first = Math.min(face, x, y);
      if (isRun(first) && Math.max(face, x, y) === first + 2 && new Set([face, x, y]).size === 3)
        actions.push({ kind: "chi", tiles: [a, b] });
    }
  }
  return playableResponses(w, actions);
}
export function timeoutTile(hand: Hand, drawn: Tile | null): Tile {
  const tile = drawn ?? [...hand.concealed].sort((a, b) => faceOf(a) - faceOf(b))[0];
  if (tile === undefined) throw new Error("无可弃手牌");
  return tile;
}

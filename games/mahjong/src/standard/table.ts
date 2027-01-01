import {
  deal,
  draw,
  type Four,
  faceOf,
  four,
  type Hand,
  lockChoice,
  type Meld,
  nextSeat,
  openWindow,
  resolveWindow,
  type Seat,
  seats,
  type Tile,
  validateTiles,
  type Window,
} from "../core/index.js";
import { responseOptions, type StandardAction, timeoutTile, turnOptions } from "./options.js";
import { scoreStandard, settleStandard, type WinSource } from "./score.js";

export const standardVersion = "M1-R0.3" as const;
export interface StandardInput {
  gameId: string;
  ruleVersion: typeof standardVersion;
  mode: "free" | "coins";
  timing: "standard" | "relaxed" | "control4";
}
type Phase =
  | { kind: "turn"; seat: Seat; drawn: Tile | null; kong: boolean }
  | { kind: "response"; window: Window; kong: boolean }
  | {
      kind: "end";
      reason: "win" | "draw" | "abandoned";
      robbed: Tile | null;
      theory: ReturnType<typeof settleStandard> | null;
    };

interface RiverTile {
  tile: Tile;
  seat: Seat;
  takenBy: Seat | null;
}
export interface Table {
  input: StandardInput;
  dealer: Seat;
  wall: Tile[];
  hands: Four<Hand>;
  river: RiverTile[];
  phase: Phase;
  left: Four<boolean>;
  generation: number;
  deadline: number;
}
function actionDuration(table: Table) {
  return table.input.timing === "relaxed" ? 30000 : 15000;
}
export function config(input: StandardInput): StandardInput {
  if (
    typeof input?.gameId !== "string" ||
    !input.gameId.trim() ||
    input.ruleVersion !== standardVersion ||
    !["free", "coins"].includes(input.mode) ||
    !["standard", "relaxed", "control4"].includes(input.timing)
  )
    throw new Error("大众麻将开局参数错误");
  const { gameId, ruleVersion, mode, timing } = input;
  return { gameId, ruleVersion, mode, timing };
}
export function start(input: StandardInput, dealer: Seat, wall: Tile[], now: number): Table {
  if (wall.length !== 136) throw new Error("大众麻将牌集错误");
  const { hands, firstDraw, remaining } = deal(wall, dealer);
  const table: Table = {
    input: config(input),
    dealer,
    wall: remaining,
    hands: four((s) => ({ concealed: hands[s], melds: [] })),
    river: [],
    phase: { kind: "turn", seat: dealer, drawn: firstDraw, kong: false },
    left: four(() => false),
    generation: 1,
    deadline: 0,
  };
  table.deadline = now + actionDuration(table);
  return table;
}
export function options(t: Table, seat: Seat): StandardAction[] {
  if (t.left[seat]) return [];
  const phase = t.phase;
  if (phase.kind === "turn" && seat === phase.seat)
    return turnOptions(t.hands[seat], phase.drawn, !!t.wall.length);
  if (phase.kind === "response")
    return responseOptions(t.hands[seat], phase.window, seat, !!t.wall.length).map((choice) => ({
      kind: "respond",
      choice,
    }));
  return [];
}

function take(t: Table, seat: Seat, tiles: readonly Tile[]) {
  const h = t.hands[seat];
  const remaining = h.concealed.filter((v) => !tiles.includes(v));
  if (h.concealed.length - remaining.length !== tiles.length) throw new Error("实体不在手中");
  h.concealed = remaining;
}
function nextTurn(t: Table, seat: Seat, now: number, source: "head" | "tail" | "claim") {
  let drawn: Tile | null = null;
  if (source !== "claim") {
    const { tile, remaining } = draw(t.wall, source);
    t.wall = remaining;
    drawn = tile;
    const h = t.hands[seat];
    h.concealed = [...h.concealed, tile];
  }
  t.phase = { kind: "turn", seat, drawn, kong: source === "tail" };
  t.deadline = now + actionDuration(t);
}
function endDraw(t: Table, reason: "draw" | "abandoned") {
  t.phase = { kind: "end", reason, robbed: null, theory: null };
}
function endWin(t: Table, sourceSeat: Seat, source: WinSource, tile: Tile, winners: Seat[]) {
  const last = !t.wall.length;
  const wins = winners.map((seat) => {
    const h = t.hands[seat];
    const score = scoreStandard(
      seat === sourceSeat ? h : { ...h, concealed: [...h.concealed, tile] },
      source,
      last,
    );
    if (!score) throw new Error("胡形复核失败");
    return { ...score, seat, source, last, face: faceOf(tile) };
  });
  t.phase = {
    kind: "end",
    reason: "win",
    robbed: source === "rob" ? tile : null,
    theory: settleStandard(`${t.input.gameId}/${t.generation}`, sourceSeat, tile, wins),
  };
}
function discardOrRob(
  t: Table,
  seat: Seat,
  tile: Tile,
  kind: "discard" | "rob",
  now: number,
  kong: boolean,
) {
  if (kind === "discard") {
    take(t, seat, [tile]);
    t.river.push({ tile, seat, takenBy: null });
  }
  const duration =
    t.input.timing === "relaxed" ? 12000 : t.input.timing === "control4" ? 4000 : 6000;
  const window = openWindow(kind, seat, tile, now, duration);
  t.phase = { kind: "response", window, kong };
  t.deadline = window.deadline;
}

// 只在已复制的局面执行。裁决前保留补杠者的原碰及手中第四张。
export function play(t: Table, seat: Seat, action: StandardAction, now: number): boolean {
  const phase = t.phase;
  if (t.left[seat] || !action || typeof action !== "object") return false;
  if (phase.kind === "response") {
    if (action.kind !== "respond" || !action.choice || typeof action.choice !== "object")
      return false;
    const locked = lockChoice(
      phase.window,
      seat,
      now,
      action.choice,
      responseOptions(t.hands[seat], phase.window, seat, !!t.wall.length),
    );
    if (!locked) return false;
    phase.window = locked;
    return true;
  }
  if (phase.kind !== "turn" || phase.seat !== seat || action.kind === "respond") return false;
  const h = t.hands[seat];
  if (
    !turnOptions(h, phase.drawn, !!t.wall.length).some(
      (a) =>
        a.kind === action.kind &&
        (a.kind === "self" || ("tile" in action && a.tile === action.tile)),
    )
  )
    return false;
  t.generation++;
  switch (action.kind) {
    case "self":
      if (phase.drawn === null) return false;
      endWin(t, seat, phase.kong ? "kongDraw" : "self", phase.drawn, [seat]);
      break;
    case "concealedKong": {
      const tiles = h.concealed.filter((x) => faceOf(x) === faceOf(action.tile));
      take(t, seat, tiles);
      h.melds = [...h.melds, { kind: "concealedKong", tiles }];
      nextTurn(t, seat, now, "tail");
      break;
    }
    case "addedKong":
      discardOrRob(t, seat, action.tile, "rob", now, false);
      break;
    case "discard":
      discardOrRob(t, seat, action.tile, "discard", now, phase.kong);
      break;
  }
  return true;
}
export function expire(t: Table, now: number) {
  const phase = t.phase;
  if (phase.kind === "end") throw new Error("终局已封存");
  t.generation++;
  if (phase.kind === "turn") {
    discardOrRob(
      t,
      phase.seat,
      timeoutTile(t.hands[phase.seat], phase.drawn),
      "discard",
      now,
      phase.kong,
    );
    return;
  }
  const w = phase.window,
    verdict = resolveWindow(w, now);
  if (!verdict) throw new Error("响应未截止");
  const { source, tile } = w;
  if (verdict.kind === "wins") {
    if (w.kind === "rob") take(t, source, [tile]);
    endWin(
      t,
      source,
      w.kind === "rob" ? "rob" : phase.kong ? "kongDiscard" : "discard",
      tile,
      verdict.winners,
    );
    return;
  }
  if (w.kind === "rob") {
    const h = t.hands[source];
    const pong = h.melds.find(
      (m) => m.kind === "pong" && m.tiles.some((x) => faceOf(x) === faceOf(tile)),
    );
    if (!pong) throw new Error("找不到补杠原碰");
    take(t, source, [tile]);
    h.melds = h.melds.map(
      (m): Meld => (m === pong ? { kind: "addedKong", tiles: [...m.tiles, tile] } : m),
    );
    nextTurn(t, source, now, "tail");
  } else if (verdict.kind === "claim") {
    const { seat, choice } = verdict;
    const river = t.river.at(-1);
    if (!river || river.tile !== tile || river.takenBy !== null) throw new Error("弃牌引用错误");
    river.takenBy = seat;
    take(t, seat, choice.tiles);
    const h = t.hands[seat];
    h.melds = [...h.melds, { kind: choice.kind, tiles: [...choice.tiles, tile] }];
    nextTurn(t, seat, now, choice.kind === "openKong" ? "tail" : "claim");
  } else if (!t.wall.length) endDraw(t, "draw");
  else if (t.left.every(Boolean)) endDraw(t, "abandoned");
  else nextTurn(t, nextSeat(source), now, "head");
}
export function depart(t: Table, leaving: readonly Seat[]) {
  // 终局之后的断开仅保留在受理日志中，不改本局弃权统计。
  if (t.phase.kind === "end") return;
  for (const s of leaving) t.left[s] = true;
  if (t.phase.kind === "turn" && t.left.every(Boolean)) endDraw(t, "abandoned");
}
export function checkTable(t: Table) {
  const all = [...t.wall, ...t.river.filter((x) => x.takenBy === null).map((x) => x.tile)];
  for (const s of seats) {
    const h = t.hands[s];
    all.push(...h.concealed, ...h.melds.flatMap((m) => m.tiles));
    if (t.phase.kind !== "end") {
      const extra =
        (t.phase.kind === "turn" && s === t.phase.seat) ||
        (t.phase.kind === "response" &&
          t.phase.window.kind === "rob" &&
          s === t.phase.window.source);
      if (h.concealed.length + 3 * h.melds.length !== (extra ? 14 : 13))
        throw new Error("暗手数量异常");
    }
  }
  if (t.phase.kind === "end" && t.phase.robbed !== null) all.push(t.phase.robbed);
  if (all.length !== 136) throw new Error("实体数量异常");
  validateTiles(all, 136);
}

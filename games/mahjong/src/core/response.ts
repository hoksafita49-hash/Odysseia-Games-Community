import { nextSeat, type Seat, seats, type Tile } from "./tiles.js";

export type Response =
  { kind: "win" | "pass" } | { kind: "pong" | "chi" | "openKong"; tiles: readonly Tile[] };
export type WindowKind = "discard" | "rob";
export interface Window {
  kind: WindowKind;
  source: Seat;
  tile: Tile;
  openedAt: number;
  deadline: number;
  /** 仅服务端调度，旧快照沿用原截止。 */
  closeAt?: number;
  choices: Partial<Record<Seat, Response>>;
}
export type Verdict =
  | { kind: "wins"; winners: Seat[] }
  | { kind: "claim"; seat: Seat; choice: Extract<Response, { tiles: readonly Tile[] }> }
  | { kind: "pass" };

export function openWindow(
  kind: WindowKind,
  source: Seat,
  tile: Tile,
  now: number,
  duration: 6000 | 12000 | 4000 = 6000,
): Window {
  return { kind, source, tile, openedAt: now, deadline: now + duration, choices: {} };
}
// 客户端始终看到完整响应期限。只在无人可再选择时按统一的动画节拍提前裁决。
export function paceResponses(w: Window, now: number, canChoose: (seat: Seat) => boolean) {
  w.closeAt ??= w.deadline;
  if (seats.some((s) => s !== w.source && !w.choices[s] && canChoose(s))) return w.closeAt;
  const beats = Math.max(2, Math.floor((now - w.openedAt) / 300) + 1);
  w.closeAt = Math.min(w.closeAt, w.openedAt + beats * 300);
  return w.closeAt;
}

export function playableResponses(w: Window, choices: Response[]) {
  return w.closeAt !== undefined && !choices.some((c) => c.kind !== "pass") ? [] : choices;
}

export function sameResponse(a: Response, b: Response) {
  if (a.kind !== b.kind) return false;
  if (!("tiles" in a)) return !("tiles" in b);
  return (
    "tiles" in b &&
    Array.isArray(b.tiles) &&
    a.tiles.length === b.tiles.length &&
    a.tiles.every((t) => b.tiles.includes(t))
  );
}
// legal 为本席基于开窗快照生成的选项，含本玩法的缺门或过胡等限制。只锁服务端的原始选项。
export function lockChoice(
  w: Window,
  seat: Seat,
  now: number,
  choice: Response,
  legal: readonly Response[],
): Window | null {
  if (
    !seats.includes(seat) ||
    seat === w.source ||
    w.choices[seat] ||
    !(now >= w.openedAt && now < (w.closeAt ?? w.deadline))
  )
    return null;
  if (w.kind === "rob" && choice.kind !== "win" && choice.kind !== "pass") return null;
  if (choice.kind === "chi" && seat !== nextSeat(w.source)) return null;
  const accepted = legal.find((a) => sameResponse(a, choice));
  return accepted ? { ...w, choices: { ...w.choices, [seat]: structuredClone(accepted) } } : null;
}
export function resolveWindow(w: Window, now: number): Verdict | null {
  if (!(now >= (w.closeAt ?? w.deadline))) return null;
  const winners = seats.filter((s) => w.choices[s]?.kind === "win");
  if (winners.length) return { kind: "wins", winners };
  let claim: Verdict = { kind: "pass" };
  for (const seat of seats) {
    const choice = w.choices[seat];
    if (!choice || !("tiles" in choice)) continue;
    if (claim.kind === "claim" && claim.choice.kind !== "chi") {
      if (choice.kind === "chi") continue;
      throw new Error("同面碰杠冲突，须复核实体");
    }
    claim = { kind: "claim", seat, choice };
  }
  return claim;
}

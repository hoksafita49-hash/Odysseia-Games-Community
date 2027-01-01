import { faceOf, four, type Seat, seats } from "../core/index.js";
import { active, options, type State, turns } from "./model.js";
import { required, suits } from "./rules.js";
import { type Dry, settle } from "./settlement.js";

export function finish(t: State) {
  const p = t.phase;
  if (p.kind !== "end") return null;
  const dry =
    p.reason === "dry" || p.reason === "abandoned"
      ? new Map<Seat, Dry>(active(t).map((s) => [s, required(p.classes[s])]))
      : undefined;
  const result = settle(seats, t.facts, dry);
  return structuredClone({
    ...t.input,
    game: "sichuan",
    id: `${t.input.gameId}/终局`,
    finalVersion: t.generation,
    unit: "amount" as const,
    reason: p.reason,
    classes: p.classes,
    seats,
    dealer: t.dealer,
    batches: t.batches.map(({ tile, ...batch }) => ({ ...batch, face: faceOf(tile) })),
    players: four((s) => ({
      seat: s,
      games: 1,
      won: !active(t).includes(s),
      first: t.batches[0]?.wins.some((w) => w.seat === s) ?? false,
      left: t.left[s],
      forfeit: t.left[s] && active(t).includes(s),
    })),
    ...result,
  });
}

function privateView(t: State, s: Seat) {
  const p = t.phase;
  if (t.left[s] || !active(t).includes(s) || p.kind === "end") return null;
  const mine = {
    hand: t.hands[s],
    passed: t.passed[s],
    sent: t.exchange?.sent[s],
    received: t.exchange?.received[s],
  };
  switch (p.kind) {
    case "exchange":
      return { ...mine, locked: p.choices[s] ?? null };
    case "declare":
      return { ...mine, locked: p.choices[s] ?? null, suits };
    case "response":
      return {
        ...mine,
        locked: p.window.choices[s] ?? null,
        responses: p.window.choices[s] ? [] : options(t, s),
      };
    case "turn":
      return { ...mine, drawn: s === p.seat ? p.drawn : null, actions: turns(t, s) };
  }
}

export function project(t: State, s: Seat | null) {
  if (s !== null && !seats.includes(s)) throw Error("无效座位");
  const p = t.phase;
  // 公开窗号与私下提交次数无关。固定窗内不暴露其他席位的锁定、资格与离席。
  return structuredClone({
    ...t.input,
    version: t.generation,
    phase: p.kind,
    deadline: p.kind === "end" ? null : p.kind === "response" ? p.window.deadline : t.deadline,
    dealer: t.dealer,
    remaining: t.wall.length,
    river: t.river.map(({ seat, taken, tile }) => ({ seat, taken, face: faceOf(tile) })),
    batches: t.batches.map(({ tile, ...batch }) => ({ ...batch, face: faceOf(tile) })),
    missing: t.missing,
    direction: t.exchange?.direction ?? null,
    actor: p.kind === "turn" ? p.seat : null,
    offer:
      p.kind === "response"
        ? { kind: p.window.kind, face: faceOf(p.window.tile), source: p.window.source }
        : null,
    hands: four((i) => ({
      count: t.hands[i].concealed.length,
      melds: t.hands[i].melds.map((m) =>
        m.kind === "concealedKong"
          ? { kind: m.kind }
          : { kind: m.kind, faces: m.tiles.map(faceOf) },
      ),
    })),
    kongs: t.facts.flatMap((f, index) => ("wins" in f ? [] : [{ ...f, event: index + 1 }])),
    mine: s === null ? null : privateView(t, s),
  });
}

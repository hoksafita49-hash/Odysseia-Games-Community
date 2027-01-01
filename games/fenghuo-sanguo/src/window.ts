import { isDeepStrictEqual } from "node:util";
import { isSeat } from "@odysseia/game-sdk";
import { attackRange, type Board, distance, need } from "./board.js";
import type { FenghuoAction, FenghuoView } from "./protocol.js";
import type { Answer, Request } from "./skill-api.js";

export type Window = Request & { opened: number; answers: Answer[] };

function subset<T>(selected: T[], allowed: T[], min: number, max: number) {
  return (
    Array.isArray(selected) &&
    selected.length >= min &&
    selected.length <= max &&
    new Set(selected).size === selected.length &&
    Array.from(selected).every((id) => allowed.includes(id))
  );
}

export function legal(w: Window, seat: number, a: FenghuoAction) {
  const menu = w.menus.find((m) => m.seat === seat);
  if (!menu || w.answers.some((r) => r.seat === seat)) return false;
  const op = menu.options.find((o) => o.key === a?.key && o.type === a.type);
  if (
    !op ||
    !subset(a.cards, op.ids, op.minCards, op.maxCards) ||
    !subset(a.targets, op.targets, op.minTargets, op.maxTargets) ||
    (op.pairs &&
      !op.pairs.some(([first, second]) => first === a.targets[0] && second === a.targets[1]))
  )
    return false;
  const value: FenghuoAction = {
    type: op.type,
    key: op.key,
    cards: [...a.cards],
    targets: [...a.targets],
  };
  if (op.type === "order") {
    if (
      typeof a.split !== "number" ||
      !Number.isSafeInteger(a.split) ||
      a.split < 0 ||
      a.split > a.cards.length
    )
      return false;
    value.split = a.split;
  }
  return isDeepStrictEqual(a, value);
}

export function expire(w: Window) {
  for (const m of w.menus) {
    if (w.answers.some((r) => r.seat === m.seat)) continue;
    const op = need(m.options.find((o) => o.type === "pass" || o.type === "end") ?? m.options[0]);
    const action: FenghuoAction = {
      type: op.type,
      key: op.key,
      cards: op.ids.slice(0, op.minCards),
      targets: op.pairs?.[0]?.slice() ?? op.targets.slice(0, op.minTargets),
    };
    if (op.type === "order") action.split = action.cards.length;
    if (!legal(w, m.seat, action)) throw new Error("缺少本窗口的合法到期操作");
    w.answers.push({ seat: m.seat, action, timedOut: true, elapsed: w.ms });
  }
}

export function complete(w: Window) {
  if (w.stage !== "counter") return w.menus.length === w.answers.length;
  // 无懈按回合座序裁决。较低优先级先到包时，仍须等前序席本人决定或到点。
  for (const m of w.menus) {
    const answer = w.answers.find((a) => a.seat === m.seat);
    if (!answer) return false;
    if (answer.action.type !== "pass") return true;
  }
  return true;
}

export function view(b: Board, w: Window | null, seat: number | null): FenghuoView {
  if (seat !== null && !isSeat(seat, b.seats)) throw new Error("烽火三国席位无效");
  const viewer = seat === null ? null : need(b.players[seat]);
  const personal = viewer && !viewer.dead && !viewer.left && !b.result ? viewer : null;
  const menu = w?.menus.find((m) => m.seat === personal?.seat);
  const answer = w?.answers.find((r) => r.seat === personal?.seat);
  const selected =
    answer?.action.type === "choose"
      ? menu?.options.find((o) => o.key === answer.action.key)?.hero
      : null;
  const players = b.players.map((p) => ({
    seat: p.seat,
    role: b.result || p.dead || p.role === "R01" || p === personal ? p.role : null,
    hero: p.hero,
    hp: p.hp,
    maxHp: p.maxHp,
    count: p.hand.length,
    dead: p.dead,
    left: p.left,
    offline: p.offline,
    chained: p.chained,
    flipped: p.flipped,
    dying: !!p.hero && !p.dead && p.hp <= 0,
    range: attackRange(p),
    distance: viewer && !viewer.dead && !p.dead ? distance(b, viewer, p) : null,
    equipment: p.equipment,
    judgments: p.judgments.map((c) => ({ ...c, artId: b.converted[c.id] ?? c.artId })),
    marks: [
      ...(p.disabled ? ["技能失效"] : []),
      ...(p.flags.drunk ? ["酒"] : []),
      ...(p.flags.裸衣 ? ["裸衣"] : []),
      ...(p.flags.天义 ? [p.flags.天义 > 0 ? "天义胜" : "天义未胜"] : []),
      ...p.spent.map((s) => `${s}已用`),
      ...p.wounds.map((c) => `创·${c.rank}`),
    ],
  }));
  return structuredClone({
    gameId: b.gameId,
    ruleVersion: b.ruleVersion,
    seats: b.seats,
    scene: b.scene,
    lord: b.lord,
    round: b.round,
    turn: b.phase && !b.result ? b.turn : null,
    stage: w?.stage ?? "end",
    phase: b.result ? null : b.phase,
    actor: w?.actor ?? null,
    deadline: w ? w.opened + w.ms : null,
    baseVersion: w ? b.version : null,
    players,
    prompt: w?.prompt ?? b.result?.reason ?? "",
    source: w?.source ?? null,
    target: w?.target ?? null,
    face: w?.face ?? null,
    table: w?.table ?? [],
    remaining: b.pile.length,
    discardCount: b.discard.length,
    logs: b.logs,
    self: personal
      ? {
          seat: personal.seat,
          role: personal.role,
          hand: personal.hand,
          candidates: personal.candidates,
          selected: selected ?? null,
          privateCards: menu?.privateCards ?? [],
          actions: answer ? [] : (menu?.options ?? []),
        }
      : null,
    result: b.result,
  });
}

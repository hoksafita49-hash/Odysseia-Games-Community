import { isSeat } from "@odysseia/game-sdk";
import { type Card, pack } from "./deck.js";
import {
  actor,
  next,
  player,
  type Snapshot,
  type State,
  type Timing,
  trial,
  version,
} from "./model.js";

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("L-0.3 状态校验失败");
}
function positive(n: number) {
  return Number.isSafeInteger(n) && n > 0;
}
export function timing(t: Timing = trial): Timing {
  const { act, counter, blast, return: put } = t;
  check([act, counter, blast, put].every(positive));
  return { act, counter, blast, return: put };
}
export function snapshot(s: State): Snapshot {
  return {
    ruleVersion: version,
    stateVersion: s.version,
    eventSeq: s.version,
    data: structuredClone(s),
  };
}

function validateCards(s: State) {
  const all = pack(s.players.length);
  const seen = new Set<number>();
  const last = s.last;
  check(
    last &&
      (last.played === null ||
        (isSeat(last.played.seat, s.players.length) &&
          last.played.kind !== "bomb" &&
          all.some((c) => c.kind === last.played?.kind))) &&
      (last.drawnBy === null || isSeat(last.drawnBy, s.players.length)) &&
      isSeat(last.removed, s.players.length),
  );
  const add = (card: Card) => {
    check(isSeat(card.id, all.length) && all[card.id]?.kind === card.kind && !seen.has(card.id));
    seen.add(card.id);
  };
  for (const p of s.players) {
    for (const card of [...p.hand, ...p.sealed]) {
      check(card.kind !== "bomb");
      add(card);
    }
    check(
      Array.isArray(p.peek) &&
        p.peek.length <= 2 &&
        p.peek.every((kind, i) => s.deck[i]?.kind === kind),
    );
    if (p.exchange) {
      const { from, to, kind } = p.exchange;
      check(
        isSeat(from, s.players.length) &&
          isSeat(to, s.players.length) &&
          from !== to &&
          (from === p.seat || to === p.seat) &&
          kind !== "bomb" &&
          all.some((c) => c.kind === kind),
      );
    }
  }
  for (const card of [...s.spent, ...s.deck]) add(card);
  const p = s.phase;
  const inFlight = p.type === "blast" || p.type === "return";
  if (inFlight) {
    check(p.bomb.kind === "bomb");
    add(p.bomb);
  }
  check(seen.size === all.length);
  const alive = s.players.filter((p) => !p.out).length;
  if (alive) check(s.deck.filter((c) => c.kind === "bomb").length + Number(inFlight) === alive - 1);
}
function validatePhase(s: State) {
  const p = s.phase;
  const alive = s.players.filter((p) => !p.out).length;
  if (p.type === "end") {
    check(alive <= 1 && s.timer === null && !s.pending.length);
    return;
  }
  check(alive >= 2 && player(s, s.turn).out === null);
  const t = s.timer;
  check(
    t &&
      positive(t.generation) &&
      t.generation <= s.version &&
      positive(t.deadline) &&
      t.deadline > s.now &&
      t.deadline - s.now <= s.timing[p.type] &&
      t.windowId === `${s.gameId}:${t.generation}`,
  );
  switch (p.type) {
    case "act":
      check(!s.pending.length);
      break;
    case "counter": {
      check(
        (p.tool === "transfer" || p.tool === "take") &&
          p.target === next(s) &&
          Number.isSafeInteger(p.blocks) &&
          p.blocks >= 0 &&
          p.blocks <= s.spent.filter((c) => c.kind === "counter").length,
      );
      const responder = actor(s);
      check(
        responder !== null &&
          (p.locked === null ||
            p.locked === "pass" ||
            (p.locked === "counter" &&
              player(s, responder).hand.some((c) => c.kind === "counter"))),
      );
      break;
    }
    case "blast":
    case "return": {
      check(p.drawer === s.turn || p.drawer === next(s));
      const locked = p.locked;
      if (locked === null) break;
      if (p.type === "blast")
        check(player(s, p.drawer).hand.some((c) => c.kind === "defuse" && c.id === locked));
      else check(positive(locked) && locked <= s.deck.length + 1);
      break;
    }
    default:
      throw new Error("未知阶段");
  }
}

// 受保护快照仅由服务端传入。版本、牌张和窗口不一致时中止恢复，不能重新洗牌。
export function restore(data: Snapshot): State {
  const s = structuredClone(data.data);
  check(
    data.ruleVersion === version &&
      s.ruleVersion === version &&
      typeof s.gameId === "string" &&
      s.gameId.trim() &&
      positive(s.version) &&
      s.version === data.stateVersion &&
      s.version === data.eventSeq &&
      Number.isSafeInteger(s.now) &&
      s.now >= 0,
  );
  check(s.timing);
  s.timing = timing(s.timing);
  check(
    Array.isArray(s.players) &&
      isSeat(s.turn, s.players.length) &&
      Array.isArray(s.deck) &&
      Array.isArray(s.spent),
  );
  const n = s.players.length;
  check(Array.isArray(s.pending) && Array.isArray(s.eliminated));
  const out = s.eliminated.flat();
  check(s.eliminated.every((g) => Array.isArray(g) && g.length > 0));
  for (const group of [out, s.pending])
    check(new Set(group).size === group.length && group.every((i) => isSeat(i, n)));
  for (const [i, p] of s.players.entries()) {
    check(p.seat === i && Array.isArray(p.hand) && Array.isArray(p.sealed));
    if (out.includes(p.seat))
      check(
        (p.out === "left" || p.out === "blast") &&
          !p.hand.length &&
          !s.pending.includes(p.seat) &&
          !p.peek.length &&
          p.exchange === null,
      );
    else check(p.out === null && !p.sealed.length);
  }
  validateCards(s);
  validatePhase(s);
  return s;
}

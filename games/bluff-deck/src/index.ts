import {
  type Action,
  type Card,
  type GameContext,
  type GameEngine,
  type GameInput,
  type GameSnapshot,
  type GameView,
  type Rank,
  type Seat,
  type Step,
  seats,
} from "@odysseia/game-sdk";

import { redealFirst } from "./redeal.js";

const risks = [10, 20, 35, 55, 80, 100] as const;
const targets = [7, 8, 9] as const;
type Face = Card["rank"];

interface Player {
  active: boolean;
  departed: boolean;
  penalties: number;
  // 在本轮洗好牌堆中的五张起始位置。离席后保留位置，不再持牌。
  start: number | null;
  hand: number[];
}

export interface State {
  gameId: string;
  version: number;
  turnMs: GameInput["turnMs"];
  now: number;
  generation: number;
  deadline: number;
  round: number;
  first: Seat;
  target: Rank;
  deck: Face[];
  players: Record<Seat, Player>;
  actor: Seat | null;
  last: { seat: Seat; indices: number[] } | null;
  reveal: GameView["reveal"];
}

function validTime(now: number) {
  return Number.isSafeInteger(now) && now >= 0 && now <= Number.MAX_SAFE_INTEGER - 40000;
}
function validSeat(seat: Seat) {
  return seats.includes(seat);
}
function draw(ctx: GameContext, n: number) {
  const value = ctx.random(n);
  if (!Number.isInteger(value) || value < 0 || value >= n) throw new Error("抽取结果超出范围");
  return value;
}
function deck(): Face[] {
  return [...targets.flatMap((rank) => Array<Face>(8).fill(rank)), "wild", "wild"];
}
function player(): Player {
  return { active: true, departed: false, penalties: 0, start: null, hand: [] };
}
function risk(p: Player) {
  return risks[p.penalties] ?? 100;
}
function active(s: State) {
  return seats.filter((seat) => s.players[seat].active);
}
function nextSeat(after: Seat, eligible: Seat[]) {
  return eligible.find((seat) => seat > after) ?? eligible[0];
}
function assign(s: State, actor: Seat) {
  s.actor = actor;
  s.generation++;
  s.deadline = s.now + s.turnMs;
}
function deal(s: State, first: Seat, ctx: GameContext) {
  s.round++;
  s.first = first;
  s.last = null;
  s.target = targets[draw(ctx, 3)] as Rank;
  const pool = deck();
  s.deck = [];
  // 每次从剩余实体中等概率取一张，最后一张无需额外抽取。
  while (pool.length > 1) s.deck.push(...pool.splice(draw(ctx, pool.length), 1));
  s.deck.push(...pool);
  let offset = 0;
  for (const seat of seats) {
    const p = s.players[seat];
    p.start = p.active ? offset : null;
    p.hand = p.active ? Array.from({ length: 5 }, (_, i) => offset + i) : [];
    if (p.active) offset += 5;
  }
  assign(s, first);
}
function legal(s: State, seat: Seat | null): Action["type"][] {
  if (seat === null || s.actor !== seat) return [];
  if (!s.last) return ["play"];
  return active(s).some((other) => other !== seat && s.players[other].hand.length > 0)
    ? ["play", "challenge"]
    : ["challenge"];
}
function id(s: State, index: number) {
  // 按发到的次序编号，与牌面和洗牌前的实体编号无关。
  return `${s.round}-${index}`;
}
function selected(s: State, actor: Seat, ids: string[]): number[] | null {
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 3 || new Set(ids).size !== ids.length)
    return null;
  const indices: number[] = [];
  for (const value of ids) {
    const index = s.players[actor].hand.find((i) => id(s, i) === value);
    if (index === undefined) return null;
    indices.push(index);
  }
  return indices;
}
function face(s: State, index: number): Face {
  const value = s.deck[index];
  if (value === undefined) throw new Error("牌序无效");
  return value;
}
function remove(s: State, seat: Seat) {
  s.players[seat].active = false;
  s.players[seat].hand = [];
}
function challenge(s: State, challenger: Seat, ctx: GameContext) {
  if (!s.last) throw new Error("缺少被质疑的一手");
  const { seat, indices } = s.last;
  const cards = indices.map((i) => face(s, i));
  const penalized = cards.every((rank) => rank === s.target || rank === "wild") ? challenger : seat;
  const p = s.players[penalized];
  const roll = draw(ctx, 100) + 1;
  const eliminated = roll <= risk(p);
  if (eliminated) remove(s, penalized);
  else p.penalties++;
  s.reveal = { seat, cards, challenger, penalized, roll, eliminated };
  s.last = null;
}

// 裁决已锁动作后一次合并离席，再判终局。不能先公布胜者再撤回。
function advance(
  s: State,
  ctx: GameContext,
  leaving: readonly Seat[],
  kind: "play" | "challenge" | "leave",
) {
  for (const seat of leaving) {
    remove(s, seat);
    s.players[seat].departed = true;
  }
  const alive = active(s);
  if (alive.length <= 1) {
    s.actor = null;
    s.last = null;
    return;
  }
  const successor = nextSeat(s.first, alive);
  if (successor === undefined) throw new Error("缺少轮首席");
  if (kind === "challenge") {
    deal(s, successor, ctx);
    return;
  }
  if (!s.last) {
    if (!s.players[s.first].active) {
      s.first = successor;
      assign(s, successor);
    }
    return;
  }
  const author = s.last.seat;
  const other = nextSeat(
    author,
    alive.filter((seat) => seat !== author && s.players[seat].hand.length > 0),
  );
  if (!s.players[author].active || other === undefined) {
    // 试玩暂沿用顺延案。正常质疑后的轮转不受此选择影响。
    deal(s, redealFirst(s.first, alive, "rotate"), ctx);
  } else if (other !== s.actor) {
    assign(s, other);
  }
}

function step(state: State, type: string, leaving: readonly Seat[] = []): Step<State> {
  // 每次成功转换对应一个权威事件。私有牌序和动作由服务端保存在受保护快照中。
  return {
    state,
    events: [
      {
        type,
        version: state.version,
        now: state.now,
        round: state.round,
        actor: state.actor,
        leaving: seats.filter((seat) => leaving.includes(seat)),
      },
    ],
  };
}
function apply(
  state: State,
  ctx: GameContext,
  action: Action,
  automatic: boolean,
): Step<State> | null {
  const actor = state.actor;
  if (actor === null || !action || !legal(state, actor).includes(action.type)) return null;
  const leaving = ctx.leaving ?? [];
  if (!leaving.every(validSeat)) return null;
  const s = structuredClone(state);
  s.version++;
  s.now = automatic ? state.deadline : ctx.now;
  s.reveal = null;
  if (action.type === "play") {
    if (Object.keys(action).length !== 2) return null;
    const indices = selected(s, actor, action.cardIds);
    if (!indices) return null;
    const p = s.players[actor];
    p.hand = p.hand.filter((index) => !indices.includes(index));
    s.last = { seat: actor, indices };
  } else {
    if (Object.keys(action).length !== 1) return null;
    challenge(s, actor, ctx);
  }
  advance(s, ctx, leaving, action.type);
  return step(s, automatic ? `timeout-${action.type}` : action.type, leaving);
}

function inWindow(s: State, now: number) {
  return s.actor !== null && validTime(now) && now >= s.now && now < s.deadline;
}

export const bluffEngine: GameEngine<State> = {
  init(input, ctx) {
    if (
      input.ruleVersion !== "Y-0.3" ||
      typeof input.gameId !== "string" ||
      !input.gameId.trim() ||
      ![20000, 40000].includes(input.turnMs) ||
      !validTime(ctx.now) ||
      (input.risk !== undefined &&
        (input.risk.length !== risks.length || risks.some((n, i) => input.risk?.[i] !== n)))
    ) {
      throw new Error("开局参数不符合 Y-0.3");
    }
    const first = draw(ctx, 4) as Seat;
    const s: State = {
      gameId: input.gameId,
      turnMs: input.turnMs,
      version: 1,
      now: ctx.now,
      generation: 0,
      deadline: 0,
      round: 0,
      first,
      target: 7,
      deck: [],
      players: { 0: player(), 1: player(), 2: player(), 3: player() },
      actor: first,
      last: null,
      reveal: null,
    };
    deal(s, first, ctx);
    return step(s, "init");
  },
  reduce(s, cmd, ctx) {
    if (
      !inWindow(s, ctx.now) ||
      cmd.gameId !== s.gameId ||
      cmd.expectedVersion !== s.version ||
      cmd.seat !== s.actor ||
      typeof cmd.actionId !== "string" ||
      !cmd.actionId.trim()
    )
      return null;
    return apply(s, ctx, cmd.action, false);
  },
  timeout(s, timer, ctx) {
    if (
      s.actor === null ||
      !validTime(ctx.now) ||
      ctx.now < s.deadline ||
      timer.generation !== s.generation ||
      timer.deadline !== s.deadline
    )
      return null;
    const first = s.players[s.actor].hand[0];
    if (first === undefined) return null;
    return apply(
      s,
      ctx,
      legal(s, s.actor).includes("play")
        ? { type: "play", cardIds: [id(s, first)] }
        : { type: "challenge" },
      true,
    );
  },
  leave(state, departures, ctx) {
    const leaving = [...departures, ...(ctx.leaving ?? [])];
    if (
      !inWindow(state, ctx.now) ||
      !leaving.every(validSeat) ||
      !leaving.some((seat) => !state.players[seat].departed)
    )
      return null;
    const s = structuredClone(state);
    s.now = ctx.now;
    s.version++;
    advance(s, ctx, leaving, "leave");
    return step(s, "leave", leaving);
  },
  timer(s) {
    return s.actor === null ? null : { generation: s.generation, deadline: s.deadline };
  },
  project(s, seat) {
    const p = seat !== null && validSeat(seat) ? s.players[seat] : null;
    const r = s.reveal;
    return {
      round: s.round,
      target: s.target,
      actor: s.actor,
      players: seats.map((seat) => {
        const p = s.players[seat];
        return { seat, active: p.active, count: p.hand.length, risk: risk(p) };
      }),
      last: s.last ? { seat: s.last.seat, count: s.last.indices.length } : null,
      reveal: r
        ? {
            seat: r.seat,
            challenger: r.challenger,
            penalized: r.penalized,
            cards: [...r.cards],
            roll: r.roll,
            eliminated: r.eliminated,
          }
        : null,
      hand: p?.active ? p.hand.map((index) => ({ id: id(s, index), rank: face(s, index) })) : [],
      legal: legal(s, seat),
    };
  },
  snapshot(s): GameSnapshot {
    return {
      ruleVersion: "Y-0.3",
      stateVersion: s.version,
      eventSeq: s.version,
      data: structuredClone(s),
    };
  },
  restore,
  finish(s) {
    if (s.actor !== null) return null;
    const winner = active(s)[0] ?? null;
    return {
      winner,
      reason: winner === null ? "all-left" : "last",
      placements:
        winner === null ? [[...seats]] : [[winner], seats.filter((seat) => seat !== winner)],
      denominator: "1",
      netNumerators: seats.map((seat) =>
        winner === null ? "0" : winner === seat ? "300" : "-100",
      ),
    };
  },
};

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error("Y-0.3 快照无效");
}
function positive(value: number) {
  return Number.isSafeInteger(value) && value > 0;
}
function restore(data: unknown): State {
  const snapshot = structuredClone(data) as GameSnapshot;
  check(snapshot?.ruleVersion === "Y-0.3");
  const s = snapshot.data as State;
  check(
    s &&
      typeof s.gameId === "string" &&
      s.gameId.trim() &&
      positive(s.version) &&
      snapshot.stateVersion === s.version &&
      snapshot.eventSeq === s.version &&
      [20000, 40000].includes(s.turnMs) &&
      validTime(s.now) &&
      positive(s.deadline) &&
      positive(s.round) &&
      positive(s.generation) &&
      s.round <= s.generation &&
      s.generation <= s.version &&
      validSeat(s.first) &&
      targets.includes(s.target),
  );
  check(
    Array.isArray(s.deck) &&
      s.deck.length === 26 &&
      deck().sort().join() === [...s.deck].sort().join() &&
      s.deck.every((rank) => targets.some((target) => target === rank) || rank === "wild"),
  );
  check(s.players && Object.keys(s.players).length === 4);
  let offset = 0;
  for (const seat of seats) {
    const p = s.players[seat];
    check(
      p &&
        typeof p.active === "boolean" &&
        typeof p.departed === "boolean" &&
        !(p.active && p.departed) &&
        Number.isInteger(p.penalties) &&
        p.penalties >= 0 &&
        p.penalties < risks.length,
    );
    check(Array.isArray(p.hand) && p.hand.length <= 5);
    if (!p.active) check(p.hand.length === 0);
    if (p.start === null) {
      check(!p.active);
      continue;
    }
    check(p.start === offset);
    let previous = offset - 1;
    for (const i of p.hand) {
      check(Number.isInteger(i) && i > previous && i < offset + 5);
      previous = i;
    }
    offset += 5;
  }
  check(offset >= 10 && s.players[s.first].start !== null);
  const alive = active(s);
  if (alive.length <= 1) {
    check(s.actor === null && s.last === null);
  } else {
    check(
      s.actor !== null &&
        alive.includes(s.actor) &&
        s.now < s.deadline &&
        s.deadline <= s.now + s.turnMs,
    );
    if (s.last === null) {
      check(s.first === s.actor && alive.every((seat) => s.players[seat].hand.length === 5));
    } else {
      const { seat, indices } = s.last;
      check(
        alive.includes(seat) &&
          Array.isArray(indices) &&
          indices.length >= 1 &&
          indices.length <= 3 &&
          new Set(indices).size === indices.length,
      );
      const p = s.players[seat];
      const begin = p.start;
      check(
        begin !== null &&
          indices.every(
            (i) => Number.isInteger(i) && i >= begin && i < begin + 5 && !p.hand.includes(i),
          ),
      );
      check(
        s.actor ===
          nextSeat(
            seat,
            alive.filter((other) => other !== seat && s.players[other].hand.length > 0),
          ),
      );
    }
  }
  const r = s.reveal;
  if (r !== null) {
    check(
      !s.last &&
        r &&
        validSeat(r.seat) &&
        validSeat(r.challenger) &&
        r.seat !== r.challenger &&
        (r.penalized === r.seat || r.penalized === r.challenger) &&
        positive(r.roll) &&
        r.roll <= 100 &&
        Array.isArray(r.cards) &&
        r.cards.length >= 1 &&
        r.cards.length <= 3 &&
        r.cards.every((rank) => rank === "wild" || targets.some((target) => rank === target)),
    );
    const p = s.players[r.penalized];
    check(
      r.eliminated === true
        ? !p.active && r.roll <= risk(p)
        : r.eliminated === false && p.penalties > 0 && r.roll > (risks[p.penalties - 1] ?? 100),
    );
  }
  return s;
}

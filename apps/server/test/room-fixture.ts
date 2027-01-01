import type { GameEngine, Seat } from "@odysseia/game-sdk";

type State = { actor: Seat; count: number; deadline: number };
const step = (state: State) => ({ state, events: [{ type: "test" }] });
export const engine: GameEngine<State> = {
  init: ({ turnMs }, ctx) => step({ actor: 0, count: 0, deadline: ctx.now + turnMs }),
  reduce: (s, c, x) =>
    c.seat === s.actor ? step({ actor: 1, count: s.count + 1, deadline: x.now + 20000 }) : null,
  timeout: (s, _t, x) => step({ actor: 1, count: s.count + 1, deadline: x.now + 20000 }),
  leave: (s) => step({ ...s, count: 2 }),
  timer: (s) => (s.count >= 2 ? null : { generation: s.count, deadline: s.deadline }),
  project: (s, seat) => ({
    round: 1,
    target: 7,
    actor: s.actor,
    players: [0, 1, 2, 3].map((i) => ({ seat: i as Seat, count: 5, risk: 10, active: true })),
    last: null,
    reveal: null,
    hand: seat === null ? [] : [{ id: `only-${seat}`, rank: 7 }],
    legal: seat === s.actor ? ["challenge"] : [],
  }),
  snapshot: (s) => s,
  restore: (d) => d as State,
  finish: (s) =>
    s.count === 2
      ? {
          winner: 1,
          placements: [[1], [0, 2, 3]],
          reason: "last",
          denominator: "1",
          netNumerators: ["-1", "3", "-1", "-1"],
        }
      : null,
};

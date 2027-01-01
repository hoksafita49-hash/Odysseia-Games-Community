import { expect } from "vitest";
import { type Action, type Seat, type State, xiangqi as x } from "../src/index.js";

export function ctx(now: number, leaving: readonly Seat[] = []) {
  return {
    now,
    leaving,
    random() {
      throw new Error("不应重新分色");
    },
  };
}
export function start(red: Seat = 0, clock: "standard" | "relaxed" = "standard") {
  return x.init(
    { gameId: "局一", ruleVersion: "X1", clock },
    {
      now: 0,
      random(max) {
        expect(max).toBe(2);
        return red;
      },
    },
  ).state;
}
export function command(s: State, seat: Seat, action: Action) {
  return {
    gameId: s.input.gameId,
    seat,
    action,
    actionId: String(s.version),
    expectedVersion: s.version,
  };
}
export function act(
  s: State,
  seat: Seat,
  action: Action,
  now: number,
  leaving: readonly Seat[] = [],
) {
  const next = x.reduce(s, command(s, seat, action), ctx(now, leaving));
  if (!next) throw new Error(`拒绝第 ${s.version} 步 ${JSON.stringify(action)}`);
  return next.state;
}
export function move(notation: string): Action {
  return { type: "move", from: notation.slice(0, 2), to: notation.slice(2) };
}
export function playLine(s: State, text: string) {
  for (const m of text.split(" "))
    s = act(s, s.turn === "red" ? s.red : s.red === 0 ? 1 : 0, move(m), s.opened + 1000);
  return s;
}

export function timer(s: State) {
  const t = x.timer(s);
  if (!t) throw new Error("缺少计时器");
  return t;
}

import { expect, it } from "vitest";
import { doudizhuEngine as game, type State, seats } from "../src/index.js";
import { act, command, ctx, doubleWindow, fixture, input, leave, need, tick } from "./fixtures.js";

function restore(state: State) {
  return game.restore(JSON.parse(JSON.stringify(game.snapshot(state))));
}

const viewers = [...seats, null] as const;
for (const clock of ["standard", "relaxed"] as const) {
  const open = doubleWindow(fixture("", "", "", 0, { ...input, clock }), true);
  const deadline = need(game.timer(open)).deadline;
  const locked = (yes: boolean) => act(open, 0, { type: "double", yes }, 1000);
  const before = game.project(open, null);
  const expected = [4, 4];

  it.each(seats)(`%s 席先退，已锁是或否均只取消，不分配分时退出责任（${clock}）`, (first) => {
    expect(before.multipliers.map((m) => m.raw)).toEqual(expected);
    for (const second of seats.filter((s) => s !== first)) {
      const results = [];
      for (const yes of [true, false]) {
        const choice = locked(yes);
        expect(game.project(choice, 0).self?.choice).toBe(yes);
        const pending = leave(choice, [first], 2000);
        expect(game.project(pending, null)).toEqual(before);
        expect(
          game.reduce(
            pending,
            command(pending, first === 1 ? 2 : 1, { type: "double", yes: true }),
            ctx(3000),
          ),
        ).toBeNull();
        const two = leave(restore(pending), [second], deadline - 1);
        expect(game.timer(two)).toEqual(game.timer(open));
        expect(game.timeout(two, need(game.timer(open)), ctx(deadline - 1))).toBeNull();
        for (const seat of viewers) {
          const view = game.project(two, seat);
          expect({ ...view, self: null }).toEqual(before);
          if (seat !== 0 || first === 0 || second === 0)
            expect(view.self?.choice ?? null).toBeNull();
        }
        const step = need(game.timeout(restore(two), need(game.timer(open)), ctx(deadline)));
        expect(step.events.map((e) => e.fact.type)).toEqual(["cancel"]);
        const end = restore(step.state);
        expect(end).toEqual(step.state);
        expect(end.board.choices).toEqual([null, null, null]);
        expect(game.finish(end)).toBeNull();
        expect(game.timer(end)).toBeNull();
        expect(game.timeout(end, need(game.timer(open)), ctx(deadline))).toBeNull();
        expect(game.leave(end, [first], ctx(deadline + 1))).toBeNull();
        const visible = game.project(end, null);
        expect(visible).toMatchObject({
          phase: "review",
          deadline: null,
          self: null,
          multipliers: before.multipliers,
        });
        expect(visible.history.slice(0, -1)).toEqual(before.history);
        expect(visible.history.at(-1)).toEqual({ type: "cancel", id: expect.any(String) });
        for (const seat of viewers) expect(game.project(end, seat)).toEqual(visible);
        results.push(visible);
      }
      expect(results[0]).toEqual(results[1]);
    }
  });

  it.each([true, false])(`已锁 %s，比较同刻分笔、同批和恰在截止退出（${clock}）`, (yes) => {
    const s = locked(yes);
    const split = tick(leave(leave(s, [1], 2000), [2], 2000));
    const batch = tick(leave(s, [2, 1], 2000));
    expect(game.finish(split)).toEqual(game.finish(batch));
    const cancelled = need(game.finish(batch));
    expect(cancelled.history.slice(-2).map((f) => f.type)).toEqual(["cancel", "end"]);
    expect(cancelled.multipliers).toEqual(before.multipliers);
    expect(cancelled.netNumerators).toEqual(["8", "-4", "-4"]);
    // 已有提前退出时，第二席恰在截止离开也不能恢复加倍。
    const early = leave(s, [1], 2000);
    const boundary = leave(early, [2], deadline);
    expect(game.finish(boundary)).toEqual(game.finish(tick(early, [2])));
    for (const seat of viewers) {
      const view = game.project(boundary, seat);
      expect(view.history.some((f) => f.type === "reveal")).toBe(false);
      expect(view.multipliers).toEqual(before.multipliers);
    }
    const at = leave(s, [1, 2], deadline);
    const revealed = need(game.finish(at));
    expect(game.finish(tick(s, [1, 2]))).toEqual(revealed);
    expect(revealed.history.slice(-2).map((f) => f.type)).toEqual(["reveal", "end"]);
    expect(revealed.history.at(-2)).toMatchObject({ choices: [yes, false, false] });
    expect(revealed.multipliers.map((m) => m.raw)).toEqual(yes ? [8, 8] : expected);
    expect(revealed.netNumerators).toEqual(yes ? ["16", "-8", "-8"] : ["8", "-4", "-4"]);
    for (const seat of viewers) {
      expect(game.project(batch, seat).history).toEqual(cancelled.history);
      expect(game.project(at, seat).history).toEqual(revealed.history);
    }
  });
}

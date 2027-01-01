import { expect, it } from "vitest";
import { type Action, bombParty as game, replay, version } from "../src/index.js";
import { seeded } from "./seed.js";
import { Table } from "./table.js";

// 从投影列出的合法动作取样，逐步往返快照。只作离线覆盖，不作为真人或平衡数据。
it.each([2, 3, 4, 5])("%i 人混合动作在有限步内结束且重放一致", (count) => {
  const played = new Set<Action["type"]>();
  for (let i = 0; i < 16; i++) {
    const random = seeded(i + 1);
    const init = game.init(
      { gameId: `混合-${count}-${i}`, ruleVersion: version, count },
      { now: 0, random },
    );
    const t = new Table(init.state, random);
    let draws = 0;
    for (let k = 0; k < 256 && t.s.phase.type !== "end"; k++) {
      const view = game.project(t.s, null);
      const actor = view.actor;
      if (actor === null) throw new Error("进行中无行动席");
      const options = game.project(t.s, actor).self?.actions ?? [];
      const action = options.length ? options[random(options.length)] : null;
      if (action) {
        played.add(action.type);
        t.move(actor, action);
      } else t.tick();
      if (t.events.at(-1)?.effects.some((e) => e.type === "draw")) draws++;
    }
    expect(draws).toBeLessThanOrEqual(init.state.deck.length + (count === 2 ? 3 : count + 2));
    const result = game.finish(t.s);
    expect(result?.placements).toHaveLength(count);
    expect(result?.netNumerators.map(Number).reduce((a, b) => a + b, 0)).toBe(0);
    const stream = JSON.parse(JSON.stringify([...init.events, ...t.events]));
    expect(replay(null, stream)).toEqual(t.s);
  }
  expect(Array.from(played).sort()).toEqual([
    "counter",
    "defuse",
    "draw",
    "pass",
    "peek",
    "return",
    "shuffle",
    "skip",
    "take",
    "transfer",
  ]);
});

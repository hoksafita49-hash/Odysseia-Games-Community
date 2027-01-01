import { expect, it } from "vitest";
import { type FlavorEvent, flavor, gameRules } from "../src/mystery/flavor.js";
import { startMatch } from "../src/mystery/match.js";
import type { Room } from "../src/mystery/store.js";

const events: FlavorEvent[] = [
  "invite",
  "accepted",
  "decline",
  "expired",
  "turn",
  "end",
  "nickname",
  "blocked",
];
function room(game: Room["game"]): Room {
  const players = game === "pressure" ? ["1", "2", "3"] : ["1", "2"];
  return {
    id: "12345",
    channelType: 0,
    game,
    players,
    revision: 0,
    messages: [],
    info: "",
    until: 500,
    match: startMatch(game, players, 0),
  };
}
it.each(["duel", "devil", "pressure"] as const)(
  "%s 的每类彩蛋按轮换新，重试稳定，不读私有信息",
  (game) => {
    const r = room(game);
    if (!r.match) throw new Error();
    const m = r.match;
    for (const key of ["stats", "duel", "devil", "pressure"])
      Object.defineProperty(m, key, {
        get() {
          throw new Error("不得读取私有字段");
        },
      });
    for (const event of events) {
      const a = flavor(r, event);
      expect(a).toBe(flavor(r, event));
      expect(a).not.toMatch(/@|https?:|<:|12345/);
      r.revision++;
      expect(flavor(r, event)).not.toBe(a);
    }
    expect(gameRules(r).length).toBeLessThan(2000);
  },
);

it("规则按钮说明时间、结算和关键边界", () => {
  expect(gameRules(room("duel"))).toContain("打满 7 轮");
  expect(gameRules(room("devil"))).toContain("主动认输");
  expect(gameRules(room("pressure"))).toContain("上取整到分钟");
});

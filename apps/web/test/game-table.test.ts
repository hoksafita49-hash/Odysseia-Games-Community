import { describe, expect, it } from "vitest";
import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import GameTable, { type TableAudience, type TableFrame, tableKey } from "../src/GameTable.js";

const base = { gameId: "round", seconds: null, busy: false };
const d = {
  ...base,
  version: 1,
  phase: "play" as const,
  actor: 0,
  landlord: 0,
  bottom: null,
  counts: [20, 17, 17],
  table: null,
  multipliers: [],
  self: null,
};
const m = {
  ...base,
  version: 1,
  stage: "turn" as const,
  actor: 0,
  remaining: 42,
  counts: [14, 13, 13, 13],
  river: [],
  offer: null,
  mine: null,
};
const x = {
  ...base,
  red: 0,
  turn: "red" as const,
  check: false,
  clocks: { red: 60000, black: 60000 },
  board: Array.from({ length: 90 }, () => null),
  result: null,
  line: [],
};
const samples: [TableFrame, string][] = [
  [{ game: "d1", epoch: 1, view: d }, "斗地主"],
  [{ game: "x1", epoch: 1, view: x }, "中国象棋"],
  [{ game: "m1", epoch: 1, view: { ...m, variant: "大众麻将" } }, "大众麻将"],
  [{ game: "m2", epoch: 1, view: { ...m, variant: "四川麻将" } }, "四川麻将"],
];
function audience(game: TableFrame["game"]): TableAudience {
  return { game, gameId: base.gameId, epoch: 1, seat: null };
}

describe("四桌整帧渲染", () => {
  it.each(samples)("公开投影选择对应桌面 %#", async (frame, label) => {
    const app = createSSRApp(() => h(GameTable, { audience: audience(frame.game), frame }));
    const html = await renderToString(app);
    expect(html).toContain('aria-label="' + label + '"');
  });

  it("同局保留版本保护，切换身份、席位或局号不复用旧桌", () => {
    const a = audience("d1");
    const frame = { game: "d1", epoch: 1, view: d } as const;
    const key = tableKey(a, frame);
    expect(key).not.toBeNull();
    expect(tableKey(a, { ...frame, view: { ...d, version: 2 } })).toBe(key);
    expect(tableKey(a, null)).toBeNull();
    expect(tableKey({ ...a, gameId: "other" }, frame)).toBeNull();
    expect(tableKey({ ...a, epoch: 2 }, frame)).toBeNull();
    expect(tableKey({ ...a, epoch: 2 }, { ...frame, epoch: 2 })).not.toBe(key);
    expect(tableKey({ ...a, seat: 0 }, frame)).toBeNull();
    const player = {
      ...frame,
      view: { ...d, viewerSeat: 0, self: { seat: 0, hand: [1], choice: null } },
    };
    expect(tableKey(a, player)).toBeNull();
    expect(tableKey({ ...a, seat: 0 }, player)).not.toBeNull();
    expect(tableKey({ ...a, seat: 1 }, player)).toBeNull();
  });

  it("拒绝错发的麻将本人字段、错配变体和观棋操作", async () => {
    const frame: TableFrame = {
      game: "m1",
      epoch: 1,
      view: { ...m, variant: "大众麻将", mine: { hand: { concealed: [1] } } },
    };
    const a = audience("m1");
    const html = await renderToString(createSSRApp(() => h(GameTable, { audience: a, frame })));
    expect(html).not.toContain("<section");
    const wrong = { ...frame, view: { ...m, variant: "四川麻将" } };
    // 模拟未经类型系统的错误载荷。
    expect(tableKey(a, wrong as TableFrame)).toBeNull();
    expect(
      tableKey(audience("x1"), {
        game: "x1",
        epoch: 1,
        view: x,
        allowed: ["resign"],
      }),
    ).toBeNull();
  });
});

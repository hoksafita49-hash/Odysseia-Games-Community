import { xiangqi } from "@odysseia/xiangqi";
import { expect, it } from "vitest";
import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import table from "../src/XiangqiTable.vue";
import { toXView, type XView, x1Frames } from "./state-x1.js";

async function render(view: XView) {
  // 当前固定头没有申请权限公共出口，禁止根据手数自行创建权限。
  return renderToString(createSSRApp(() => h(table, { view, allowed: [] })));
}

function points(html: string) {
  return Array.from(
    html.matchAll(/<button\b[^>]*\baria-label="([a-i][0-9]) ([^"]+)"[^>]*>/g),
    (match) => ({
      label: match[1],
      piece: match[2],
      disabled: /\sdisabled(?:\s|=|>)/.test(match[0]),
    }),
  );
}

function frames() {
  const [opening, black, restored, spectator, next] = x1Frames();
  if (!opening || !black || !restored || !spectator || !next) {
    throw new Error("象棋视觉样例帧不完整");
  }
  return { opening, black, restored, spectator, next };
}

it("真实初盘使用绝对席位，红炮普通落点和隔炮吃马均来自引擎授权", () => {
  const { opening } = frames();
  expect(opening.red).toBe(1);
  expect(opening.seat).toBe(1);
  expect(opening.turn).toBe("red");
  expect(opening.board).toHaveLength(90);
  expect(opening.board.filter(Boolean)).toHaveLength(32);
  expect(opening.board[25]).toStrictEqual({ kind: "C", color: "red" });
  expect(opening.board[70]).toStrictEqual({ kind: "C", color: "black" });
  expect(opening.board[88]).toStrictEqual({ kind: "H", color: "black" });
  expect(opening.clocks).toEqual({ red: 600000, black: 600000 });
  expect(opening.seconds).toBe(600);
  expect(opening.legal).toHaveLength(44);
  expect(opening.legal).toContainEqual({ from: "h2", to: "e2" });
  expect(opening.legal).toContainEqual({ from: "h2", to: "h9" });
  expect(opening.legal).not.toContainEqual({ from: "h2", to: "h7" });
});

it("真实行棋与快照恢复保留双钟，答复期限不替代行棋期限", () => {
  const { black, restored, next } = frames();
  expect(black.seat).toBe(0);
  expect(black.turn).toBe("black");
  expect(black.board[25]).toBeNull();
  expect(black.board[22]).toStrictEqual({ kind: "C", color: "red" });
  expect(black.line).toStrictEqual([{ from: "h2", to: "e2" }]);
  expect(black.clocks).toEqual({ red: 597000, black: 598000 });
  expect(black.seconds).toBe(598);
  expect(black.pending).toStrictEqual({
    id: 3,
    kind: "undo",
    by: "red",
    expires: 19000,
  });
  expect(black.legal).toContainEqual({ from: "h9", to: "g7" });
  expect(restored).toStrictEqual(black);

  expect(next.pending).toBeNull();
  expect(next.turn).toBe("red");
  expect(next.seat).toBe(1);
  expect(next.board[88]).toBeNull();
  expect(next.board[69]).toStrictEqual({ kind: "H", color: "black" });
  expect(next.line).toStrictEqual([
    { from: "h2", to: "e2" },
    { from: "h9", to: "g7" },
  ]);
  expect(next.clocks).toEqual({ red: 596000, black: 602000 });
  expect(next.seconds).toBe(596);
});

it("同刻公开帧只含展示白名单，不泄露待答、棋子身份或审计字段", () => {
  const { restored, spectator } = frames();
  expect(spectator.board).toStrictEqual(restored.board);
  expect(spectator.clocks).toStrictEqual(restored.clocks);
  expect(spectator.line).toStrictEqual(restored.line);
  expect(spectator.seconds).toBe(restored.seconds);
  expect(Object.keys(spectator).sort()).toEqual(
    [
      "gameId",
      "red",
      "turn",
      "check",
      "clocks",
      "seconds",
      "busy",
      "board",
      "line",
      "ruling",
      "result",
      "seats",
    ].sort(),
  );
  for (const piece of spectator.board) {
    if (piece) expect(Object.keys(piece).sort()).toEqual(["color", "kind"]);
  }
  for (const frame of [restored, spectator]) {
    expect(JSON.stringify(frame)).not.toMatch(
      /"(?:log|journal|operation|actionId|seq|target|undoUsed|drawAt|netNumerators|input)":/,
    );
  }
});

it("真实组件按执棋颜色翻面，启用起点与该席获准走法逐一相同", async () => {
  const { opening, restored, spectator } = frames();

  for (const [view, first, last] of [
    [opening, "a9", "i0"],
    [restored, "i0", "a9"],
    [spectator, "a9", "i0"],
  ] as const) {
    const html = await render(view);
    const cells = points(html);
    expect(cells).toHaveLength(90);
    expect(new Set(cells.map((cell) => cell.label)).size).toBe(90);
    expect(cells[0]?.label).toBe(first);
    expect(cells.at(-1)?.label).toBe(last);
    const enabled = cells.filter((cell) => !cell.disabled).map((cell) => cell.label);
    expect(new Set(enabled)).toEqual(new Set(view.legal?.map((move) => move.from) ?? []));

    if (view === opening) {
      expect(cells.find((cell) => cell.label === "h2")?.piece).toBe("炮");
      expect(cells.find((cell) => cell.label === "h9")?.piece).toBe("马");
    } else {
      expect(cells.find((cell) => cell.label === "h2")?.piece).toBe("空位");
      expect(cells.find((cell) => cell.label === "e2")?.piece).toBe("炮");
      expect(html).toContain("<time>09:57</time>");
      expect(html).toContain("<time>09:58</time>");
    }

    if (view === spectator) {
      expect(enabled).toHaveLength(0);
      expect(html).toContain("公开观战");
      expect(html).not.toContain("对方申请悔棋");
      expect(html).not.toContain("同意");
    }
    if (view === restored) {
      expect(html).toContain("对方申请悔棋");
      expect(html).toContain("同意");
    }
  }
});

it("逻辑时间缺失、倒退或已到点均不开放动作，不在展示层裁决超时", () => {
  const s = xiangqi.init(
    { gameId: "visual-x1-time", ruleVersion: "X1", clock: "standard" },
    { now: 1000, random: () => 1 },
  ).state;
  const projection = xiangqi.project(s, 1);
  const before = structuredClone(projection);

  for (const now of [undefined, null, Number.NaN, 999]) {
    const frame = toXView(projection, now);
    expect(frame.seconds).toBeNull();
    expect(frame.busy).toBe(true);
    expect(frame).not.toHaveProperty("legal");
    expect(frame).not.toHaveProperty("pending");
  }

  const last = toXView(projection, 600999);
  expect(last.seconds).toBe(1);
  expect(last.clocks.red).toBe(1);
  expect(last.legal).toEqual(projection.legal);

  const expired = toXView(projection, 601000);
  expect(expired.seconds).toBe(0);
  expect(expired.clocks).toEqual({ red: 0, black: 600000 });
  expect(expired).not.toHaveProperty("legal");
  expect(expired.result).toBeNull();
  expect(projection).toStrictEqual(before);
});

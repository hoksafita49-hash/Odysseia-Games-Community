/// <reference types="node" />
import { expect, it, vi } from "vitest";
import { createSSRApp, effectScope, h, shallowReactive, ssrContextKey } from "vue";
import { renderToString } from "vue/server-renderer";
import type { ChessAction, ChessView } from "../src/table-views.js";
import Chess from "../src/XiangqiTable.vue";

const board: ChessView["board"] = Array.from({ length: 90 }, (_, i) => {
  if (i === 25) return { kind: "C", color: "red" };
  if (i === 70) return { kind: "C", color: "black" };
  if (i === 88) return { kind: "H", color: "black" };
  return null;
});
const sample: ChessView = {
  gameId: "象棋绘制测试",
  busy: false,
  seconds: 57,
  seat: 0,
  red: 0,
  turn: "red",
  check: false,
  board,
  clocks: { red: 600000, black: 598000 },
  line: [],
  result: null,
  legal: [
    { from: "h2", to: "e2" },
    { from: "h2", to: "h9" },
  ],
};

function show(view: ChessView) {
  return renderToString(createSSRApp(() => h(Chess, { view, allowed: ["resign"] })));
}

it("正反面各 90 个点，行棋钟用服务端秒数，静止钟保留余额", async () => {
  const red = await show(sample);
  const black = await show({ ...sample, seat: 1, legal: [] });
  for (const html of [red, black]) {
    expect(html.match(/aria-label="[a-i][0-9] /g)).toHaveLength(90);
    expect(html).toContain("h2 炮");
    expect(html).toContain("h9 马");
    expect(html).toContain("<time>00:57</time>");
    expect(html).toContain("<time>09:58</time>");
    expect(html).not.toContain("记牌器");
  }
  expect(red.indexOf("a9 空位")).toBeLessThan(red.indexOf("i0 空位"));
  expect(black.indexOf("i0 空位")).toBeLessThan(black.indexOf("a9 空位"));
});

it("无终因不推断和棋，区分和棋、作废及将死", async () => {
  for (const [result, title] of [
    [{ winner: null }, "对局结束"],
    [{ winner: null, reason: "agreement" }, "和棋"],
    [{ winner: null, reason: "void" }, "对局作废"],
    [{ winner: 1, reason: "checkmate" }, "将死 · 黑方胜"],
  ] as const) {
    const html = await show({ ...sample, result });
    expect(html).toContain(title);
    expect(html).not.toContain("认输");
  }
});

it("只标授权落点，切旁观再恢复本人帧不能解除未知提交", () => {
  const scope = effectScope();
  const emit = vi.fn();
  const app = createSSRApp({});
  app.provide(ssrContextKey, {});
  const props = shallowReactive({ view: sample, allowed: ["resign"] });
  try {
    const setup: unknown = Reflect.get(Chess, "setup");
    if (typeof setup !== "function") throw new Error("缺少组件 setup");
    const api = app.runWithContext(() =>
      scope.run(() => setup(props, { emit, expose: () => {} })),
    ) as {
      tap(square: string): void;
      target(square: string): boolean;
      submit(action: ChessAction): void;
    };
    api.tap("h2");
    expect(api.target("h7")).toBe(false);
    expect(api.target("e2")).toBe(true);
    expect(api.target("h9")).toBe(true);
    api.tap("h9");
    expect(emit).toHaveBeenLastCalledWith(
      "submit",
      { type: "move", from: "h2", to: "h9" },
      expect.any(Function),
    );
    const { seat, legal, ...publicView } = sample;
    props.view = publicView;
    props.view = { ...publicView, seat: seat ?? 0, legal: legal ?? [] };
    api.submit({ type: "resign" });
    expect(emit).toHaveBeenCalledTimes(2);
    emit.mock.calls[1]?.[2]();
    api.tap("h2");
    expect(api.target("h9")).toBe(true);
    props.view = { ...sample, seats: [{ name: "测试", offline: true }] };
    expect(api.target("h9")).toBe(false);
    api.submit({ type: "resign" });
    expect(emit).toHaveBeenCalledTimes(3);
  } finally {
    scope.stop();
  }
});

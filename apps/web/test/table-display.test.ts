/// <reference types="node" />
import { expect, it, vi } from "vitest";
import { createSSRApp, effectScope, h, shallowReactive, ssrContextKey } from "vue";
import { renderToString } from "vue/server-renderer";
import M from "../src/MahjongTable.vue";
import type { ChessAction, ChessView, MahjongView } from "../src/table-views.js";
import Chess from "../src/XiangqiTable.vue";

const base = { gameId: "sample", seconds: 6, busy: false };
const mj: MahjongView = {
  ...base,
  variant: "大众麻将",
  version: 12,
  actor: null,
  stage: "response",
  mine: null,
  remaining: 79,
  counts: [13, 11, 13, 13],
  river: [{ seat: 0, face: 11 }],
  offer: { source: 1, kind: "rob", face: 2 },
};
function show(view: MahjongView) {
  return renderToString(createSSRApp(() => h(M, { view })));
}
it("观战公开补杠来自响应窗，不能从最后一张河牌取值", async () => {
  const html = await show(mj);
  expect(html).toContain("2 号补杠 3万");
  expect(html).not.toContain("m-hand");
});
it("正式终局允许公开双响，不能在响应期提前显示", async () => {
  const view = { ...mj, result: { winners: [1, 2] } };
  expect(await show(view)).not.toContain("一炮双响");
  expect(await show({ ...view, stage: "end", offer: null, seconds: null })).toContain("一炮双响");
});
it("四川麻将只以公开批次标记已胡，定缺 0 显示缺万", async () => {
  const view = {
    ...mj,
    variant: "四川麻将" as const,
    stage: "turn" as const,
    actor: 1,
    offer: null,
    missing: [0, 2, 2, 2] as const,
    batches: [{ wins: [{ seat: 0 }] }],
  };
  const html = await show(view);
  expect(html).toContain("第 1 批胡");
  expect(html).toContain("缺万");
  expect(html).not.toContain("仅你可见");
});
const x: ChessView = {
  ...base,
  seat: 0,
  board: Array(90).fill(null),
  turn: "black",
  red: 1,
  clocks: { red: 648000, black: 644000 },
  check: false,
  line: [],
  result: null,
};
function chess(view: ChessView) {
  return renderToString(createSSRApp(() => h(Chess, { view, allowed: ["resign"] })));
}
it("裁决待核优先于正秒余量，棋钟暂停且禁动", async () => {
  const v = { ...x, ruling: { type: "review" as const } };
  const html = await chess(v);
  expect(html).toContain("待核");
  expect(html).not.toContain("认输");
});
it("申请独立截止后不再答复，仍可认输", async () => {
  const v = {
    ...x,
    now: 12000,
    pending: { id: 3, kind: "undo" as const, by: "red" as const, expires: 12000 },
  };
  const html = await chess(v);
  expect(html).not.toContain("同意");
  expect(html).toContain("认输");
});

it("同态明确拒绝可再选，迟到拒绝、倒计时和已过期的申请不再发命令", () => {
  const app = createSSRApp({});
  app.provide(ssrContextKey, {});
  const scope = effectScope();
  try {
    const emit = vi.fn();
    const props = shallowReactive({
      view: {
        ...x,
        now: 2000,
        pending: { id: 3, by: "red" as const, kind: "undo" as const, expires: 12000 },
      },
      allowed: ["resign"],
    });
    const setup: unknown = Reflect.get(Chess, "setup");
    if (typeof setup !== "function") throw new Error("缺少组件 setup");
    const api = app.runWithContext(() =>
      scope.run(() => setup(props, { emit, expose: () => {} })),
    ) as { submit(a: ChessAction): void };
    const answer: ChessAction = { type: "reply", requestId: 3, accept: true };
    api.submit(answer);
    props.view = { ...props.view, now: 3000 };
    api.submit(answer);
    expect(emit).toHaveBeenCalledTimes(1);
    const reject = emit.mock.calls[0]?.[2];
    reject();
    api.submit(answer);
    reject();
    api.submit(answer);
    expect(emit).toHaveBeenCalledTimes(2);
    emit.mock.calls[1]?.[2]();
    props.view = { ...props.view, now: 12000 };
    api.submit(answer);
    expect(emit).toHaveBeenCalledTimes(2);
    api.submit({ type: "resign" });
    expect(emit).toHaveBeenCalledTimes(3);
  } finally {
    scope.stop();
  }
});
// SSR 输出的 class 可能同时包含材质类。只匹配独立的 tile 标记，不依赖类顺序。
function tileCount(html: string) {
  return Array.from(html.matchAll(/\sclass="([^"]*)"/g)).filter((match) =>
    match[1]?.split(/\s+/).includes("tile"),
  ).length;
}

it("公开弃牌及明碰能识别实际牌面，已领取的牌不重复显示", async () => {
  const discard = await show({
    ...mj,
    river: [{ seat: 0, face: 2, takenBy: null }],
    offer: { kind: "discard", source: 0, face: 2 },
  });
  expect(tileCount(discard)).toBe(1);
  expect(discard).toContain('aria-label="3万"');
  const claimed = await show({
    ...mj,
    river: [{ seat: 0, face: 2, takenBy: 1 }],
    melds: [[], [{ kind: "pong", faces: [2, 2, 2] }], [], []],
  });
  expect(tileCount(claimed)).toBe(3);
  expect(claimed.match(/aria-label="3万"/g)).toHaveLength(3);
});

it("已领取的河牌不重复展示，暗杠仅公开种类", async () => {
  const html = await show({
    ...mj,
    river: [{ seat: 0, face: 2, takenBy: 1 }],
    melds: [[], [{ kind: "concealedKong" }], [], []],
  });
  expect(html).toContain("暗杠");
  expect(tileCount(html)).toBe(0);
  expect(html).not.toContain('aria-label="3万"');
  expect(html).not.toContain("<title>3万</title>");
});

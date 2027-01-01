import { type Action, projectXiangqiFrame, type State, xiangqi } from "@odysseia/xiangqi";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  type ComputedRef,
  createSSRApp,
  effectScope,
  nextTick,
  type Ref,
  shallowReactive,
  ssrContextKey,
} from "vue";
import type { ChessAction } from "../src/table-views.js";
import Chess from "../src/XiangqiTable.vue";
import { type XView, x1Frames } from "./state-x1.js";

type Move = Extract<ChessAction, { type: "move" }>;
type Point = { label: string; index: number };

interface TableSetup {
  board: ComputedRef<readonly Point[]>;
  from: Ref<string>;
  clock(side: "red" | "black"): string;
  replyTime: ComputedRef<number>;
  origins: ComputedRef<ReadonlySet<string>>;
  target(label: string): boolean;
  tap(label: string): void;
  submit(action: ChessAction): void;
}

function frames() {
  const [opening, black, restored, spectator, next] = x1Frames();
  if (!opening || !black || !restored || !spectator || !next) {
    throw new Error("象棋真实投影序列不完整");
  }
  return { opening, black, restored, spectator, next };
}

// 从实际本人投影取出测试所需着法。样例变化时明确失败，不补造合法着。
function authorized(view: XView, from: string, to: string): Move {
  const move = view.legal?.find((m) => m.from === from && m.to === to);
  if (!move) throw new Error(`当前投影未授权 ${from} → ${to}`);
  return { type: "move", from: move.from, to: move.to };
}

function createTable(initial: XView) {
  const scope = effectScope();
  onTestFinished(() => scope.stop());

  const app = createSSRApp({});
  app.provide(ssrContextKey, {});
  const emit = vi.fn();
  const props = shallowReactive({
    view: initial,
    allowed: [] as const,
  });

  const setup: unknown = Reflect.get(Chess, "setup");
  if (typeof setup !== "function") throw new Error("缺少象棋组件 setup");

  // 整个用例只初始化一次，后续仅替换宿主提供的 view。
  const api = app.runWithContext(() =>
    scope.run(() => setup(props, { emit, expose: () => {} })),
  ) as TableSetup;

  async function replace(view: XView) {
    props.view = view;
    await nextTick();
  }

  function point(position: number): Point {
    const cell = api.board.value[position];
    if (!cell) throw new Error(`缺少棋盘显示位置 ${position}`);
    return cell;
  }

  function expectCleared() {
    expect(api.from.value).toBe("");
    expect(api.board.value.some((p) => api.target(p.label))).toBe(false);
  }

  function expectOrigins(view: XView) {
    if (view.legal === undefined) throw new Error("本人帧缺少合法着");
    expect(api.origins.value).toEqual(new Set(view.legal.map((m) => m.from)));
  }

  function select(position: number, move: Move) {
    const view = props.view;
    if (view.legal === undefined) throw new Error("不能从缺失走法的投影选子");
    const cell = point(position);
    expect(cell.label).toBe(move.from);

    api.tap(cell.label);
    expect(api.from.value).toBe(move.from);
    expect(api.target(move.to)).toBe(true);

    const expected = new Set(view.legal.filter((m) => m.from === move.from).map((m) => m.to));
    const actual = new Set(api.board.value.filter((p) => api.target(p.label)).map((p) => p.label));
    expect(actual).toEqual(expected);
  }

  function play(position: number, move: Move) {
    const destination = point(position);
    expect(destination.label).toBe(move.to);

    emit.mockClear();
    api.tap(destination.label);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith("submit", move, expect.any(Function));
    expectCleared();

    // 未收到新状态或明确拒绝，不可再次提交同一着。
    api.submit(move);
    expect(emit).toHaveBeenCalledTimes(1);
  }

  return { api, emit, replace, point, expectCleared, expectOrigins, select, play };
}

it("同实例红转黑再转红，旧落点清除，同一显示位置按当前席位重新绑定", async () => {
  const { opening, black, next } = frames();
  const table = createTable(opening);
  const { api, emit, point } = table;
  const cannon = authorized(opening, "h2", "e2");
  const blackHorse = authorized(black, "h9", "g7");
  const redHorse = authorized(next, "b0", "c2");

  expect(opening.seat).toBe(opening.red);
  expect(black.seat).not.toBe(black.red);
  expect(next.seat).toBe(next.red);

  table.expectOrigins(opening);
  expect(point(70)).toEqual({ label: "h2", index: 25 });
  expect(point(67)).toEqual({ label: "e2", index: 22 });
  table.select(70, cannon);

  // 红方已走炮，切到黑方真实待答帧，旧选择不能留在新棋盘上。
  emit.mockClear();
  await table.replace(black);
  table.expectCleared();
  table.expectOrigins(black);
  expect(point(70)).toEqual({ label: "b7", index: 64 });
  expect(point(67)).toEqual({ label: "e7", index: 67 });
  expect(point(82)).toEqual({ label: "h9", index: 88 });
  expect(point(65)).toEqual({ label: "g7", index: 69 });

  api.tap(point(67).label);
  api.submit(cannon);
  api.submit({ type: "requestUndo" });
  api.submit({ type: "offerDraw" });
  api.submit({ type: "resign" });
  expect(emit).not.toHaveBeenCalled();

  table.select(82, blackHorse);
  table.play(65, blackHorse);

  // 黑马落子后，同一屏幕起终点在红方视角已对应另一枚马。
  emit.mockClear();
  await table.replace(next);
  table.expectCleared();
  table.expectOrigins(next);
  expect(point(82)).toEqual({ label: "b0", index: 1 });
  expect(point(65)).toEqual({ label: "c2", index: 20 });

  api.submit(blackHorse);
  api.tap(point(65).label);
  expect(emit).not.toHaveBeenCalled();

  table.select(82, redHorse);
  table.play(65, redHorse);
});

it("同实例暂停和观战均清除选点，恢复本人帧后须重新选子并使用当前授权", async () => {
  const { black, restored, spectator } = frames();
  const table = createTable(black);
  const { api, emit, point } = table;
  const horse = authorized(black, "h9", "g7");
  const request = black.pending;
  if (!request) throw new Error("真实待答帧缺少申请");

  const reply: ChessAction = {
    type: "reply",
    requestId: request.id,
    accept: true,
  };

  table.select(82, horse);
  emit.mockClear();

  // 仅模拟宿主暂停交互。保留原投影的合法着，验证组件确实执行忙碌锁。
  await table.replace({ ...black, busy: true });
  table.expectCleared();
  expect(api.origins.value.size).toBe(0);
  api.tap("h9");
  api.tap("g7");
  api.submit(horse);
  api.submit(reply);
  expect(emit).not.toHaveBeenCalled();

  await table.replace(restored);
  table.expectCleared();
  table.expectOrigins(restored);
  expect(point(82)).toEqual({ label: "h9", index: 88 });
  api.tap("g7");
  expect(emit).not.toHaveBeenCalled();

  table.select(82, horse);
  emit.mockClear();

  // 使用引擎真正的公开投影，不能自行删字段模拟旁观者。
  await table.replace(spectator);
  table.expectCleared();
  expect(api.origins.value.size).toBe(0);
  expect(point(82)).toEqual({ label: "b0", index: 1 });
  expect(point(7)).toEqual({ label: "h9", index: 88 });
  api.tap(point(7).label);
  api.tap("g7");
  api.submit(horse);
  api.submit(reply);
  expect(emit).not.toHaveBeenCalled();

  // 恢复同一手数、同一申请的本人快照，不能复活观战前的选点。
  await table.replace(restored);
  table.expectCleared();
  table.expectOrigins(restored);
  expect(point(82)).toEqual({ label: "h9", index: 88 });
  expect(point(65)).toEqual({ label: "g7", index: 69 });
  api.tap(point(65).label);
  api.submit({ type: "requestUndo" });
  api.submit({ type: "offerDraw" });
  api.submit({ type: "resign" });
  expect(emit).not.toHaveBeenCalled();

  const current = authorized(restored, "h9", "g7");
  table.select(82, current);
  table.play(65, current);
});

function blackTurn() {
  const gameId = "黑方选子";
  const context = (now: number) => ({ now, random: () => 1 });
  const start = xiangqi.init({ gameId, ruleVersion: "X1", clock: "standard" }, context(0)).state;
  function red(state: State, action: Action, now: number) {
    const expectedVersion = state.version;
    const step = xiangqi.reduce(
      state,
      { gameId, seat: 1, action, expectedVersion, actionId: String(expectedVersion) },
      context(now),
    );
    if (!step) throw new Error("红方动作被拒绝");
    return step.state;
  }
  function view(state: State, now: number) {
    const frame = projectXiangqiFrame(state, { game: "x1", gameId, seat: 0, epoch: 1 }, now);
    if (!frame) throw new Error("缺少黑方投影");
    return frame.view;
  }
  const moved = red(start, { type: "move", from: "h2", to: "e2" }, 8000);
  const requested = red(moved, { type: "requestUndo" }, 9000);
  const restored = xiangqi.restore(JSON.parse(JSON.stringify(xiangqi.snapshot(requested))));
  const wake = xiangqi.timer(restored);
  if (!wake) throw new Error("缺少待答计时器");
  const expired = xiangqi.timeout(restored, wake, context(wake.deadline));
  if (!expired) throw new Error("申请未到期");
  return {
    before: view(moved, 8000),
    waiting: view(requested, 9000),
    resumed: view(restored, wake.deadline - 1),
    after: view(expired.state, wake.deadline),
  };
}

it("重选黑马后，对方申请悔棋、恢复和答复到期保留仍合法的选点", async () => {
  const { before, waiting, resumed, after } = blackTurn();
  const table = createTable(before);
  const { api, emit } = table;
  const horse = authorized(before, "h9", "g7");
  table.select(70, authorized(before, "b7", "e7"));
  table.select(82, horse);
  expect(api.target("e7")).toBe(false);
  expect(emit.mock.calls.map(([event]) => event)).toEqual(["select", "select"]);
  emit.mockClear();

  const request = waiting.pending;
  if (!request) throw new Error("缺少悔棋申请");
  expect(before.pending).toBeNull();
  expect(resumed.pending).toEqual(request);
  expect(after.pending).toBeNull();
  for (const [view, clock, reply] of [
    [waiting, "09:59", 10],
    [resumed, "09:50", 1],
    [after, "09:49", 0],
  ] as const) {
    await table.replace(view);
    expect(view.line).toEqual([{ from: "h2", to: "e2" }]);
    expect(api.clock("red")).toBe("09:57");
    expect(api.clock("black")).toBe(clock);
    expect(api.replyTime.value).toBe(reply);
    expect(api.from.value).toBe("h9");
    expect(api.target("g7")).toBe(true);
    expect(api.target("e7")).toBe(false);
    expect(authorized(view, "h9", "g7")).toEqual(horse);
  }
  api.submit({ type: "reply", requestId: request.id, accept: true });
  expect(emit).not.toHaveBeenCalled();
  table.play(65, horse);
});

it("同一手撤回走法授权后再恢复，不能自动选回或误提交", async () => {
  const { black, restored } = frames();
  const table = createTable(black);
  table.select(82, authorized(black, "h9", "g7"));
  table.emit.mockClear();
  await table.replace({ ...black, legal: [] });
  table.expectCleared();
  await table.replace(restored);
  table.expectCleared();
  table.api.tap("g7");
  expect(table.emit).not.toHaveBeenCalled();
});

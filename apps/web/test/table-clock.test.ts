import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createRenderer, h, nextTick, type VNode } from "vue";
import GameTable, { type TableFrame } from "../src/GameTable.js";

// 挂载真正的共用宿主，只替换末端绘制，观察传给子桌的投影和提交回调。
vi.mock("../src/DoudizhuTable.vue", () => ({ default: () => null }));
vi.mock("../src/MahjongTable.vue", () => ({ default: () => null }));
vi.mock("../src/XiangqiTable.vue", () => ({ default: () => null }));

const { render } = createRenderer<object, object>({
  createElement: () => ({}),
  createText: () => ({}),
  createComment: () => ({}),
  parentNode: () => null,
  nextSibling: () => null,
  patchProp() {},
  insert() {},
  remove() {},
  setText() {},
  setElementText() {},
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function mount(initial: TableFrame) {
  const root = {};
  const submit = vi.fn();
  let node: VNode;
  function show(frame: TableFrame, blocked = false) {
    const { epoch, game, view } = frame;
    const audience = { epoch, game, gameId: view.gameId, seat: view.viewerSeat ?? null };
    node = h(GameTable, { audience, frame, blocked, onSubmit: submit });
    render(node, root);
  }
  show(initial);
  const child = () => {
    const table = node.component?.subTree;
    if (!table?.props) throw Error("牌桌未挂载");
    return table;
  };
  const view = () => child().props?.view as TableFrame["view"];
  const press = (action: object) => {
    const handler: unknown = child().props?.onSubmit;
    if (typeof handler !== "function") throw Error("缺少提交回调");
    handler(action, vi.fn());
  };
  return { show, child, view, press, submit, stop: () => render(null, root) };
}

const base = { gameId: "隔离", busy: false, seconds: 6, viewerSeat: 0 };
const clock = { version: 2, now: 1000, deadline: 6250 };
function mahjong(game: "m1" | "m2"): TableFrame {
  const view = {
    ...base,
    version: 2,
    stage: "response" as const,
    actor: null,
    remaining: 40,
    counts: [13, 13, 13, 13],
    river: [],
    offer: { kind: "discard" as const, face: 1, source: 3 },
    mine: { hand: { concealed: [5, 6, 7] } },
  };
  return game === "m1"
    ? { game, epoch: 1, clock, view: { ...view, variant: "大众麻将" } }
    : { game, epoch: 1, clock, view: { ...view, variant: "四川麻将" } };
}

it.each([{ winners: [0] }, { winners: [0, 2] }, { winners: [2, 0] }])(
  "川麻胡牌转只读时让原席看到本批，重订不追播 $winners",
  ({ winners }) => {
    const frame = mahjong("m2");
    if (frame.game !== "m2") throw Error();
    const start = { ...frame, view: { ...frame.view, melds: [[], [], [], []], batches: [] } };
    const end: TableFrame = {
      ...start,
      clock: { ...clock, version: 3 },
      view: {
        ...start.view,
        mine: null,
        version: 3,
        actor: 1,
        stage: "turn",
        offer: null,
        batches: [{ kind: "discard", wins: winners.map((seat) => ({ seat })) }],
      },
    };
    const table = mount(start);
    const prior = table.child().key;
    table.show(end);
    expect(table.child().key).not.toBe(prior);
    expect(table.child().props?.entryWin?.seats).toEqual(winners);
    table.press({ gameId: base.gameId, expectedVersion: 3, action: { kind: "self" } });
    expect(table.submit).not.toHaveBeenCalled();
    table.show({ ...end, epoch: 2 });
    expect(table.child().props?.entryWin).toBeFalsy();
    table.stop();
  },
);

const cards: TableFrame = {
  game: "d1",
  epoch: 1,
  clock,
  view: {
    ...base,
    version: 2,
    phase: "double",
    actor: null,
    landlord: 0,
    bottom: [],
    counts: [20, 17, 17],
    table: null,
    multipliers: [],
    self: { seat: 0, hand: [], choice: null },
  },
};

it.each([cards, mahjong("m1"), mahjong("m2")])(
  "$game 同窗重绘和迟帧不加时，到期拒绝提交",
  async (frame) => {
    const table = mount(frame);
    const instance = table.child().component;
    expect(table.view().seconds).toBe(6);
    await vi.advanceTimersByTimeAsync(250);
    expect(table.view().seconds).toBe(5);
    await vi.advanceTimersByTimeAsync(1200);
    table.show(structuredClone(frame));
    expect(table.child().component).toBe(instance);
    expect(table.view().seconds).toBe(4);
    expect(frame.view.seconds).toBe(6);
    expect(table.submit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3800);
    expect(table.view().seconds).toBe(0);
    table.show(structuredClone(frame));
    expect(table.view().seconds).toBe(0);
    table.press({ gameId: base.gameId, expectedVersion: 2, action: {} });
    expect(table.submit).not.toHaveBeenCalled();
    table.stop();
    expect(vi.getTimerCount()).toBe(0);
  },
);

it("无精确时钟的旧帧仍递减，新窗重新采样，退帧不刷新计时", async () => {
  const { clock: _clock, ...legacy } = cards;
  const table = mount(legacy);
  await vi.advanceTimersByTimeAsync(2000);
  table.show(structuredClone(legacy));
  expect(table.view().seconds).toBe(4);
  const next = {
    ...cards,
    clock: { version: 3, now: 6000, deadline: 11000 },
    view: { ...cards.view, version: 3, seconds: 5 },
  };
  table.show(next);
  expect(table.view().seconds).toBe(5);
  await vi.advanceTimersByTimeAsync(1000);
  table.show(cards);
  expect(table.view().seconds).toBe(0);
  table.show(next);
  expect(table.view().seconds).toBe(4);
  table.stop();
  expect(vi.getTimerCount()).toBe(0);
});

it("主线程延迟时提交仍即时复核，暂停无计时器", async () => {
  const table = mount(cards);
  const play = { gameId: base.gameId, expectedVersion: 2, action: { type: "double", yes: true } };
  table.press(play);
  expect(table.submit).toHaveBeenCalledTimes(1);
  const now = vi.spyOn(performance, "now").mockReturnValue(6000);
  table.press(play);
  expect(table.submit).toHaveBeenCalledTimes(1);
  now.mockRestore();
  table.show({ ...cards, clock: { ...clock, deadline: null } });
  await nextTick();
  expect(table.view().seconds).toBeNull();
  expect(vi.getTimerCount()).toBe(0);
  table.press(play);
  expect(table.submit).toHaveBeenCalledTimes(1);
  table.show(cards);
  expect(table.view().seconds).toBeNull();
  table.stop();
});

it("同窗校时只能缩短，过期后旧帧不能重开，停机恢复换代后用新采样", async () => {
  const table = mount(cards);
  const corrected = { ...cards, clock: { ...clock, now: 6000 } };
  table.show(corrected);
  expect(table.view().seconds).toBe(1);
  await vi.advanceTimersByTimeAsync(250);
  table.show(cards);
  expect(table.view().seconds).toBe(0);
  await vi.advanceTimersByTimeAsync(10000);
  table.show({ ...corrected, epoch: 2 });
  expect(table.view().seconds).toBe(1);
  await vi.advanceTimersByTimeAsync(250);
  expect(table.view().seconds).toBe(0);
  table.stop();
});

it("服务时间或公开版不合法时不开放提交，不污染原窗截止", async () => {
  const table = mount(cards);
  await vi.advanceTimersByTimeAsync(1000);
  for (const bad of [{ version: 9 }, { now: -1 }, { deadline: Number.NaN }]) {
    table.show({ ...cards, clock: { ...clock, ...bad } });
    expect(table.view().seconds).toBe(0);
    table.press({ gameId: base.gameId, expectedVersion: 2, action: { type: "double", yes: true } });
  }
  expect(table.submit).not.toHaveBeenCalled();
  table.show(cards);
  expect(table.view().seconds).toBe(5);
  table.stop();
});

const chess = {
  game: "x1",
  epoch: 1,
  clock,
  view: {
    ...base,
    red: 0,
    seat: 0,
    turn: "red",
    check: false,
    clocks: { red: 5250, black: 8000 },
    board: Array(90).fill(null),
    result: null,
    line: [
      { from: "a3", to: "a4" },
      { from: "a6", to: "a5" },
    ],
    now: 1000,
    pending: { kind: "draw", by: "black", id: 7, expires: 2500 },
  },
} satisfies TableFrame;

it("象棋悔棋申请升版后迟到，已归零的行棋主钟不复活", async () => {
  const table = mount({ ...chess, view: { ...chess.view, pending: null } });
  await vi.advanceTimersByTimeAsync(5050);
  const request = {
    ...chess,
    clock: { ...clock, version: 3, now: 6050 },
    view: {
      ...chess.view,
      now: 6050,
      clocks: { red: 200, black: 8000 },
      seconds: 1,
      pending: { kind: "undo", by: "black", id: 3, expires: 16050 },
    },
  } satisfies TableFrame;
  await vi.advanceTimersByTimeAsync(400);
  expect(table.view().seconds).toBe(0);
  table.show(request);
  table.press({ type: "reply", requestId: 3, accept: true });
  table.press({ type: "resign" });
  expect.soft(table.submit).not.toHaveBeenCalled();
  expect.soft(table.view()).toMatchObject({ seconds: 0, now: 6450 });
  expect.soft(vi.getTimerCount()).toBe(0);
  table.show({ ...request, epoch: 2 });
  expect(table.view().seconds).toBe(1);
  table.press({ type: "reply", requestId: 3, accept: false });
  expect(table.submit).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(200);
  expect(table.view().seconds).toBe(0);
  table.stop();
});

it("象棋主钟尚未归零时，申请和拒绝连续升版也不能展期", async () => {
  const table = mount({ ...chess, view: { ...chess.view, pending: null } });
  await vi.advanceTimersByTimeAsync(4600);
  table.show({
    ...chess,
    clock: { ...clock, version: 3, now: 5100 },
    view: {
      ...chess.view,
      now: 5100,
      clocks: { red: 1150, black: 8000 },
      seconds: 2,
      pending: { kind: "undo", by: "black", id: 3, expires: 15100 },
    },
  });
  expect(table.view()).toMatchObject({ seconds: 1, now: 5600 });
  table.press({ type: "reply", requestId: 3, accept: false });
  expect(table.submit).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(600);
  table.show({
    ...chess,
    clock: { ...clock, version: 4, now: 5800 },
    view: {
      ...chess.view,
      now: 5800,
      clocks: { red: 450, black: 8000 },
      seconds: 1,
      pending: null,
    },
  });
  expect(table.view()).toMatchObject({ seconds: 1, now: 6200 });
  await vi.advanceTimersByTimeAsync(50);
  expect(table.view().seconds).toBe(0);
  table.press({ type: "resign" });
  expect(table.submit).toHaveBeenCalledTimes(1);
  table.stop();
});

it("象棋换方即使主钟截止数值相同，也使用新行棋方的采样", async () => {
  const table = mount({
    ...chess,
    view: { ...chess.view, clocks: { red: 5250, black: 250 }, pending: null },
  });
  await vi.advanceTimersByTimeAsync(5250);
  expect(table.view().seconds).toBe(0);
  table.show({
    ...chess,
    clock: { ...clock, version: 3, now: 6000 },
    view: {
      ...chess.view,
      turn: "black",
      line: [...chess.view.line, { from: "c3", to: "c4" }],
      now: 6000,
      clocks: { red: 250, black: 250 },
      seconds: 1,
      pending: null,
    },
  });
  expect(table.view().seconds).toBe(1);
  table.press({ type: "resign" });
  expect(table.submit).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(250);
  expect(table.view().seconds).toBe(0);
  table.stop();
});

it("象棋答复到期只关闭答复，主钟继续，另一方余时不变", async () => {
  const { clock: _clock, ...legacy } = chess;
  for (const frame of [chess, legacy]) {
    const table = mount(frame);
    await vi.advanceTimersByTimeAsync(1500);
    expect(table.view()).toMatchObject({ now: 2500, seconds: 4, clocks: { black: 8000 } });
    table.show(structuredClone(frame));
    expect(table.view()).toMatchObject({ now: 2500, seconds: 4 });
    table.press({ type: "reply", requestId: 7, accept: true });
    expect(table.submit).not.toHaveBeenCalled();
    table.press({ type: "resign" });
    expect(table.submit).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3750);
    table.press({ type: "resign" });
    expect(table.view().seconds).toBe(0);
    expect(table.submit).toHaveBeenCalledTimes(1);
    table.stop();
    expect(vi.getTimerCount()).toBe(0);
  }
});

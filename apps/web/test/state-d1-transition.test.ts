import {
  type Action,
  doudizhuEngine as engine,
  doudizhuFreeRoom as room,
} from "@odysseia/doudizhu";
import { expect, it, onTestFinished, vi } from "vitest";
import { createSSRApp, effectScope, type Ref, shallowReactive, ssrContextKey } from "vue";
import { renderToString } from "vue/server-renderer";
import DoudizhuTable from "../src/DoudizhuTable.vue";
import { countUnplayed } from "../src/doudizhu-v2-count.js";
import PokerCounter from "../src/PokerCounter.vue";
import type { DView } from "../src/table-views.js";
import { motionKey, useTableCounter } from "../src/table-visual.js";
import { d1Frames, d1SpectatorFrames } from "./state-d1.js";

interface TableApi {
  current: Ref<boolean>;
  revealing: Ref<boolean>;
  moving: Ref<boolean>;
  effect: Ref<DView["effect"] | "straight" | "pairs">;
  pairSteps: Ref<number[] | undefined>;
  stopMotion(): void;
  finishReveal(event: {
    currentTarget: { lastElementChild: object };
    target: object;
    pseudoElement: string;
  }): void;
  active: Ref<boolean>;
  hand: Ref<number[]>;
  chosen: Ref<number[]>;
  status: Ref<string>;
  key(event: { detail: number }, index: number): void;
  send(yes: boolean): void;
}

interface CounterApi {
  record: Ref<string | number[]>;
}

function frame(frames: readonly DView[], index: number): DView {
  const view = frames[index];
  if (!view) throw new Error(`缺少斗地主真实轨迹第 ${index} 帧`);
  return view;
}

function mountTable(initial: DView) {
  const props = shallowReactive({
    view: structuredClone(initial),
    onSelect: undefined,
    onSubmit: undefined,
  });
  const app = createSSRApp({});
  app.provide(ssrContextKey, {});
  const scope = effectScope();
  onTestFinished(() => scope.stop());
  const emit = vi.fn();

  // 沿用已有组件测试的 setup 入口，只初始化一次，不重新挂载牌桌。
  function setup<T>(component: object): T {
    const fn = Reflect.get(component, "setup");
    if (typeof fn !== "function") throw new TypeError("组件缺少 setup");
    return app.runWithContext(() =>
      scope.run<unknown>(() => fn(props, { attrs: {}, slots: {}, emit, expose: () => {} })),
    ) as T;
  }

  const table = setup<TableApi>(DoudizhuTable);
  const panel = setup<CounterApi>(PokerCounter);

  // 按 DoudizhuTable 当前绑定连接真实共享记牌器，不增加身份或偏好字段。
  const tools = scope.run(() =>
    useTableCounter({
      game: "D1",
      get gameId() {
        return props.view.gameId;
      },
      get player() {
        return !!props.view.self;
      },
      get seat() {
        return props.view.self?.seat;
      },
      get preferenceKey() {
        return props.view.preferenceKey;
      },
      get urgent() {
        const seconds = props.view.seconds;
        return table.active.value && seconds !== null && seconds <= 5;
      },
    }),
  );
  if (!tools) throw new Error("记牌器未初始化");

  function replace(view: DView, expectedCurrent = true) {
    // 观战帧省略的本人字段不能从上一帧继承。
    props.view = structuredClone(view);
    expect(table.current.value).toBe(expectedCurrent);
    return props.view;
  }

  function select(card: number) {
    expect(table.active.value).toBe(true);
    const index = table.hand.value.indexOf(card);
    if (index < 0) throw new Error("待选实体不在当前获准手牌中");
    table.key({ detail: 0 }, index);
    expect(table.chosen.value).toEqual([card]);
  }

  function numbers() {
    expect(tools?.available.value).toBe(true);
    expect(tools?.enabled.value).toBe(true);
    expect(tools?.expanded.value).toBe(true);
    const actual = panel.record.value;
    if (typeof actual === "string") throw new Error(`记牌器未就绪，${actual}`);
    expect(actual).toEqual(countUnplayed(props.view));
    return [...actual];
  }

  return {
    table,
    tools,
    panel,
    replace,
    select,
    numbers,
    submissions: () => emit.mock.calls.filter(([event]) => event === "submit"),
  };
}

it("D1 同实例从真实发牌到清桌，跨版清选、观战撤权、回席按当前投影重建", () => {
  const own = d1Frames();
  const spectators = d1SpectatorFrames();
  const { table, tools, panel, replace, select, numbers, submissions } = mountTable(frame(own, 0));

  function observe(index: number) {
    const before = submissions().length;
    const view = replace(frame(spectators, index));

    expect(view.self).toBeNull();
    expect(view).not.toHaveProperty("viewerSeat");
    expect(table.status.value).toBe("公开观战");
    expect(table.active.value).toBe(false);
    expect(table.hand.value).toEqual([]);
    expect(table.chosen.value).toEqual([]);
    expect(tools.available.value).toBe(false);
    expect(tools.enabled.value).toBe(false);
    expect(tools.expanded.value).toBe(false);
    expect(panel.record.value).toBe("非本人视角");
    expect(countUnplayed(view)).toBeNull();

    // 观战期间即使调用原有入口，也不能开启个人工具或提交动作。
    tools.toggle();
    tools.fold();
    table.key({ detail: 0 }, 0);
    table.send(false);
    table.send(true);
    expect(tools.enabled.value).toBe(false);
    expect(tools.expanded.value).toBe(false);
    expect(table.chosen.value).toEqual([]);
    expect(submissions()).toHaveLength(before);
  }

  function returnToSeat(index: number) {
    const view = replace(frame(own, index));
    if (!view.self) throw new Error("返回本人席位时缺少本人投影");

    expect(table.hand.value).toEqual([...view.self.hand].sort((a, b) => b - a));
    expect(table.chosen.value).toEqual([]);
    expect(tools.available.value).toBe(true);

    // 真实轨迹没有偏好命名空间，不能臆造持久化开关。
    expect(view.preferenceKey).toBeUndefined();
    expect(tools.enabled.value).toBe(false);
    expect(tools.expanded.value).toBe(false);
    tools.toggle();
  }

  expect(table.hand.value).toHaveLength(17);
  expect(tools.enabled.value).toBe(false);
  expect(tools.expanded.value).toBe(false);

  // 连续替换真实叫抢帧，底牌尚未归属时不能生成精确计数。
  tools.toggle();
  for (const index of [0, 1, 2, 3]) {
    replace(frame(own, index));
    expect(panel.record.value).toBe("等待定地主");
    expect(table.chosen.value).toEqual([]);
  }

  replace(frame(own, 4));
  expect(table.hand.value).toHaveLength(20);
  const baseline = numbers();
  expect(baseline.reduce((a, b) => a + b, 0)).toBe(34);

  replace(frame(own, 5));
  expect(table.status.value).toBe("已锁定，等待统一揭晓");
  expect(table.active.value).toBe(false);
  expect(numbers()).toEqual(baseline);

  replace(frame(own, 6));
  expect(table.active.value).toBe(true);

  // 选中小王，但下一真实投影确认打出大王。
  // 小王仍在本人手中，可独立验证清选并非仅移除已打出的实体。
  select(52);
  expect(numbers()).toEqual(baseline);
  expect(submissions()).toHaveLength(0);

  const played = replace(frame(own, 7));
  expect(played.table).toEqual({ seat: 0, cards: [53] });
  expect(table.hand.value).toContain(52);
  expect(table.hand.value).not.toContain(53);
  expect(table.chosen.value).toEqual([]);
  expect(numbers()).toEqual(baseline);

  replace(frame(own, 8));
  expect(table.active.value).toBe(false);
  expect(numbers()).toEqual(baseline);

  const cleared = replace(frame(own, 9));
  expect(cleared.table).toBeNull();
  expect(cleared.played).toEqual([53]);
  expect(table.active.value).toBe(true);
  expect(table.chosen.value).toEqual([]);
  expect(numbers()).toEqual(baseline);

  // 同版 JSON 恢复投影不重复扣减。
  const restored = replace(frame(own, 10));
  expect(restored.version).toBe(cleared.version);
  expect(numbers()).toEqual(baseline);

  // 相同版号切观战，原有选择和已展开工具必须一并撤去。
  select(0);
  observe(10);
  returnToSeat(10);
  expect(table.active.value).toBe(true);
  expect(numbers()).toEqual(baseline);
  expect(submissions()).toHaveLength(0);

  // 本人重新选择并提交，意图与真实轨迹的下一手一致。
  select(0);
  table.send(true);
  expect(submissions()).toHaveLength(1);
  expect(submissions()[0]?.[1]).toEqual({
    gameId: restored.gameId,
    expectedVersion: restored.version,
    action: { type: "play", cards: [0] },
  });
  expect(table.active.value).toBe(false);

  const mine = replace(frame(own, 11));
  expect(mine.played).toEqual([53, 0]);
  expect(table.chosen.value).toEqual([]);
  expect(numbers()).toEqual(baseline);

  // 观战期间对手跟出 4。回席必须使用新的累计，不沿用离席前数值。
  observe(11);
  observe(12);
  returnToSeat(12);
  const expected = [...baseline];
  expect(expected[13]).toBe(3);
  expected[13] = 2;
  expect(numbers()).toEqual(expected);
  expect(numbers().reduce((a, b) => a + b, 0)).toBe(33);

  const pass = replace(frame(own, 13));
  expect(pass.table).toEqual({ seat: 1, cards: [4] });
  expect(table.active.value).toBe(true);
  table.send(false);
  expect(submissions()).toHaveLength(2);
  expect(submissions()[1]?.[1]).toEqual({
    gameId: pass.gameId,
    expectedVersion: pass.version,
    action: { type: "pass" },
  });

  const final = replace(frame(own, 14));
  expect(final.table).toBeNull();
  expect(final.played).toEqual([53, 0, 4]);
  expect(table.chosen.value).toEqual([]);
  expect(table.active.value).toBe(false);
  expect(numbers()).toEqual(expected);

  // 重收最终公开版本，计数和提交次数都保持不变。
  replace(frame(own, 14));
  expect(numbers()).toEqual(expected);
  expect(submissions()).toHaveLength(2);
});

function motionPage({ hidden = false, system = false, local = false } = {}) {
  vi.stubGlobal("document", { hidden });
  vi.stubGlobal("window", { matchMedia: () => ({ matches: system }) });
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => (key === motionKey && local ? "1" : null),
  });
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
}

it("D1 地主确定才依次亮底，暗选同版和重收不重播、不提交", () => {
  const frames = d1Frames();
  const { table, replace, submissions } = mountTable(frame(frames, 0));
  motionPage();
  for (const index of [1, 2, 3]) {
    expect(replace(frame(frames, index)).bottom).toBeNull();
    expect(table.revealing.value).toBe(false);
  }
  const shown = replace(frame(frames, 4));
  expect(shown.phase).toBe("double");
  expect(shown.bottom).toHaveLength(3);
  expect(table.revealing.value).toBe(true);
  expect(table.active.value).toBe(true);
  const locked = replace(frame(frames, 5));
  expect(locked.self?.choice).toBe(false);
  expect(table.revealing.value).toBe(true);
  const last = {};
  const row = { lastElementChild: last };
  table.finishReveal({ currentTarget: row, target: {}, pseudoElement: "" });
  table.finishReveal({ currentTarget: row, target: last, pseudoElement: "::after" });
  expect(table.revealing.value).toBe(true);
  table.finishReveal({ currentTarget: row, target: last, pseudoElement: "" });
  expect(table.revealing.value).toBe(false);
  replace(locked);
  expect(table.revealing.value).toBe(false);
  replace(frame(frames, 6));
  expect(table.revealing.value).toBe(false);
  expect(submissions()).toHaveLength(0);
});

it("D1 免费房两次无人叫重发仍盖底，第三副强制定地主只翻一次", () => {
  const gameId = "00000000-0000-4000-8000-000000000007";
  const random = () => 0;
  let state = room.init({ gameId, turnMs: 20000, seats: [0, 1, 2] }, { now: 0, random }).state;
  const { table, replace, submissions } = mountTable(room.project(state, 0, 0));
  motionPage();
  let now = 0;
  for (let n = 1; n <= 9; n++) {
    const timer = engine.timer(state);
    if (!timer) throw new Error("免费房叫地主时钟缺失");
    now = timer.deadline;
    const next = engine.timeout(state, timer, { now, random });
    if (!next) throw new Error("免费房叫地主超时未受理");
    state = next.state;
    const view = replace(room.project(state, 0, now));
    expect(view.phase).toBe(n < 9 ? "call" : "double");
    expect(table.revealing.value).toBe(n === 9);
    if (n < 9) expect(view.bottom).toBeNull();
  }
  table.stopMotion();
  const restored = room.restore(gameId, engine.snapshot(state));
  replace(room.project(restored, 0, now));
  expect(table.revealing.value).toBe(false);
  expect(submissions()).toHaveLength(0);
});

it("D1 公共观战连续帧可以亮底，首帧、补帧、切席、无效底牌都不播", () => {
  const own = d1Frames();
  const publicFrames = d1SpectatorFrames();
  const before = frame(own, 3);
  const shown = frame(own, 4);
  const observer = mountTable(frame(publicFrames, 3));
  const cases: [DView, DView][] = [
    [shown, shown],
    [frame(own, 2), shown],
    [before, { ...shown, gameId: "another" }],
    [before, frame(publicFrames, 4)],
    [before, { ...shown, preferenceKey: "another" }],
    [before, { ...shown, landlord: null }],
    [before, { ...shown, bottom: null }],
    [before, { ...shown, bottom: [0, 0, 1] }],
    [before, { ...shown, bottom: [0, 1, 54] }],
  ];
  const samples = cases.map(([from, to]) => ({ ...mountTable(from), to }));
  motionPage();
  observer.replace(frame(publicFrames, 4));
  expect(observer.table.revealing.value).toBe(true);
  expect(observer.table.hand.value).toEqual([]);
  for (const [i, sample] of samples.entries()) {
    sample.replace(sample.to);
    expect(sample.table.revealing.value, `跳过样本 ${i + 1}`).toBe(false);
  }
});

it.each([{ hidden: true }, { system: true }, { local: true }])(
  "D1 隐藏或减动时直接显示公开底牌，恢复不补播 %o",
  (mode) => {
    const frames = d1Frames();
    const { table, replace } = mountTable(frame(frames, 3));
    motionPage(mode);
    const shown = replace(frame(frames, 4));
    expect(table.revealing.value).toBe(false);
    expect(table.active.value).toBe(true);
    vi.unstubAllGlobals();
    motionPage();
    replace(shown);
    expect(table.revealing.value).toBe(false);
  },
);

// 用正式命令进入首出，只将本席或观战投影交给组件。
function openPlay(viewer: number | null, random: (n: number) => number) {
  const roomId = "00000000-0000-4000-8000-000000000001";
  const gameId = "00000000-0000-4000-8000-000000000002";
  let now = 0;
  let state = room.init({ gameId, turnMs: 20000, seats: [0, 1, 2] }, { now, random }).state;
  const view = (): DView => room.project(state, viewer, now);
  function act(seat: number, action: Action) {
    now += 1000;
    const expectedVersion = view().version;
    const actionId = `00000000-0000-4000-8000-${String(now).padStart(12, "0")}`;
    const command = { type: "act", roomId, actionId, gameId, expectedVersion, action };
    const next = room.reduce(state, roomId, seat, command, { now, random });
    if (!next) throw new Error(`免费房第 ${expectedVersion} 版动作未受理`);
    state = next.state;
  }
  act(0, { type: "call", yes: true });
  act(1, { type: "rob", yes: false });
  act(2, { type: "rob", yes: false });
  const timer = engine.timer(state);
  if (!timer) throw new Error("免费房加倍时钟缺失");
  now = timer.deadline;
  const next = engine.timeout(state, timer, { now, random });
  if (!next) throw new Error("免费房加倍截止未受理");
  state = next.state;
  return {
    view,
    act,
    kind: () => engine.project(state, null).table?.pattern.kind,
    restore() {
      state = room.restore(gameId, engine.snapshot(state));
      return view();
    },
  };
}

it("真实过牌重建后，不要跟随座位，保留有效牌组，两过同时清除", async () => {
  const render = (view: DView) => renderToString(createSSRApp(DoudizhuTable, { view }));
  for (const [viewer, side] of [
    [0, "right"],
    [1, "near"],
    [2, "left"],
    [null, "right"],
  ] as const) {
    const game = openPlay(viewer, () => 0);
    game.act(0, { type: "play", cards: [0] });
    game.act(1, { type: "pass" });
    const html = await render(game.restore());
    const marked = [...html.matchAll(/<article class="dv-seat (\w+)[^"]*">([\s\S]*?)<\/article>/g)]
      .filter((match) => match[2]?.includes(">不要<"))
      .map((match) => match[1]);
    expect(marked).toEqual([side]);
    expect(html.includes('aria-label="1 号出牌 · 3"')).toBe(true);
    expect(html.includes(">不加倍<")).toBe(true);
    game.act(2, { type: "pass" });
    const cleared = await render(game.restore());
    expect(cleared.includes(">不要<")).toBe(false);
    expect(cleared.includes("dv-trick")).toBe(false);
  }
});

// 固定抽取让双王都在农民席，既不在明底也不在首出中。
function rocketRound(viewer: number | null, cards = [53, 52]) {
  const { view, act, kind, restore } = openPlay(viewer, (n) => (n === 53 || n === 50 ? n - 1 : 0));
  const start = view();
  act(0, { type: "play", cards: [0] });
  const single = view();
  act(1, { type: "play", cards });
  expect(kind()).toBe("rocket");
  const pair = view();
  const restored = restore();
  act(2, { type: "pass" });
  const passed = view();
  act(0, { type: "pass" });
  return { start, single, pair, restored, passed, cleared: view() };
}

it.each([0, 1, 2, null])("D1 免费房王炸仅在双王公开的相邻版播放一次，视角 %s", (seat) => {
  const { start, single, pair, restored, passed, cleared } = rocketRound(seat);
  expect(pair.effect).toBeUndefined();
  expect(pair.played).toEqual([0, 53, 52]);
  expect(pair.table).toEqual({ seat: 1, cards: [53, 52] });
  const { table, replace, submissions } = mountTable(start);
  motionPage();
  replace(single);
  expect(table.effect.value).toBeUndefined();
  replace(pair);
  expect(table.effect.value).toBe("rocket");
  if (seat === null) expect(table.hand.value).toHaveLength(0);
  expect(table.active.value).toBe(seat === 2);
  replace({ ...pair, seconds: 19 });
  expect(table.effect.value).toBe("rocket");
  table.stopMotion();
  replace(single, false);
  expect(table.hand.value).toHaveLength(0);
  expect(passed.table).toEqual(pair.table);
  expect(cleared.table).toBeNull();
  for (const frame of [pair, restored, passed, cleared]) {
    replace(frame);
    expect(table.effect.value).toBeUndefined();
  }
  expect(submissions()).toHaveLength(0);
});

it("D1 选中双王、提交和待确认时静止，反序双王获准才播", () => {
  const { single, pair } = rocketRound(1, [52, 53]);
  const { table, replace, select, submissions } = mountTable(single);
  motionPage();
  select(52);
  table.key({ detail: 0 }, table.hand.value.indexOf(53));
  expect(table.chosen.value).toHaveLength(2);
  expect(table.effect.value).toBeUndefined();
  table.send(true);
  replace({ ...single, busy: true });
  expect(table.effect.value).toBeUndefined();
  expect(submissions()[0]?.[1]).toEqual({
    gameId: single.gameId,
    expectedVersion: single.version,
    action: { type: "play", cards: [52, 53] },
  });
  replace(pair);
  expect(table.effect.value).toBe("rocket");
  expect(table.chosen.value).toHaveLength(0);
  expect(submissions()).toHaveLength(1);
});

it("D1 首帧、补帧、换席、单王和公开累计矛盾不触发王炸，旧提示不能重播", () => {
  const { start, single, pair, passed } = rocketRound(null);
  const { pair: mine } = rocketRound(1);
  const lone = d1SpectatorFrames();
  const missing = { ...pair };
  delete missing.played;
  const cases: [DView, DView][] = [
    [pair, pair],
    [start, pair],
    [single, mine],
    [single, { ...pair, gameId: "another" }],
    [single, { ...pair, preferenceKey: "another" }],
    [single, missing],
    [single, { ...pair, played: [0, 52] }],
    [single, { ...pair, played: [1, 53, 52] }],
    [single, { ...pair, table: { seat: 0, cards: [53, 52] } }],
    [pair, { ...passed, effect: "rocket" }],
    [frame(lone, 6), frame(lone, 7)],
  ];
  const samples = cases.map(([from, to]) => ({ ...mountTable(from), to }));
  motionPage();
  for (const [i, sample] of samples.entries()) {
    sample.replace(sample.to);
    expect(sample.table.effect.value, `跳过样本 ${i + 1}`).toBeUndefined();
    expect(sample.submissions()).toHaveLength(0);
  }
});

it.each([{ hidden: true }, { system: true }, { local: true }])(
  "D1 隐藏或减动直接显示公开王炸，恢复不补播 %o",
  (mode) => {
    const { single, pair } = rocketRound(2);
    const { table, replace } = mountTable(single);
    motionPage(mode);
    replace(pair);
    expect(table.effect.value).toBeUndefined();
    expect(table.active.value).toBe(true);
    vi.unstubAllGlobals();
    motionPage();
    replace(pair);
    expect(table.effect.value).toBeUndefined();
  },
);

// 地主前十二次取剩余牌中倒数第三张，依次取得四张 2、四张 A、四张 K。
const quadDraw = (n: number) => (n >= 21 && n % 3 === 0 ? n - 3 : 0);
const quad = [50, 48, 51, 49];

it.each([0, 1, 2, null])(
  "D1 单独四张同点落桌才播炸弹，计数、时钟及过牌不受影响，视角 %s",
  (viewer) => {
    const { view, act, kind, restore } = openPlay(viewer, quadDraw);
    const start = view();
    const { table, replace, submissions } = mountTable(start);
    motionPage();
    act(0, { type: "play", cards: quad });
    expect(kind()).toBe("bomb");
    const hit = replace(view());
    expect(hit.effect).toBeUndefined();
    expect(table.effect.value).toBe("bomb");
    expect(hit.seconds).toBe(20);
    expect(table.active.value).toBe(viewer === 1);
    if (viewer === null) {
      expect(table.hand.value).toHaveLength(0);
      expect(countUnplayed(hit)).toBeNull();
    } else {
      expect(countUnplayed(hit)?.[2]).toBe(0);
      expect(countUnplayed(hit)?.reduce((a, b) => a + b, 0)).toBe(viewer === 0 ? 34 : 33);
    }
    replace({ ...hit, seconds: 19 });
    expect(table.effect.value).toBe("bomb");
    table.stopMotion();
    replace(start, false);
    replace(restore());
    expect(table.effect.value).toBeUndefined();
    for (const seat of [1, 2]) {
      act(seat, { type: "pass" });
      const pass = replace(view());
      expect(pass.table).toEqual(seat === 1 ? hit.table : null);
      expect(table.effect.value).toBeUndefined();
    }
    expect(submissions()).toHaveLength(0);
  },
);

it.each([
  { kind: "tripleSingle", cards: [48, 49, 50, 47] },
  { kind: "fourSingles", cards: [...quad, 46, 42] },
  { kind: "fourPairs", cards: [...quad, 46, 47, 42, 43] },
])("D1 正式 $kind 含带牌，即使残留炸弹提示也不引爆", ({ kind, cards }) => {
  const game = openPlay(null, quadDraw);
  const { table, replace } = mountTable(game.view());
  motionPage();
  game.act(0, { type: "play", cards });
  expect(game.kind()).toBe(kind);
  replace({ ...game.view(), effect: "bomb" });
  expect(table.effect.value).toBeUndefined();
});

it("D1 大炸压小炸各播一次，留桌过牌、回执和减动切回都不复播", () => {
  const game = openPlay(2, (n) => {
    // 前四轮按席分别抽 8、2、剩余最小牌。
    const round = (54 - n) / 3;
    if (Number.isInteger(round) && round < 4) return 23 - 2 * round;
    return n >= 44 && n % 3 === 2 ? n - 3 : 0;
  });
  const start = game.view();
  game.act(0, { type: "play", cards: [20, 23, 21, 22] });
  expect(game.kind()).toBe("bomb");
  const first = game.view();
  game.act(1, { type: "play", cards: quad });
  expect(game.kind()).toBe("bomb");
  const second = game.view();
  const { table, replace } = mountTable(start);
  const media = Object.assign(new EventTarget(), { matches: false });
  const remove = vi.spyOn(media, "removeEventListener");
  motionPage();
  vi.stubGlobal("window", { matchMedia: () => media });
  replace(first);
  expect(table.effect.value).toBe("bomb");
  table.stopMotion();
  replace(second);
  expect(table.effect.value).toBe("bomb");
  expect(table.active.value).toBe(true);
  media.matches = true;
  media.dispatchEvent(Object.assign(new Event("change"), { matches: true }));
  expect(table.effect.value).toBeUndefined();
  expect(remove).toHaveBeenCalledTimes(2);
  media.matches = false;
  media.dispatchEvent(Object.assign(new Event("change"), { matches: false }));
  replace(second);
  game.act(2, { type: "pass" });
  replace({ ...game.view(), effect: "bomb" });
  expect(table.effect.value).toBeUndefined();
});

it("D1 炸弹不从首帧、切席、跳版、残缺累计或重复实体推断", () => {
  const game = openPlay(null, quadDraw);
  const start = game.view();
  game.act(0, { type: "play", cards: quad });
  const hit = game.view();
  const missing = { ...hit };
  delete missing.played;
  const repeated = [50, 50, 51, 49];
  const samples: [DView, DView][] = [
    [hit, hit],
    [openPlay(0, quadDraw).view(), hit],
    [start, { ...hit, version: hit.version + 1 }],
    [start, missing],
    [start, { ...hit, played: quad.slice(0, 3) }],
    [start, { ...hit, played: repeated, table: { seat: 0, cards: repeated } }],
    [start, { ...hit, table: { seat: 1, cards: quad } }],
  ];
  const checks = samples.map(([from, to]) => ({ ...mountTable(from), to }));
  motionPage();
  for (const sample of checks) {
    sample.replace(sample.to);
    expect(sample.table.effect.value).toBeUndefined();
  }
});

it.each([{ hidden: true }, { system: true }, { local: true }])(
  "D1 隐藏或减动时炸弹直接落桌，恢复不补播 %o",
  (mode) => {
    const game = openPlay(1, quadDraw);
    const { table, replace } = mountTable(game.view());
    motionPage(mode);
    game.act(0, { type: "play", cards: quad });
    replace(game.view());
    expect(table.effect.value).toBeUndefined();
    expect(table.active.value).toBe(true);
    vi.unstubAllGlobals();
    motionPage();
    replace(game.view());
    expect(table.effect.value).toBeUndefined();
  },
);

// 每次从剩余实体里取第一张。首席与下家能各出一手五张顺子。
const low = [18, 12, 9, 6, 0];
const high = [4, 10, 13, 16, 22];

it.each([0, 1, 2, null])("D1 两手顺子相压，按落桌顺序各播一次，视角 %s", (viewer) => {
  const game = openPlay(viewer, () => 0);
  const first = game.view();
  const { table, replace, submissions } = mountTable(first);
  motionPage();
  for (const [seat, cards] of [low, high].entries()) {
    game.act(seat, { type: "play", cards });
    expect(game.kind()).toBe("straight");
    const hit = replace(game.view());
    expect(hit.effect).toBeUndefined();
    expect(hit.table).toEqual({ seat, cards });
    expect(table.effect.value).toBe("straight");
    expect(table.active.value).toBe(viewer === seat + 1);
    if (viewer === null) expect(table.hand.value).toHaveLength(0);
    replace({ ...hit, seconds: 19 });
    expect(table.effect.value).toBe("straight");
    table.stopMotion();
    replace(first, false);
    replace(game.restore());
    expect(table.effect.value).toBeUndefined();
  }
  for (const seat of [2, 0]) {
    game.act(seat, { type: "pass" });
    const view = replace(game.view());
    expect(view.table).toEqual(seat === 2 ? { seat: 1, cards: high } : null);
    expect(table.effect.value).toBeUndefined();
  }
  expect(submissions()).toHaveLength(0);
});

it("D1 十二张顺子不靠手牌猜测，确认前不播，减动后不补播", () => {
  const game = openPlay(0, () => 0);
  const start = game.view();
  const { table, replace, submissions } = mountTable(start);
  const media = Object.assign(new EventTarget(), { matches: false });
  const remove = vi.spyOn(media, "removeEventListener");
  motionPage();
  vi.stubGlobal("window", { matchMedia: () => media });
  const cards = [0, 45, 6, 9, 12, 18, 21, 24, 30, 33, 36, 42];
  for (const card of cards) table.key({ detail: 0 }, table.hand.value.indexOf(card));
  table.send(true);
  replace({ ...start, busy: true });
  expect(table.effect.value).toBeUndefined();
  expect(submissions()[0]?.[1].action).toEqual({ type: "play", cards });
  game.act(0, { type: "play", cards });
  expect(game.kind()).toBe("straight");
  replace(game.view());
  expect(table.effect.value).toBe("straight");
  media.dispatchEvent(Object.assign(new Event("change"), { matches: true }));
  expect(table.effect.value).toBeUndefined();
  expect(remove).toHaveBeenCalledOnce();
  media.dispatchEvent(Object.assign(new Event("change"), { matches: false }));
  replace(game.restore());
  expect(table.effect.value).toBeUndefined();
  expect(submissions()).toHaveLength(1);
});

it("D1 顺子只认同一受众相邻整手，重复点数、断档、2、王和矛盾累计静默", () => {
  const game = openPlay(null, () => 0);
  const start = game.view();
  game.act(0, { type: "play", cards: low });
  const hit = game.view();
  const cases: [DView, DView][] = [
    [hit, hit],
    [openPlay(1, () => 0).view(), hit],
    [start, { ...hit, version: hit.version + 1 }],
    [start, { ...hit, gameId: "other" }],
    [start, { ...hit, preferenceKey: "other" }],
    [start, { ...hit, actor: 2 }],
    [start, { ...hit, landlord: 1 }],
    [start, { ...hit, counts: [16, 16, 17] }],
    [start, { ...hit, counts: start.counts }],
    [start, { ...hit, played: low.slice(1) }],
    [start, { ...hit, played: [...low].reverse() }],
    [start, { ...hit, table: { seat: 1, cards: low } }],
  ];
  for (const cards of [
    [0, 4, 8, 12],
    [0, 4, 8, 12, 13],
    [0, 4, 8, 12, 20],
    [0, 4, 8, 12, 16, 16],
    [0, 1, 4, 5, 8, 9],
    [32, 36, 40, 44, 48],
    [36, 40, 44, 48, 52],
    [0, 4, 8, 12, 16.5],
  ]) {
    const counts = [20 - cards.length, 17, 17];
    // 即使收到额外提示也只认整手公开证据。
    const forged = { ...hit, counts, table: { seat: 0, cards }, played: cards };
    Reflect.set(forged, "effect", "straight");
    cases.push([start, forged]);
  }
  const checks = cases.map(([from, to]) => ({ ...mountTable(from), to }));
  motionPage();
  for (const [i, sample] of checks.entries()) {
    sample.replace(sample.to);
    expect(sample.table.effect.value, `跳过样本 ${i + 1}`).toBeUndefined();
  }
});

it.each([{ hidden: true }, { system: true }, { local: true }])(
  "D1 顺子隐藏或减动时直接落桌，不阻挡下家，不补播 %o",
  (mode) => {
    const game = openPlay(1, () => 0);
    const { table, replace } = mountTable(game.view());
    motionPage(mode);
    game.act(0, { type: "play", cards: low });
    replace(game.view());
    expect(table.effect.value).toBeUndefined();
    expect(table.active.value).toBe(true);
    vi.unstubAllGlobals();
    motionPage();
    replace(game.restore());
    expect(table.effect.value).toBeUndefined();
  },
);

// 前十六轮，首席和下家依次取剩余牌中的倒数第三张，各得 8 到 2 每点两张。
const pairDraw = (n: number) => (n >= 8 && n % 3 !== 1 ? n - 3 : 0);
const splitPairs = [23, 27, 31, 35, 21, 25, 29, 33];
const higherPairs = [46, 44, 42, 40, 38, 36, 34, 32];

it.each([0, 1, 2, null])("D1 两手连对相压，乱序仍逐对齐落，过牌和恢复静默，视角 %s", (viewer) => {
  const game = openPlay(viewer, pairDraw);
  const { table, replace, submissions } = mountTable(game.view());
  motionPage();
  for (const [seat, cards] of [splitPairs, higherPairs].entries()) {
    const prior = game.view();
    game.act(seat, { type: "play", cards });
    expect(game.kind()).toBe("pairs");
    const hit = replace(game.view());
    expect(hit.effect).toBeUndefined();
    expect(hit.table).toEqual({ seat, cards });
    expect(table.effect.value).toBe("pairs");
    expect(table.pairSteps.value).toEqual(
      seat === 0 ? [0, 1, 2, 3, 0, 1, 2, 3] : [0, 0, 1, 1, 2, 2, 3, 3],
    );
    expect(hit.seconds).toBe(20);
    expect(table.active.value).toBe(viewer === seat + 1);
    if (viewer === null) {
      expect(table.hand.value).toHaveLength(0);
      expect(countUnplayed(hit)).toBeNull();
    } else {
      const total = (v: DView) => countUnplayed(v)?.reduce((a, b) => a + b, 0);
      const before = viewer === 0 ? 34 : 37 - seat * splitPairs.length;
      expect(total(prior)).toBe(before);
      expect(total(hit)).toBe(before - (seat === viewer ? 0 : cards.length));
    }
    replace({ ...hit, seconds: 19 });
    expect(table.effect.value).toBe("pairs");
    table.stopMotion();
    expect(table.pairSteps.value).toBeUndefined();
    replace(prior, false);
    replace(game.restore());
    expect(table.effect.value).toBeUndefined();
  }
  for (const seat of [2, 0]) {
    game.act(seat, { type: "pass" });
    const frame = replace(game.view());
    expect(frame.table).toEqual(seat === 2 ? { seat: 1, cards: higherPairs } : null);
    expect(table.effect.value).toBeUndefined();
  }
  expect(submissions()).toHaveLength(0);
});

it("D1 QQKKAA 仅在公开确认后播放，开启减动立即结束本次", () => {
  const game = openPlay(0, pairDraw);
  const start = game.view();
  const { table, replace, submissions } = mountTable(start);
  motionPage();
  const media = Object.assign(new EventTarget(), { matches: false });
  const remove = vi.spyOn(media, "removeEventListener");
  vi.stubGlobal("window", { matchMedia: () => media });
  const cards = [37, 39, 41, 43, 45, 47];
  for (const card of cards) table.key({ detail: 0 }, table.hand.value.indexOf(card));
  table.send(true);
  replace({ ...start, busy: true });
  expect(submissions()[0]?.[1].action).toEqual({ type: "play", cards });
  expect(table.effect.value).toBeUndefined();
  game.act(0, { type: "play", cards });
  expect(game.kind()).toBe("pairs");
  replace(game.view());
  expect(table.effect.value).toBe("pairs");
  media.dispatchEvent(Object.assign(new Event("change"), { matches: true }));
  expect(table.effect.value).toBeUndefined();
  expect(remove).toHaveBeenCalledOnce();
  media.dispatchEvent(Object.assign(new Event("change"), { matches: false }));
  replace(game.restore());
  expect(table.effect.value).toBeUndefined();
  expect(submissions()).toHaveLength(1);
});

it.each([6, 18])("D1 从 3 起的 %i 张连对按对落桌，未出完仍待下家响应", (length) => {
  // 首席总取最小牌，另两席每轮交替取最大和最小，最后一对由首席和明底凑齐。
  const game = openPlay(null, (n) => (n % 6 >= 4 ? n - 1 : 0));
  const { table, replace } = mountTable(game.view());
  motionPage();
  const steps = Array.from({ length }, (_, i) => Math.floor(i / 2));
  const cards = steps.map((step, i) => step * 4 + (i % 2));
  game.act(0, { type: "play", cards });
  expect(game.kind()).toBe("pairs");
  const hit = replace(game.view());
  expect(hit.actor).toBe(1);
  expect(hit.counts).toEqual([20 - length, 17, 17]);
  expect(table.effect.value).toBe("pairs");
  expect(table.pairSteps.value).toEqual(steps);
});

it("D1 连对跳过缺帧、换席和不完整的公开证据，不把两对、三张、断点、2 或王算成连对", () => {
  const game = openPlay(null, pairDraw);
  const start = game.view();
  game.act(0, { type: "play", cards: splitPairs });
  const hit = game.view();
  const cases: [DView, DView][] = [
    [hit, hit],
    [openPlay(0, pairDraw).view(), hit],
    [start, { ...hit, version: hit.version + 1 }],
    [start, { ...hit, gameId: "other" }],
    [start, { ...hit, preferenceKey: "other" }],
    [start, { ...hit, actor: 2 }],
    [start, { ...hit, counts: [13, 16, 17] }],
    [start, { ...hit, played: [] }],
    [start, { ...hit, played: [...splitPairs].reverse() }],
    [start, { ...hit, table: { seat: 1, cards: splitPairs } }],
  ];
  for (const cards of [
    [0, 1, 4, 5],
    [0, 1, 2, 4, 8, 9],
    [0, 1, 2, 4, 5, 6],
    [0, 1, 4, 5, 12, 13],
    [0, 0, 4, 5, 8, 9],
    [40, 41, 44, 45, 48, 49],
    [44, 45, 48, 49, 52, 53],
  ]) {
    const counts = [20 - cards.length, 17, 17];
    cases.push([start, { ...hit, counts, table: { seat: 0, cards }, played: cards }]);
  }
  const checks = cases.map(([from, to]) => ({ ...mountTable(from), to }));
  motionPage();
  for (const [i, sample] of checks.entries()) {
    sample.replace(sample.to);
    expect(sample.table.effect.value, `跳过样本 ${i + 1}`).toBeUndefined();
    expect(sample.table.pairSteps.value).toBeUndefined();
  }
});

it.each([{ hidden: true }, { system: true }, { local: true }])(
  "D1 连对遇隐藏或减动直接落桌，不阻挡下家或补播 %o",
  (mode) => {
    const game = openPlay(1, pairDraw);
    const { table, replace } = mountTable(game.view());
    motionPage(mode);
    game.act(0, { type: "play", cards: splitPairs });
    replace(game.view());
    expect(table.active.value).toBe(true);
    expect(table.effect.value).toBeUndefined();
    expect(table.moving.value).toBe(false);
    vi.unstubAllGlobals();
    motionPage();
    replace(game.restore());
    expect(table.effect.value).toBeUndefined();
  },
);

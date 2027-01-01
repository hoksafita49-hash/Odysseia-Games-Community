import { m1Free, standardEngine } from "@odysseia/mahjong";
import { expect, it, onTestFinished, vi } from "vitest";
import { createSSRApp, effectScope, type Ref, shallowReactive, ssrContextKey } from "vue";
import MahjongTable from "../src/MahjongTable.vue";
import { countVisible } from "../src/mahjong-visible.js";
import type { MAction, MahjongView } from "../src/table-views.js";

function opening(): MahjongView {
  return {
    gameId: "计数样例",
    variant: "大众麻将",
    stage: "turn",
    actor: 0,
    version: 1,
    seconds: 10,
    busy: false,
    remaining: 83,
    counts: [14, 13, 13, 13],
    river: [],
    melds: [[], [], [], []],
    offer: null,
    mine: null,
  };
}

function discard(): MahjongView {
  return {
    ...opening(),
    version: 2,
    stage: "response",
    actor: null,
    seconds: 6,
    offer: { kind: "discard", face: 4, source: 0 },
    counts: [13, 13, 13, 13],
    river: [{ seat: 0, face: 4, takenBy: null }],
  };
}

function pong(): MahjongView {
  return {
    ...opening(),
    version: 3,
    actor: 1,
    counts: [13, 11, 13, 13],
    river: [{ seat: 0, face: 4, takenBy: 1 }],
    melds: [[], [{ kind: "pong", faces: [4, 4, 4] }], [], []],
  };
}

it("五万从弃牌到碰再到补杠按快照重建，抢杠提议不提前加一", () => {
  const rob: MahjongView = {
    ...pong(),
    version: 12,
    stage: "response",
    actor: null,
    remaining: 79,
    offer: { kind: "rob", source: 1, face: 4 },
    river: [...pong().river, ...[1, 2, 3, 0].map((seat) => ({ seat, face: 27, takenBy: null }))],
  };
  const added: MahjongView = {
    ...rob,
    version: 13,
    stage: "turn",
    actor: 1,
    offer: null,
    remaining: 78,
    melds: [[], [{ kind: "addedKong", faces: [4, 4, 4, 4] }], [], []],
  };
  const frames = [opening(), discard(), pong(), rob, added, added, opening()];
  expect(frames.map((v) => countVisible(v)?.[4])).toEqual([0, 1, 3, 3, 4, 4, 0]);
  expect(countVisible(added)?.[27]).toBe(4);
  expect(countVisible(structuredClone(added))).toEqual(countVisible(added));
});

it("吃、直杠、暗杠及相同牌面的独立弃牌分别计数", () => {
  expect(
    countVisible({
      ...pong(),
      melds: [[], [{ kind: "chi", faces: [3, 4, 5] }], [], []],
    })?.slice(3, 6),
  ).toEqual([1, 1, 1]);
  expect(
    countVisible({
      ...pong(),
      remaining: 82,
      melds: [[], [{ kind: "openKong", faces: [4, 4, 4, 4] }], [], []],
    })?.[4],
  ).toBe(4);
  expect(
    countVisible({
      ...opening(),
      remaining: 82,
      counts: [11, 13, 13, 13],
      melds: [[{ kind: "concealedKong" }], [], [], []],
    }),
  ).toEqual(Array(34).fill(0));
  expect(
    countVisible({
      ...discard(),
      remaining: 82,
      river: [{ seat: 3, face: 4, takenBy: null }, ...discard().river],
    })?.[4],
  ).toBe(2);
});

it("本人摸牌、私下锁定、手牌差异和双响结果不增加已见张数", () => {
  const view = discard();
  const baseline = countVisible(view);
  expect(baseline?.[4]).toBe(1);
  expect(
    countVisible({
      ...opening(),
      mine: { hand: { concealed: [16] }, drawn: 16 },
    }),
  ).toEqual(Array(34).fill(0));
  for (const tile of [16, 17]) {
    expect(
      countVisible({
        ...view,
        mine: { hand: { concealed: [tile] }, locked: { kind: "win" }, actions: [] },
      }),
    ).toEqual(baseline);
  }
  expect(
    countVisible({
      ...view,
      stage: "end",
      seconds: null,
      offer: null,
      result: { winners: [1, 2] },
    }),
  ).toEqual(baseline);
});

it("缺河、缺家、重复领取、错领或超出牌组时拒绝给出精确数字", () => {
  const { melds: _missing, ...partial } = opening();
  expect(countVisible(partial)).toBeNull();
  expect(countVisible({ ...opening(), melds: [[], [], []] })).toBeNull();
  expect(countVisible({ ...opening(), remaining: 82 })).toBeNull();
  expect(countVisible({ ...discard(), river: [] })).toBeNull();
  expect(countVisible({ ...pong(), river: [...pong().river, ...pong().river] })).toBeNull();
  expect(countVisible({ ...pong(), river: [{ seat: 0, face: 5, takenBy: 1 }] })).toBeNull();
  expect(countVisible({ ...pong(), river: [{ seat: 1, face: 4, takenBy: 1 }] })).toBeNull();
  expect(countVisible({ ...pong(), river: [{ seat: 0, face: 4, takenBy: 2 }] })).toBeNull();
  expect(
    countVisible({
      ...pong(),
      remaining: 81,
      river: [
        ...pong().river,
        { seat: 2, face: 4, takenBy: null },
        { seat: 3, face: 4, takenBy: null },
      ],
    }),
  ).toBeNull();
});

it("两副顺子可同含五万，领取关系不得重用同一副", () => {
  const view: MahjongView = {
    ...pong(),
    remaining: 82,
    counts: [13, 8, 13, 13],
    melds: [
      [],
      [
        { kind: "chi", faces: [2, 3, 4] },
        { kind: "chi", faces: [4, 5, 6] },
      ],
      [],
      [],
    ],
    river: [
      { seat: 0, face: 4, takenBy: 1 },
      { seat: 0, face: 2, takenBy: 1 },
      { seat: 1, face: 0, takenBy: null },
    ],
  };
  expect(countVisible(view)?.slice(2, 7)).toEqual([1, 1, 2, 1, 1]);
  view.river[0] = { seat: 0, face: 3, takenBy: 1 };
  expect(countVisible(view)).toBeNull();
});

it("大众麻将必须明确领取席或 null，0 号是合法领取席", () => {
  const tile = { seat: 0, face: 4 };
  expect(countVisible({ ...discard(), river: [tile] })).toBeNull();
  expect(countVisible({ ...discard(), river: [{ ...tile, taken: false }] })).toBeNull();
  expect(countVisible({ ...pong(), river: [{ ...tile, taken: true }] })).toBeNull();
  expect(countVisible({ ...pong(), river: [{ ...tile, taken: true, takenBy: null }] })).toBeNull();

  const zero: MahjongView = {
    ...pong(),
    actor: 0,
    counts: [11, 13, 13, 13],
    river: [{ seat: 3, face: 4, takenBy: 0 }],
    melds: [[{ kind: "pong", faces: [4, 4, 4] }], [], [], []],
  };
  expect(countVisible(zero)?.[4]).toBe(3);
  expect(
    countVisible({
      ...zero,
      river: [{ seat: 3, face: 4, takenBy: 0, taken: false }],
    }),
  ).toBeNull();
});

it("共享计数按四川河牌的布尔标志逐条核对，同面未取牌不能代替已取牌", () => {
  const claimed = { seat: 0, face: 4, taken: true };
  const free = { seat: 1, face: 4, taken: false };
  const table: MahjongView = {
    ...pong(),
    variant: "四川麻将",
    stage: "response",
    actor: null,
    remaining: 55,
    counts: [13, 10, 13, 13],
    river: [claimed, free],
    offer: { kind: "discard", source: 1, face: 4 },
  };
  expect(countVisible(table)?.[4]).toBe(4);
  const unknown = { seat: 1, face: 4 };
  for (const river of [
    [claimed, unknown],
    [claimed, { ...unknown, takenBy: null }],
    [{ seat: 0, face: 4, takenBy: 1 }, free],
    [{ ...claimed, takenBy: null }, free],
    [claimed, { ...free, takenBy: 0 }],
    [
      { ...claimed, taken: false },
      { ...free, taken: true },
    ],
    [{ ...claimed, face: 5 }, free],
  ]) {
    expect(countVisible({ ...table, river })).toBeNull();
  }
});

// 保持同一个 setup 实例，乱序帧不得通过重新挂载绕开原请求锁。
function liveTable(initial: MahjongView) {
  const props = shallowReactive({
    view: initial,
    entryWin: null,
    onSelect: undefined,
    onSubmit: undefined,
  });
  const emit = vi.fn();
  const app = createSSRApp({});
  app.provide(ssrContextKey, {});
  const scope = effectScope();
  onTestFinished(() => scope.stop());
  const setup = Reflect.get(MahjongTable, "setup");
  if (typeof setup !== "function") throw new TypeError("组件缺少 setup");
  const api = app.runWithContext(() =>
    scope.run<unknown>(() => setup(props, { attrs: {}, slots: {}, emit, expose: () => {} })),
  ) as {
    mine: Ref<MahjongView["mine"]>;
    status: Ref<string>;
    table: Ref<unknown[]>;
    enabled: Ref<boolean>;
    buttons: Ref<MAction[]>;
    current: Ref<MAction | undefined>;
    ids: Ref<number[]>;
    pickTile(tile: number): void;
    select(action: MAction): void;
    submit(): void;
  };
  function update(patch: Partial<MahjongView>) {
    props.view = structuredClone({ ...initial, ...patch });
  }
  function attempt() {
    const option = api.buttons.value[0];
    if (option) api.select(option);
    else api.pickTile(0);
    api.submit();
  }
  return { api, update, attempt, writes: () => emit.mock.calls.filter(([e]) => e === "submit") };
}

it("观战同实例从摸打进入全离终局，旧摸打帧不能复活，恢复后可再次显示终局", () => {
  const { state } = m1Free.init("观战全离", { now: 0, random: () => 0 });
  const turn = m1Free.project(state, null, 0).view;
  const { api, update, writes } = liveTable(turn);
  expect(api.status.value).toBe("仅查看公开牌桌");
  const step = standardEngine.leave(state, [0, 1, 2, 3], { now: 1, random: () => 0 });
  if (!step) throw new Error("四席全离未受理");
  update(m1Free.project(step.state, null, 1).view);
  expect(api.status.value).toBe("对局结束");
  expect(api.table.value).toHaveLength(4);
  update(turn);
  expect(api.status.value).toBe("等待同步");
  expect(api.table.value).toEqual([]);
  expect(api.enabled.value).toBe(false);
  const restored = m1Free.restore(JSON.parse(JSON.stringify(standardEngine.snapshot(step.state))));
  update(m1Free.project(restored, null, 2).view);
  expect(api.status.value).toBe("对局结束");
  expect(api.table.value).toHaveLength(4);
  expect(api.mine.value).toBeNull();
  expect(writes()).toHaveLength(0);
});

function playable(declare: boolean): MahjongView {
  return {
    ...opening(),
    gameId: "回退样例",
    version: 8,
    viewerSeat: 0,
    preferenceKey: "本桌甲",
    variant: declare ? "四川麻将" : "大众麻将",
    stage: declare ? "declare" : "turn",
    actor: declare ? null : 0,
    remaining: declare ? 55 : 83,
    mine: {
      hand: { concealed: [0, 1, 2, 3] },
      ...(declare
        ? { suits: [0, 1, 2] as const }
        : { actions: [{ kind: "discard" as const, tile: 0 }] }),
    },
  };
}

it.each(["大众弃牌", "四川定缺"])("%s 未决期间旧帧不得展示或释放同窗请求", (kind) => {
  const declare = kind === "四川定缺";
  const { api, attempt, writes, update } = liveTable(playable(declare));
  attempt();
  const first = writes()[0];
  expect(first?.[1]).toEqual({
    gameId: "回退样例",
    expectedVersion: 8,
    action: declare ? { kind: "missing", suit: 0 } : { kind: "discard", tile: 0 },
  });
  for (const busy of [true, false]) {
    update({ version: 7, busy, stage: declare ? "exchange" : "turn" });
    expect(api.mine.value).toBeNull();
    expect(api.table.value).toEqual([]);
    expect(api.enabled.value).toBe(false);
    for (const tile of [0, 1, 2]) api.pickTile(tile);
    expect(api.ids.value).toEqual([]);
    api.submit();
    update({ busy: false });
    attempt();
    expect(writes()).toHaveLength(1);
    expect(api.enabled.value).toBe(false);
  }
  const deny = first?.[2];
  expect(deny).toBeTypeOf("function");
  deny();
  expect(api.current.value).toBeUndefined();
  attempt();
  expect(writes()).toHaveLength(2);
  deny();
  attempt();
  expect(writes()).toHaveLength(2);
  update({ version: 9 });
  attempt();
  expect(writes()).toHaveLength(3);
  expect(writes()[2]?.[1].expectedVersion).toBe(9);
});

it.each(["失权", "切座", "换账号", "锁定缺万"])("乱序恢复后%s不接受旧请求的拒绝回调", (why) => {
  const view = playable(true);
  const { api, attempt, writes, update } = liveTable(view);
  attempt();
  const deny = writes()[0]?.[2];
  update({ version: 7, stage: "exchange", busy: true });
  if (why === "失权") update({ mine: null });
  if (why === "切座") update({ viewerSeat: 1 });
  if (why === "换账号") update({ preferenceKey: "本桌乙" });
  if (why === "锁定缺万" && view.mine) update({ mine: { ...view.mine, locked: 0 } });
  update({});
  deny();
  attempt();
  expect(writes()).toHaveLength(1);
  expect(api.enabled.value).toBe(false);
  update({ version: 9 });
  attempt();
  expect(writes()).toHaveLength(2);
});

it("无未决请求也要隐藏旧版本，切换新局可从低版本开始", () => {
  const { api, update, attempt, writes } = liveTable(playable(false));
  update({ version: 7 });
  attempt();
  expect(api.mine.value).toBeNull();
  expect(writes()).toHaveLength(0);
  update({ gameId: "下一局", version: 1 });
  attempt();
  expect(writes()[0]?.[1]).toMatchObject({ gameId: "下一局", expectedVersion: 1 });
});

it.each(["大众弃牌", "四川定缺"])("%s 只按本人席位禁写，断线后不复活选择或旧拒绝", (kind) => {
  const declare = kind === "四川定缺";
  const viewerSeat = declare ? 2 : 0;
  const seats = (offline: number) =>
    [0, 1, 2, 3].map((seat) => ({ name: "测试席", offline: seat === offline }));
  const self = seats(viewerSeat);
  const other = seats(declare ? 0 : 2);
  const { api, update, attempt, writes } = liveTable({
    ...playable(declare),
    viewerSeat,
    seats: other,
  });
  if (declare) {
    const choice = api.buttons.value[0];
    if (!choice) throw Error("缺少定缺选项");
    api.select(choice);
  } else api.pickTile(0);
  expect(api.current.value).toBeDefined();
  update({ seats: self });
  expect(api.enabled.value).toBe(false);
  expect(api.buttons.value).toEqual([]);
  expect(api.current.value).toBeUndefined();
  attempt();
  expect(writes()).toHaveLength(0);

  update({ seats: other });
  api.submit();
  expect(writes()).toHaveLength(0);
  attempt();
  expect(writes()).toHaveLength(1);
  const reject = writes()[0]?.[2];
  update({ seats: self });
  update({ seats: other });
  reject();
  attempt();
  expect(writes()).toHaveLength(1);
  update({ version: 9, seats: self });
  attempt();
  expect(writes()).toHaveLength(1);
  update({ version: 9, seats: other });
  attempt();
  expect(writes()).toHaveLength(2);
  expect(writes()[1]?.[1].expectedVersion).toBe(9);
});

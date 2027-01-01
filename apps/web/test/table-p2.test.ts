import { afterEach, expect, it, vi } from "vitest";
import { createSSRApp, effectScope, h, type Ref, shallowReactive, ssrContextKey } from "vue";
import { renderToString } from "vue/server-renderer";
import D from "../src/DoudizhuTable.vue";
import M from "../src/MahjongTable.vue";
import { type DView, faceOf, type MAction, type MahjongView } from "../src/table-views.js";
import { projectionSample } from "./public-samples.js";

// 使用 Vitest 已编译的 Vue setup，在同一实例替换投影，不重建选牌状态。
function mount<T, V extends object>(component: object, view: V) {
  const props = shallowReactive({ view });
  const emit = vi.fn();
  const app = createSSRApp({});
  app.provide(ssrContextKey, {});
  const scope = effectScope();
  afterEachCleanup.push(() => scope.stop());
  const setup = Reflect.get(component, "setup");
  const api = app.runWithContext(() =>
    scope.run(() => setup(props, { emit, expose: () => {} })),
  ) as T;
  return {
    api,
    emit,
    update: (patch: Partial<V>) => {
      props.view = structuredClone({ ...props.view, ...patch });
    },
  };
}
const afterEachCleanup: (() => void)[] = [];
afterEach(() => {
  for (const dispose of afterEachCleanup.splice(0)) dispose();
});
const base = { gameId: "demo", version: 8, seconds: 10, busy: false };
interface Cards {
  key(event: { detail: number }, index: number): void;
  send(yes: boolean): void;
  active: Ref<boolean>;
  chosen: Ref<number[]>;
}
function cards() {
  return mount<Cards, DView>(D, {
    ...base,
    self: { seat: 0, hand: [0, 4], choice: null },
    actor: 0,
    phase: "play",
    landlord: 0,
    counts: [2, 3, 4],
    bottom: [0, 1, 4],
    table: null,
    multipliers: [],
  });
}
it("明确拒绝同版可再选；未知、计时刷新与迟到的旧拒绝不能解锁", () => {
  const { api, emit, update } = cards();
  api.key({ detail: 0 }, 0);
  api.key({ detail: 0 }, 1);
  api.send(true);
  const writes = () => emit.mock.calls.filter((c) => c[0] === "submit");
  const first = writes()[0];
  expect(first?.[1]).toEqual({
    gameId: "demo",
    expectedVersion: 8,
    action: { type: "play", cards: [4, 0] },
  });
  update({ busy: true });
  update({ seconds: 9, busy: false });
  expect(api.active.value).toBe(false);
  api.send(true);
  expect(writes()).toHaveLength(1);
  const denied = first?.[2];
  expect(denied).toBeTypeOf("function");
  denied();
  expect(api.active.value).toBe(true);
  expect(api.chosen.value).toEqual([]);
  api.key({ detail: 0 }, 1);
  api.send(true);
  expect(writes()[1]?.[1]).toEqual({
    gameId: "demo",
    expectedVersion: 8,
    action: { type: "play", cards: [0] },
  });
  denied();
  api.send(true);
  expect(writes()).toHaveLength(2);
  expect(api.active.value).toBe(false);
});
it("过期及换窗后拒绝回调不更改新选择", () => {
  const { api, emit, update } = cards();
  api.key({ detail: 0 }, 0);
  api.send(true);
  const denied = emit.mock.calls.find((c) => c[0] === "submit")?.[2];
  update({ seconds: 0 });
  expect(api.active.value).toBe(false);
  update({ version: 9, seconds: 10 });
  api.key({ detail: 0 }, 1);
  denied();
  expect(api.chosen.value).toEqual([0]);
});
interface Tiles {
  rack: Ref<{ tiles: number[]; drawn: number | null; missingStart: number | undefined }>;
  urgent: Ref<boolean>;
  status: Ref<string>;
  guide: Ref<string>;
  select(a: MAction): void;
  submit(): void;
  current: Ref<MAction | undefined>;
  buttons: Ref<MAction[]>;
  groupName(a: MAction): string;
  highlighted: Ref<readonly number[]>;
  pickTile(tile: number): void;
  ids: Ref<number[]>;
}
const mine = { hand: { concealed: [0, 1, 2, 4] }, locked: null, suits: [0, 1, 2] as const };
function mahjong(patch: Partial<MahjongView> = {}) {
  return mount<Tiles, MahjongView>(M, {
    ...base,
    variant: "四川麻将",
    stage: "declare",
    actor: null,
    remaining: 55,
    counts: [13, 13, 13, 14],
    river: [],
    offer: null,
    mine,
    ...patch,
  });
}
function submittedMissing() {
  const table = mahjong();
  const { api, emit } = table;
  const choose = (suit: number) => {
    const option = api.buttons.value.find((a) => a.kind === "missing" && a.suit === suit);
    if (!option) throw Error("没有可选的定缺花色");
    api.select(option);
  };
  const writes = () => emit.mock.calls.filter(([event]) => event === "submit");
  choose(0);
  api.submit();
  expect(writes()[0]?.[1]).toEqual({
    gameId: "demo",
    expectedVersion: 8,
    action: { kind: "missing", suit: 0 },
  });
  return { ...table, choose, writes, reject: writes()[0]?.[2] };
}

it("缺万未决只等待同步，本次明确拒绝后同窗手动重选，旧拒绝不解锁新提交", () => {
  const { api, update, choose, writes, reject } = submittedMissing();
  update({ busy: true });
  update({ busy: false, seconds: 9 });
  api.submit();
  expect(api.buttons.value).toEqual([]);
  expect(writes()).toHaveLength(1);
  expect(reject).toBeTypeOf("function");
  reject();
  expect(api.buttons.value).toHaveLength(3);
  expect(api.current.value).toBeUndefined();
  expect(api.status.value).toContain("重新选择");
  api.submit();
  expect(writes()).toHaveLength(1);
  choose(1);
  expect(api.status.value).not.toContain("重新选择");
  api.submit();
  expect(writes()[1]?.[1]).toEqual({
    gameId: "demo",
    expectedVersion: 8,
    action: { kind: "missing", suit: 1 },
  });
  reject();
  expect(api.buttons.value).toEqual([]);
  api.submit();
  expect(writes()).toHaveLength(2);
});

it.each(["失权", "锁定缺万", "截止"])("缺万提交后%s，旧拒绝不能重新开启同窗操作", (why) => {
  const { api, update, reject, writes, choose } = submittedMissing();
  if (why === "失权") update({ mine: null });
  if (why === "锁定缺万") update({ mine: { ...mine, locked: 0 } });
  if (why === "截止") update({ seconds: 0 });
  expect(api.buttons.value).toEqual([]);
  if (why === "锁定缺万") expect(api.status.value).toContain("已锁定");
  update({ mine, seconds: 8 });
  reject();
  expect(api.buttons.value).toEqual([]);
  api.submit();
  expect(writes()).toHaveLength(1);
  update({ version: 9 });
  choose(2);
  reject();
  expect(api.current.value).toEqual({ kind: "missing", suit: 2 });
  api.submit();
  reject();
  expect(api.buttons.value).toEqual([]);
  expect(writes()).toHaveLength(2);
});

it("缺万结果未知，同版本整理手牌不允许重复提交", () => {
  const { api, update } = submittedMissing();
  update({ mine: { ...mine, hand: { concealed: [4, 2, 1, 0] } } });
  expect(api.buttons.value).toEqual([]);
});

it.each(["缺万", "四川碰", "大众碰"])("%s 刷新后按最新合法动作提交一次", (kind) => {
  const choice = { kind: "pong" as const, tiles: [0, 1] };
  const expected = kind === "缺万" ? { kind: "missing", suit: 0 } : { kind: "respond", choice };
  const { api, emit, update } = mahjong({
    variant: kind === "大众碰" ? "大众麻将" : "四川麻将",
    stage: kind === "缺万" ? "declare" : "response",
    mine: {
      ...mine,
      ...(kind === "四川碰" ? { responses: [choice] } : { actions: [{ kind: "respond", choice }] }),
    },
  });
  const before = api.buttons.value[0];
  if (!before) throw Error("缺少选项");
  api.select(before);
  update({ seconds: 9 });
  expect(api.current.value).not.toBe(before);
  expect(api.current.value).toEqual(expected);
  api.submit();
  api.submit();
  expect(emit.mock.calls.filter((c) => c[0] === "submit")).toEqual([
    ["submit", { gameId: "demo", expectedVersion: 8, action: expected }, expect.any(Function)],
  ]);
});
it.each(["锁定", "失权", "换局", "换窗", "到时", "撤销选项"])(
  "%s 后同一动作重新出现不复活",
  (why) => {
    const { api, update } = mahjong();
    const selected = api.buttons.value[0];
    if (!selected) throw Error("缺少定缺");
    api.select(selected);
    expect(api.current.value).toEqual({ kind: "missing", suit: 0 });
    if (why === "锁定") update({ mine: { ...mine, locked: 0 } });
    if (why === "失权") update({ mine: null });
    if (why === "换局") update({ gameId: "new" });
    if (why === "换窗") update({ version: 9 });
    if (why === "到时") update({ seconds: 0 });
    if (why === "撤销选项") update({ mine: { ...mine, suits: [1, 2] } });
    update({ mine, seconds: 8 });
    expect(api.current.value).toBeUndefined();
  },
);
it.each(["大众麻将", "四川麻将"] as const)(
  "%s 三组碰合一，仍可选杠，撤回所选实体不代换也不复活",
  (variant) => {
    const pong = { kind: "pong" as const, tiles: [1, 2] };
    const kong = { kind: "openKong" as const, tiles: [0, 1, 2] };
    const choices = [{ ...pong, tiles: [0, 1] }, { ...pong, tiles: [0, 2] }, pong];
    const project = (pairs: typeof choices) => {
      const responses = [...pairs, kong];
      return variant === "四川麻将"
        ? { ...mine, responses }
        : { ...mine, actions: responses.map((choice) => ({ kind: "respond" as const, choice })) };
    };
    const { api, update, emit } = mahjong({ variant, stage: "response", mine: project(choices) });
    const [selected, other] = api.buttons.value;
    expect(api.buttons.value.map(api.groupName)).toEqual(["碰", "杠"]);
    if (!selected || !other) throw Error("缺少碰杠");
    api.select(other);
    expect(api.highlighted.value).toEqual(kong.tiles);
    api.select(selected);
    update({ mine: { ...project([...choices].reverse()), hand: { concealed: [4, 2, 1, 0] } } });
    expect(api.current.value).toEqual({ kind: "respond", choice: pong });
    expect(api.highlighted.value).toEqual(pong.tiles);
    update({ mine: project(choices.slice(0, 2)) });
    expect(api.current.value).toBeUndefined();
    update({ mine: project(choices) });
    expect(api.current.value).toBeUndefined();
    api.submit();
    expect(emit.mock.calls.filter(([event]) => event === "submit")).toEqual([]);
    update({ mine: project(choices.slice(0, 2)) });
    const fallback = api.buttons.value[0];
    if (!fallback) throw Error("缺少剩余碰牌");
    api.select(fallback);
    expect(api.highlighted.value).toEqual([0, 2]);
    api.submit();
    api.submit();
    expect(emit.mock.calls.filter(([event]) => event === "submit")).toEqual([
      [
        "submit",
        { gameId: "demo", expectedVersion: 8, action: { kind: "respond", choice: choices[1] } },
        expect.any(Function),
      ],
    ]);
  },
);
it("大众摸牌只提示本人，选牌、改选与撤选不提交，同窗刷新后确认原实体一次", () => {
  const owner = {
    ...mine,
    drawn: 0,
    actions: mine.hand.concealed.map((tile) => ({ kind: "discard" as const, tile })),
  };
  const { api, emit, update } = mahjong({
    variant: "大众麻将",
    stage: "turn",
    actor: 0,
    viewerSeat: 0,
    mine: owner,
  });
  const writes = () => emit.mock.calls.filter(([event]) => event === "submit");
  expect(api.guide.value).toBe("摸到1万 · 选牌后确认");
  api.pickTile(0);
  expect(api.highlighted.value).toEqual([0]);
  api.pickTile(4);
  expect(api.highlighted.value).toEqual([4]);
  expect(api.guide.value).toBe("已选2万 · 再点取消");
  api.pickTile(4);
  expect(api.current.value).toBeUndefined();
  expect(api.guide.value).toBe("摸到1万 · 选牌后确认");
  api.pickTile(1);
  update({ seconds: 5 });
  expect(api.highlighted.value).toEqual([1]);
  expect(api.guide.value).toBe("已选1万 · 再点取消");
  expect(writes()).toEqual([]);
  api.submit();
  api.submit();
  expect(api.guide.value).toBe("");
  expect(writes()).toEqual([
    [
      "submit",
      { gameId: "demo", expectedVersion: 8, action: { kind: "discard", tile: 1 } },
      expect.any(Function),
    ],
  ]);
  update({ version: 9, mine: null });
  expect(api.guide.value).toBe("");
  expect(api.highlighted.value).toEqual([]);
});

it("大众只排序本人手牌副本，同面实体稳定，摸牌单列，打出其他牌后归位", () => {
  const concealed = [132, 1, 72, 0, 128, 112, 120, 36, 124, 116, 108, 2, 32, 4];
  const owner = {
    hand: { concealed },
    drawn: 0,
    actions: concealed.map((tile) => ({ kind: "discard" as const, tile })),
  };
  const { api, update, emit } = mahjong({
    variant: "大众麻将",
    stage: "turn",
    viewerSeat: 0,
    actor: 0,
    mine: owner,
  });
  const before = structuredClone(owner);
  expect(api.rack.value.tiles).toEqual([1, 2, 4, 32, 36, 72, 108, 112, 116, 120, 124, 128, 132, 0]);
  expect(owner).toEqual(before);
  api.pickTile(2);
  update({ busy: true });
  api.submit();
  expect(emit.mock.calls.filter(([name]) => name === "submit")).toHaveLength(0);
  update({ busy: false });
  update({ seconds: 9, mine: { ...owner, hand: { concealed: [...concealed].reverse() } } });
  expect(api.highlighted.value).toEqual([2]);
  api.submit();
  api.submit();
  expect(emit.mock.calls.filter(([name]) => name === "submit")).toEqual([
    [
      "submit",
      { gameId: "demo", expectedVersion: 8, action: { kind: "discard", tile: 2 } },
      expect.any(Function),
    ],
  ]);
  update({
    version: 9,
    stage: "response",
    actor: null,
    mine: { hand: { concealed: concealed.filter((t) => t !== 2) } },
  });
  expect(api.rack.value.tiles.slice(0, 3)).toEqual([1, 0, 4]);
  expect(api.rack.value.drawn).toBeNull();
});

it("四川按本人公开定缺分组，缺色新摸牌独立，碰后不把末张当作摸牌", () => {
  const concealed = [17, 72, 0, 36, 16, 4];
  const { api, update } = mahjong({
    viewerSeat: 2,
    mine: { hand: { concealed }, locked: 0 },
  });
  expect(api.rack.value.tiles).toEqual([0, 4, 17, 16, 36, 72]);
  update({
    stage: "turn",
    version: 9,
    actor: 2,
    missing: [2, 1, 0, 2],
    mine: { hand: { concealed }, drawn: 4 },
  });
  expect(api.rack.value).toEqual({ tiles: [36, 72, 0, 17, 16, 4], drawn: 4, missingStart: 0 });
  update({ version: 10, mine: { hand: { concealed }, drawn: null } });
  expect(api.rack.value).toEqual({ tiles: [36, 72, 0, 4, 17, 16], drawn: null, missingStart: 0 });
});

it.each(["大众麻将", "四川麻将"] as const)(
  "%s 仅过或无操作不催促也不代发，有胡牌可选时仍能主动过",
  async (variant) => {
    const view = projectionSample("同面碰牌", false);
    if (!view?.mine) throw Error("缺少响应投影");
    const pass = { kind: "pass" as const };
    const snapshot = (choices: (typeof pass | { kind: "win" })[]): MahjongView => ({
      ...view,
      variant,
      seconds: 1,
      mine: {
        ...mine,
        ...(variant === "四川麻将"
          ? { responses: choices }
          : { actions: choices.map((choice) => ({ kind: "respond" as const, choice })) }),
      },
    });
    const { api, emit, update } = mahjong(snapshot([pass]));
    for (const frame of [snapshot([pass]), snapshot([])]) {
      update(frame);
      expect(api.buttons.value).toEqual([]);
      expect(api.urgent.value).toBe(false);
      api.submit();
      const html = await renderToString(createSSRApp(() => h(M, { view: frame })));
      expect(html).not.toMatch(/class="moves|<time|确认|请选择/);
      expect(html).toContain("1 号打出 3万");
    }
    expect(emit).not.toHaveBeenCalled();
    update(snapshot([pass, { kind: "win" }]));
    expect(api.buttons.value.map(api.groupName)).toEqual(["过", "胡"]);
    expect(api.urgent.value).toBe(true);
    const option = api.buttons.value[0];
    if (!option) throw Error("缺少过牌");
    api.select(option);
    api.submit();
    expect(emit.mock.calls.filter(([name]) => name === "submit")).toEqual([
      [
        "submit",
        {
          gameId: view.gameId,
          expectedVersion: view.version,
          action: { kind: "respond", choice: pass },
        },
        expect.any(Function),
      ],
    ]);
  },
);

it("换三张锁定后不保留上次已选实体", () => {
  const { api, update } = mahjong({ stage: "exchange" });
  for (const id of [0, 1, 2]) api.pickTile(id);
  update({ busy: true });
  update({ busy: false, seconds: 9, mine: { ...mine, hand: { concealed: [4, 1, 2, 0] } } });
  expect(api.ids.value).toEqual([0, 1, 2]);
  update({ mine: { ...mine, locked: [0, 1, 2] } });
  expect(api.ids.value).toEqual([]);
});

it("同面吃只显示一次，保留合法实体原序，不拼接或接受缺牌与重复实体", () => {
  const view = projectionSample("同面吃牌", false);
  if (!view?.mine) throw Error("缺少本人手牌");
  const actions = [
    [5, 0],
    [1, 4],
    [5, 12],
    [1, 1],
    [0, 4, 5],
  ].map((tiles) => ({
    kind: "respond" as const,
    choice: { kind: "chi" as const, tiles },
  }));
  const { api, emit } = mahjong({ ...view, mine: { ...view.mine, actions } });
  expect(api.buttons.value.map(api.groupName)).toEqual(["吃 1万 2万"]);
  const choice = api.buttons.value[0];
  if (!choice) throw Error("缺少吃牌");
  api.select(choice);
  expect(api.highlighted.value).toEqual([5, 0]);
  api.submit();
  expect(emit.mock.calls.filter(([event]) => event === "submit")).toEqual([
    ["submit", { gameId: "claim", expectedVersion: 2, action: actions[0] }, expect.any(Function)],
  ]);
});

it("上家打 3 万，十二组只显示三种吃法，刷新后高亮与提交仍对应实体", () => {
  const view = projectionSample("三种吃法", false);
  if (!view?.mine?.actions) throw Error("缺少本人动作");
  const { actions, hand } = view.mine;
  expect(actions.filter((a) => a.kind === "respond" && a.choice.kind === "chi")).toHaveLength(12);

  for (const [faces, left, right] of [
    ["1万 2万", 0, 4],
    ["2万 4万", 4, 12],
    ["4万 5万", 12, 16],
  ] as const) {
    for (let n = 0; n < 4; n++) {
      const tiles = [left + Math.floor(n / 2), right + (n % 2)];
      // 仅调换同面的手牌次序，逐一核对十二个实体组合都能原样提交。
      const concealed = [...hand.concealed].sort(
        (a, b) => faceOf(a) - faceOf(b) || Number(tiles.includes(a)) - Number(tiles.includes(b)),
      );
      const owner = { ...view.mine, hand: { concealed } };
      const { api, emit, update } = mahjong({ ...view, mine: owner });
      const name = `吃 ${faces}`;
      const options = api.buttons.value.filter(
        (a) => a.kind === "respond" && a.choice.kind === "chi",
      );
      expect(options.map(api.groupName)).toEqual(["吃 1万 2万", "吃 2万 4万", "吃 4万 5万"]);
      const choice = options.find((a) => api.groupName(a) === name);
      if (!choice) throw Error(name);

      api.select(choice);
      update({ seconds: 5, mine: { ...owner, actions: [...actions].reverse() } });
      const current = api.current.value;
      if (!current) throw Error("刷新后选择丢失");
      expect(api.groupName(current)).toBe(name);
      expect(api.highlighted.value).toEqual(tiles);
      expect(emit.mock.calls.filter(([event]) => event === "submit")).toEqual([]);
      api.submit();
      api.submit();
      expect(emit.mock.calls.filter(([event]) => event === "submit")).toEqual([
        [
          "submit",
          {
            gameId: "claim",
            expectedVersion: 2,
            action: { kind: "respond", choice: { kind: "chi", tiles } },
          },
          expect.any(Function),
        ],
      ]);
    }
  }
});

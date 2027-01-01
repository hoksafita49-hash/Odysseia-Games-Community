import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createSSRApp, effectScope, type Ref, shallowReactive, ssrContextKey } from "vue";
import DoudizhuTable from "../src/DoudizhuTable.vue";
import { countUnplayed, inspectUnplayed, points } from "../src/doudizhu-v2-count.js";
import type { DView } from "../src/table-views.js";
import { advanceD } from "./visual-traces.js";

const hand = [...Array.from({ length: 15 }, (_, id) => id), 44, 45];
const bottom = [53, 52, 48];

function start(seat = 0): DView {
  return {
    gameId: "sample",
    version: 1,
    seconds: 8,
    busy: false,
    actor: null,
    landlord: 2,
    counts: [17, 17, 20],
    bottom,
    phase: "double",
    table: null,
    multipliers: [],
    self: { seat, hand: seat === 2 ? [...hand, ...bottom] : [...hand], choice: null },
    played: [],
  };
}

function after(played: number[], counts: number[], last: number[], seat: number): DView {
  return {
    ...start(),
    version: 2 + played.length,
    phase: "play",
    counts,
    played,
    table: { seat, cards: last },
    self: { seat: 0, hand: hand.filter((id) => !played.includes(id)), choice: null },
  };
}

interface TableApi {
  active: Ref<boolean>;
  current: Ref<boolean>;
  chosen: Ref<number[]>;
  hand: Ref<number[]>;
  status: Ref<string>;
  effect: Ref<DView["effect"]>;
  stopMotion(): void;
  begin(
    event: { pointerId: number; currentTarget: object; isPrimary: boolean; button: number },
    index: number,
  ): void;
  sweep(event: { pointerId: number }): void;
  cancel(event: { pointerId: number }): void;
  release(event: { pointerId: number }): void;
  clearSelection(): void;
  key(event: { detail: number }, index: number): void;
  send(yes: boolean): void;
}

function sameTable(patch: Partial<DView> = {}) {
  const view: DView = { ...start(), version: 8, phase: "play", actor: 0, ...patch };
  const props = shallowReactive({ view, onSelect: undefined, onSubmit: undefined });
  const app = createSSRApp({});
  app.provide(ssrContextKey, {});
  const scope = effectScope();
  onTestFinished(() => scope.stop());
  const emit = vi.fn();
  const setup = Reflect.get(DoudizhuTable, "setup");
  if (typeof setup !== "function") throw new TypeError("组件缺少 setup");
  const api = app.runWithContext(() =>
    scope.run<unknown>(() => setup(props, { attrs: {}, slots: {}, emit, expose: () => {} })),
  ) as TableApi;
  return {
    api,
    writes: () => emit.mock.calls.filter(([event]) => event === "submit"),
    update(change: Partial<DView>) {
      props.view = structuredClone({ ...props.view, ...change });
    },
    // 完整替换和部分更新分开，观战帧省略的本人席位不得从前一帧继承。
    replace(next: DView) {
      props.view = structuredClone(next);
      return props.view;
    },
    play() {
      api.key({ detail: 0 }, 0);
      api.send(true);
    },
  };
}

describe("斗地主选牌纠错", () => {
  const lead: DView = { ...start(2), phase: "play", actor: 2, viewerSeat: 2 };
  const cards = [...hand, ...bottom];
  // 只换一张未选中的牌，手牌张数和各点数都不变。
  const swapped = { seat: 2, choice: null, hand: cards.map((id) => (id === 14 ? 15 : id)) };

  function swiping() {
    const { api, writes } = sameTable(lead);
    api.key({ detail: 0 }, 19);
    expect(api.chosen.value).toEqual([0]);
    const children: object[] = Array.from({ length: 20 }, () => ({}));
    const row = { children, contains: (item: object) => children.includes(item) };
    const last = { parentElement: row };
    children[19] = last;
    vi.stubGlobal("document", { elementFromPoint: () => ({ closest: () => last }) });
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const currentTarget = { parentElement: row, setPointerCapture: vi.fn() };
    const finger = {
      pointerId: 7,
      currentTarget,
      isPrimary: true,
      button: 0,
      clientX: 380,
      clientY: 500,
    };
    api.begin(finger, 0);
    expect(currentTarget.setPointerCapture).toHaveBeenCalledWith(finger.pointerId);
    api.sweep(finger);
    expect(api.chosen.value).toHaveLength(20);
    return { api, writes, finger };
  }

  it("另一指取消或失去捕获不打断滑选，主指取消只还原滑选前的牌", () => {
    const { api, writes, finger } = swiping();
    api.cancel({ pointerId: finger.pointerId + 1 });
    expect(api.chosen.value).toHaveLength(20);
    api.cancel(finger);
    api.release(finger);
    expect(api.chosen.value).toEqual([0]);
    expect(writes()).toHaveLength(0);
  });

  it.each(["release", "cancel"] as const)("滑选中一键重选，旧手势 %s 不恢复选牌", (end) => {
    const { api, writes, finger } = swiping();
    api.clearSelection();
    expect(api.chosen.value).toEqual([]);
    api[end](finger);
    expect(api.chosen.value).toEqual([]);
    api.send(true);
    expect(writes()).toHaveLength(0);
    api.key({ detail: 0 }, 0);
    expect(api.chosen.value).toEqual([53]);
  });

  it.each([false, true])("20 张牌明确拒绝后只需点掉多选的末张，回调时忙碌为 %s", (busy) => {
    const { api, update, writes } = sameTable(lead);
    expect(api.hand.value).toHaveLength(20);
    for (const i of [0, 1, 19]) api.key({ detail: 0 }, i);
    api.send(true);
    expect(writes()[0]?.[1].action).toEqual({ type: "play", cards: [53, 52, 0] });
    update({ busy, seconds: 7, self: { seat: 2, choice: null, hand: [...cards].reverse() } });
    const deny = writes()[0]?.[2];
    deny();
    update({ busy: false, seconds: 6 });
    expect(api.active.value).toBe(true);
    expect(api.chosen.value).toEqual([53, 52, 0]);
    expect(api.status.value).toBe("操作未获接受，已保留选牌");
    expect(writes()).toHaveLength(1);
    api.key({ detail: 0 }, 19);
    api.send(true);
    expect(writes()[1]?.[1]).toEqual({
      gameId: lead.gameId,
      expectedVersion: lead.version,
      action: { type: "play", cards: [53, 52] },
    });
    deny();
    expect(api.active.value).toBe(false);
    expect(api.chosen.value).toEqual([]);
    expect(writes()).toHaveLength(2);
  });

  it("已选跟牌后点不出，明确拒绝不丢选牌，也不把选牌并入过牌意图", () => {
    const { api, writes } = sameTable({
      table: { seat: 2, cards: [15] },
      played: [15],
      counts: [17, 17, 19],
    });
    api.key({ detail: 0 }, 0);
    api.send(false);
    expect(writes()[0]?.[1].action).toEqual({ type: "pass" });
    writes()[0]?.[2]();
    expect(api.chosen.value).toEqual([45]);
    expect(writes()).toHaveLength(1);
  });

  it.each(["结果未知", "换局", "换手牌", "换手牌后复原"])("%s 不恢复原选择", (event) => {
    const { api, play, update, writes } = sameTable(lead);
    play();
    update({ busy: true });
    if (event === "换局") update({ gameId: "other" });
    if (event === "换手牌" || event === "换手牌后复原") update({ self: swapped });
    if (event === "换手牌后复原") update({ self: lead.self });
    if (event === "结果未知") {
      update({ busy: false });
      expect(api.active.value).toBe(false);
      expect(api.chosen.value).toEqual([]);
    }
    writes()[0]?.[2]();
    update({ busy: false });
    expect(api.chosen.value).toEqual([]);
    expect(writes()).toHaveLength(1);
  });

  it("同版手牌变化也清除已恢复的选择，不让仍在手中的原选牌直接发出", () => {
    const { api, play, update, writes } = sameTable(lead);
    play();
    writes()[0]?.[2]();
    expect(api.chosen.value).toEqual([53]);
    update({ self: swapped });
    expect(api.chosen.value).toEqual([]);
    api.send(true);
    expect(writes()).toHaveLength(1);
  });
});

describe("斗地主同实例乱序投影", () => {
  it.each([true, false])("提交后回退到忙碌为 %s 的旧帧再回原版，重选不重交", (busy) => {
    const { api, play, update, writes } = sameTable();
    play();
    expect(writes()[0]?.[1]).toEqual({
      gameId: "sample",
      expectedVersion: 8,
      action: { type: "play", cards: [45] },
    });
    update({ version: 7, busy });
    update({ version: 8, busy: false });
    play();
    expect(writes()).toHaveLength(1);
    expect(api.active.value).toBe(false);
    expect(api.status.value).toBe("等待确认");
    const deny = writes()[0]?.[2];
    deny();
    expect(api.active.value).toBe(true);
    expect(api.chosen.value).toEqual([]);
    play();
    deny();
    expect(writes()).toHaveLength(2);
    expect(api.active.value).toBe(false);
  });

  it("无待确认请求时旧帧也隐藏手牌和记牌器，不开放旧动作", () => {
    const { api, play, update, writes } = sameTable();
    api.key({ detail: 0 }, 0);
    expect(api.chosen.value).toEqual([45]);
    update({ ...start(2), version: 7 });
    expect(api.current.value).toBe(false);
    expect(api.status.value).toBe("等待同步");
    expect(api.active.value).toBe(false);
    expect(api.chosen.value).toEqual([]);
    expect(api.hand.value).toEqual([]);
    api.send(false);
    expect(writes()).toHaveLength(0);
    update({ ...start(), version: 8, phase: "play", actor: 0 });
    expect(api.current.value).toBe(true);
    play();
    expect(writes()).toHaveLength(1);
  });

  it("失权、切座、切偏好和无效高版本均不解锁，有效升版后旧拒绝失效", () => {
    const { api, play, update, writes } = sameTable();
    play();
    const deny = writes()[0]?.[2];
    update({ self: null });
    expect(api.hand.value).toEqual([]);
    expect(api.chosen.value).toEqual([]);
    update({ self: start(2).self, actor: 2, preferenceKey: "other" });
    expect(api.active.value).toBe(false);
    update({ version: Number.MAX_SAFE_INTEGER + 1 });
    expect(api.current.value).toBe(false);
    update({ version: 8 });
    play();
    expect(writes()).toHaveLength(1);
    update({ version: 9 });
    expect(api.active.value).toBe(true);
    play();
    expect(writes()[1]?.[1]).toMatchObject({ expectedVersion: 9 });
    deny();
    expect(api.active.value).toBe(false);
    update({ gameId: "next", version: 0 });
    expect(api.active.value).toBe(true);
  });

  it.each(["失权", "换座", "换账号", "离线"])("%s 后同版回切，旧拒绝不能重开提交", (reason) => {
    const initial: Partial<DView> = {
      phase: "double",
      actor: null,
      viewerSeat: 0,
      preferenceKey: "a",
      seats: [{ name: "甲" }, { name: "乙" }, { name: "丙" }],
      self: start().self,
    };
    for (const early of [true, false]) {
      const { api, update, writes } = sameTable(initial);
      api.send(false);
      expect(writes()).toHaveLength(1);
      const deny = writes()[0]?.[2];
      expect(deny).toBeTypeOf("function");
      if (reason === "失权") update({ self: null });
      if (reason === "换座") update({ self: start(1).self, viewerSeat: 1 });
      if (reason === "换账号") update({ preferenceKey: "b" });
      if (reason === "离线")
        update({ seats: [{ name: "甲", offline: true }, { name: "乙" }, { name: "丙" }] });
      if (early) deny();
      update(initial);
      if (!early) deny();
      api.send(true);
      expect(writes()).toHaveLength(1);
      expect(api.active.value).toBe(false);
      update({ version: 9 });
      api.send(true);
      expect(writes()).toHaveLength(2);
      expect(writes()[1]?.[1]).toMatchObject({
        expectedVersion: 9,
        action: { type: "double", yes: true },
      });
    }
  });

  it.each(["double", "pass"] as const)("%s 也不能借旧帧解除提交锁", (type) => {
    const { api, update, writes } = sameTable(
      type === "double"
        ? { phase: "double", actor: null }
        : { table: { seat: 2, cards: [46] }, played: [46], counts: [17, 17, 19] },
    );
    api.send(false);
    update({ version: 7, busy: true });
    update({ version: 8, busy: false });
    api.send(false);
    expect(writes()).toHaveLength(1);
    expect(writes()[0]?.[1].action).toEqual(type === "double" ? { type, yes: false } : { type });
  });
});

describe("斗地主离线与公开终局", () => {
  it("只禁本人离线时的操作，重连不清掉原有待确认请求", () => {
    const online = [{ name: "甲" }, { name: "乙", offline: true }, { name: "丙" }];
    const offline = [{ name: "甲", offline: true }, { name: "乙" }, { name: "丙" }];
    const { api, play, update, writes } = sameTable({ seats: online });
    api.key({ detail: 0 }, 0);
    expect(api.chosen.value).toEqual([45]);
    update({ seats: offline });
    expect(api.active.value).toBe(false);
    expect(api.chosen.value).toEqual([]);
    play();
    update({ phase: "double", actor: null });
    api.send(false);
    expect(writes()).toHaveLength(0);
    update({ seats: online });
    api.send(false);
    expect(writes()).toHaveLength(1);
    update({ seats: offline });
    update({ seats: online });
    api.send(true);
    expect(writes()).toHaveLength(1);
  });

  const base: DView = {
    ...start(),
    phase: "play",
    actor: 0,
    landlord: 0,
    counts: [20, 17, 17],
    self: { seat: 0, hand: [...hand, ...bottom], choice: null },
    viewerSeat: 0,
    preferenceKey: "preview-a",
  };
  const before = advanceD(base, "春天回放", false);
  const finish = advanceD(base, "春天回放", true);

  function visiblePage() {
    vi.stubGlobal("document", { hidden: false });
    vi.stubGlobal("window", { matchMedia: () => ({ matches: false }) });
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
  }

  it("同一席位 0 从 62 到 63 版终局，只播一次公开春天且不保留手牌", () => {
    const { api, update } = sameTable(before);
    visiblePage();
    update(finish);
    expect(api.effect.value).toBe("spring");
    expect(api.hand.value).toEqual([]);
    expect(api.active.value).toBe(false);
    api.stopMotion();
    update(finish);
    expect(api.effect.value).toBeUndefined();
    update(before);
    update(finish);
    expect(api.effect.value).toBeUndefined();
  });

  it("跳版、换局、转观战、换席、偏好不明及非终局不触发春天", () => {
    const cases: [DView, DView][] = [
      [before, { ...finish, version: 64 }],
      [before, { ...finish, gameId: "next" }],
      [before, { ...finish, viewerSeat: 1 }],
      [before, { ...finish, preferenceKey: "preview-b" }],
      [before, { ...finish, phase: "play" }],
      [{ ...before, self: null }, finish],
      [
        { ...before, preferenceKey: "" },
        { ...finish, preferenceKey: "" },
      ],
    ];
    const observer = { ...finish };
    delete observer.viewerSeat;
    cases.push([before, observer]);
    const tables = cases.map(([from, to]) => ({ ...sameTable(from), to }));
    visiblePage();
    for (const [i, { api, replace, to }] of tables.entries()) {
      const applied = replace(to);
      expect(applied).toStrictEqual(to);
      if (to === observer) expect(Object.hasOwn(applied, "viewerSeat")).toBe(false);
      expect(api.effect.value, `春天反例 ${i + 1}`).toBeUndefined();
    }
  });
});

describe("斗地主本人未出牌数", () => {
  it("明示底牌只能由地主打出，累计打出的底牌不能多于地主已减张数", () => {
    expect(countUnplayed(after([53], [17, 16, 20], [53], 1))).toBeNull();
    // 地主已减一张也不能让农民在上一手打出底牌。
    expect(countUnplayed(after([46, 53], [17, 16, 19], [53], 1))).toBeNull();
    // 上一手无底牌，仍检查累计明示底牌的张数。
    expect(countUnplayed(after([53, 52, 46], [17, 15, 19], [46], 1))).toBeNull();
    expect(countUnplayed(after([53], [17, 17, 19], [53], 2))?.[0]).toBe(0);
    expect(countUnplayed(after([53, 46], [17, 16, 19], [46], 1))?.[0]).toBe(0);
  });

  it("按大王到 3 排列，底牌随地主手牌扣一次，农民视角仍保留", () => {
    expect(points.join(" ")).toBe("大王 小王 2 A K Q J 10 9 8 7 6 5 4 3");
    const farmer = countUnplayed(start());
    const owner = countUnplayed(start(2));
    expect(farmer).toEqual([1, 1, 4, 2, 4, 4, 4, 4, 4, 4, 4, 1, 0, 0, 0]);
    expect(owner).toEqual([0, 0, 3, 2, 4, 4, 4, 4, 4, 4, 4, 1, 0, 0, 0]);
    expect(farmer?.reduce((a, b) => a + b)).toBe(37);
    expect(owner?.reduce((a, b) => a + b)).toBe(34);
  });

  it("本人打 A 后仍为 2，对方再打 A 变 1，过牌、等待及重收同版均不扣", () => {
    const a = after([44], [16, 17, 20], [44], 0);
    const b = after([44, 46], [16, 16, 20], [46], 1);
    expect(countUnplayed(a)).toEqual(countUnplayed(start()));
    expect(countUnplayed(b)?.[3]).toBe(1);
    for (const v of [structuredClone(b), { ...b, busy: true }, { ...b, table: null, version: 9 }])
      expect(countUnplayed(v)).toEqual(countUnplayed(b));
    expect(countUnplayed({ ...a, busy: false })?.[3]).toBe(2);
  });

  it("同点数按不同实体扣，累计含顺子、炸弹及已打出的底牌，中途重建一致", () => {
    const run = [16, 20, 24, 28, 32];
    const bomb = [36, 37, 38, 39];
    const a = after(run, [17, 17, 15], run, 2);
    expect(countUnplayed(a)?.slice(6, 11)).toEqual([3, 3, 3, 3, 3]);
    const b = after([...run, ...bomb], [17, 13, 15], bomb, 1);
    expect(countUnplayed(b)?.[5]).toBe(0);
    const c = after([...run, ...bomb, 52, 53], [17, 13, 13], [52, 53], 2);
    expect(countUnplayed(structuredClone(c))).toEqual([
      0, 0, 4, 2, 4, 0, 3, 3, 3, 3, 3, 1, 0, 0, 0,
    ]);
    expect(countUnplayed({ ...start(), gameId: "next" })?.slice(0, 2)).toEqual([1, 1]);
  });

  it("叫抢等待定地主，旁观、资料缺失和仅有上一手时不显示数字", () => {
    for (const phase of ["call", "rob"] as const) {
      const bid = { ...start(), phase, landlord: null, bottom: null, counts: [17, 17, 17] };
      expect(inspectUnplayed(bid)).toBe("等待定地主");
      expect(countUnplayed(bid)).toBeNull();
    }
    const v = after([46, 47], [17, 15, 20], [46, 47], 1);
    const missing = start();
    delete missing.played;
    expect(countUnplayed(missing)).toBeNull();
    expect(countUnplayed({ ...v, self: null })).toBeNull();
    expect(countUnplayed({ ...v, played: [] })).toBeNull();
    expect(countUnplayed({ ...v, played: [46, 48] })).toBeNull();
  });

  it("开打前也拒绝错误归属、越界、重复、张数和总数矛盾", () => {
    for (const patch of [
      { bottom: null },
      { bottom: [0, 52, 53] },
      { bottom: [52, 52, 48] },
      { counts: [17, 18, 19] },
      { counts: [16, 17, 20] },
      { counts: [17, 17, 19], played: [46] },
      { self: { seat: 0, hand: [...hand.slice(1), 45], choice: null } },
      { self: { seat: 0, hand: [...hand.slice(1), 54], choice: null } },
    ]) {
      expect(countUnplayed({ ...start(), ...patch })).toBeNull();
    }
    expect(countUnplayed({ ...start(2), bottom: [50, 52, 53] })).toBeNull();
    const v = after([46, 47], [17, 15, 20], [46, 47], 1);
    for (const played of [
      [46, 46],
      [45, 47],
      [46, -1],
      [46, 46.5],
    ])
      expect(countUnplayed({ ...v, played })).toBeNull();
  });
});

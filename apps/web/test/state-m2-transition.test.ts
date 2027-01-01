import { sichuanEngine as engine } from "@odysseia/mahjong";
import { expect, it, vi } from "vitest";
import { createSSRApp, effectScope, nextTick, type Ref, shallowReactive, ssrContextKey } from "vue";
import MahjongTable from "../src/MahjongTable.vue";
import { countSichuan } from "../src/sichuan-visible.js";
import type { MAction, MahjongView } from "../src/table-views.js";
import { useTableCounter } from "../src/table-visual.js";
import { m2Frames, toM2View } from "./state-m2.js";

interface TableApi {
  mine: Ref<MahjongView["mine"]>;
  enabled: Ref<boolean>;
  urgent: Ref<boolean>;
  rejected: Ref<boolean>;
  status: Ref<string>;
  options: Ref<MAction[]>;
  buttons: Ref<MAction[]>;
  current: Ref<MAction | undefined>;
  picked: Ref<string | undefined>;
  ids: Ref<number[]>;
  highlighted: Ref<readonly number[]>;
  select(action: MAction): void;
  pickTile(tile: number): void;
  submit(): void;
}

// 原样执行既有样本，不替换引擎裁决。只将真实 project 的映射结果交给组件。
function transitionFrames() {
  const reduce = vi.spyOn(engine, "reduce");
  try {
    const frames = m2Frames();
    const continued = frames[11];
    const winner = frames[12];
    const observer = frames[13];
    if (!continued || !winner || !observer || winner.viewerSeat !== 2) {
      throw Error("缺少四川首胡后续局与观战帧");
    }

    const seat = winner.viewerSeat;
    const beforeDiscard = reduce.mock.calls.find(
      ([, command]) => command.seat === 1 && command.action.kind === "discard",
    );
    const beforeWin = reduce.mock.calls.find(
      ([, command]) =>
        command.seat === seat &&
        command.action.kind === "respond" &&
        command.action.choice.kind === "win",
    );
    if (!beforeDiscard || !beforeWin) throw Error("缺少真实出牌或首胡动作");

    const waiting = toM2View(engine.project(beforeDiscard[0], seat), seat, beforeDiscard[2].now);
    const responding = toM2View(engine.project(beforeWin[0], seat), seat, beforeWin[2].now);

    if (!waiting.mine || !responding.mine || winner.mine !== null) {
      throw Error("首胡前后缺少对应席位的授权投影");
    }
    return { waiting, responding, winner, continued, observer };
  } finally {
    reduce.mockRestore();
  }
}

const sample = transitionFrames();

// 与既有 table-p2.test.ts 一致，复用已编译的 Vue setup。
// 计数器使用当前组件的实际本人资格和紧急状态，不手工设置权限。
function mountTable(initial: MahjongView) {
  const props = shallowReactive({ view: initial });
  const emit = vi.fn();
  const app = createSSRApp({});
  app.provide(ssrContextKey, {});
  const scope = effectScope();
  const setup: unknown = Reflect.get(MahjongTable, "setup");
  if (typeof setup !== "function") throw Error("缺少麻将组件 setup");

  const mounted = app.runWithContext(() =>
    scope.run(() => {
      const api = setup(props, { emit, expose: () => {} }) as TableApi;
      const counter = useTableCounter({
        game: "M2",
        get gameId() {
          return props.view.gameId;
        },
        get seat() {
          return props.view.viewerSeat;
        },
        get preferenceKey() {
          return props.view.preferenceKey;
        },
        get player() {
          return api.mine.value !== null;
        },
        get urgent() {
          return api.urgent.value;
        },
      });
      return { api, counter };
    }),
  );
  if (!mounted) throw Error("麻将组件实例初始化失败");

  return {
    ...mounted,
    emit,
    update(view: MahjongView) {
      props.view = view;
    },
    writes: () => emit.mock.calls.filter(([event]) => event === "submit"),
    stop: () => scope.stop(),
  };
}

function expectReadOnly(table: ReturnType<typeof mountTable>) {
  const { api, counter } = table;
  expect(api.mine.value).toBeNull();
  expect(api.enabled.value).toBe(false);
  expect(api.status.value).toBe("仅查看公开牌桌");
  expect(api.options.value).toEqual([]);
  expect(api.buttons.value).toEqual([]);
  expect(api.current.value).toBeUndefined();
  expect(api.picked.value).toBeUndefined();
  expect(api.ids.value).toEqual([]);
  expect(api.highlighted.value).toEqual([]);
  expect(api.rejected.value).toBe(false);
  expect(counter.available.value).toBe(false);
  expect(counter.enabled.value).toBe(false);
  expect(counter.expanded.value).toBe(false);
}

it("M2-R2 同一席位首胡，未提交的胡牌选择和本人换牌记录立即失效", async () => {
  const { responding, winner, observer } = sample;
  const table = mountTable(responding);
  try {
    const { api } = table;
    expect(responding.gameId).toBe(winner.gameId);
    expect(responding.viewerSeat).toBe(winner.viewerSeat);
    expect(winner.version).toBe(responding.version + 1);
    expect(api.mine.value?.sent).toHaveLength(3);
    expect(api.mine.value?.received).toHaveLength(3);
    expect(api.enabled.value).toBe(true);

    const win = api.buttons.value.find((a) => a.kind === "respond" && a.choice.kind === "win");
    if (!win) throw Error("真实响应窗未提供胡牌动作");
    const tile = api.mine.value?.hand.concealed[0];
    if (tile === undefined) throw Error("首胡前缺少本人手牌");

    api.select(win);
    expect(api.current.value).toEqual(win);
    expect(api.picked.value).toBeDefined();

    table.update(winner);
    expectReadOnly(table);
    await nextTick();
    expectReadOnly(table);

    api.select(win);
    api.pickTile(tile);
    api.submit();
    expectReadOnly(table);
    expect(table.writes()).toHaveLength(0);

    // 迟到的旧版本不能重新展示已失效的本人视图。
    table.update(responding);
    expect(api.mine.value).toBeNull();
    expect(api.enabled.value).toBe(false);
    expect(api.status.value).toBe("等待同步");
    api.submit();
    expect(table.writes()).toHaveLength(0);

    table.update(winner);
    expectReadOnly(table);
    table.update(observer);
    expectReadOnly(table);
  } finally {
    table.stop();
  }
});

it("M2-R2 胡牌请求发出后进入只读，迟到拒绝不能恢复提交资格", async () => {
  const { responding, winner } = sample;
  const table = mountTable(responding);
  try {
    const { api } = table;
    const win = api.buttons.value.find((a) => a.kind === "respond" && a.choice.kind === "win");
    if (!win) throw Error("真实响应窗未提供胡牌动作");

    api.select(win);
    api.submit();
    expect(table.writes()).toHaveLength(1);
    const request = table.writes()[0];
    expect(request?.[1]).toEqual({
      gameId: responding.gameId,
      expectedVersion: responding.version,
      action: win,
    });
    const reject: unknown = request?.[2];
    if (typeof reject !== "function") throw Error("缺少明确拒绝回调");

    table.update(winner);
    expectReadOnly(table);
    reject();
    await nextTick();
    expectReadOnly(table);

    api.select(win);
    api.submit();
    expect(table.writes()).toHaveLength(1);
    expectReadOnly(table);
  } finally {
    table.stop();
  }
});

it("M2-R2 首胡席丢失计数资格，其他在局席继续依据同一公开记录计数", async () => {
  const { waiting, winner, continued } = sample;
  const table = mountTable(waiting);
  try {
    const { api, counter } = table;
    expect(waiting.viewerSeat).toBe(winner.viewerSeat);
    expect(waiting.stage).toBe("turn");
    expect(api.mine.value?.sent).toHaveLength(3);
    expect(api.mine.value?.received).toHaveLength(3);
    expect(api.urgent.value).toBe(false);
    expect(counter.available.value).toBe(true);

    counter.toggle();
    expect(counter.enabled.value).toBe(true);
    expect(counter.expanded.value).toBe(true);
    expect(countSichuan(waiting)?.[0]).toBe(3);

    // 模拟重连直接收到首胡后的新投影，不能依赖中途响应窗替其收起面板。
    table.update(winner);
    expectReadOnly(table);
    counter.toggle();
    counter.fold();
    expectReadOnly(table);
    await nextTick();
    expectReadOnly(table);

    expect(continued.gameId).toBe(winner.gameId);
    expect(continued.version).toBe(winner.version);
    expect(continued.viewerSeat).toBe(0);
    expect(continued.mine).not.toBeNull();
    expect(continued.stage).toBe("turn");
    expect(continued.actor).toBe(3);
    expect(continued.batches).toEqual([{ kind: "discard", wins: [{ seat: 2 }] }]);
    expect(continued.river).toEqual(winner.river);
    expect(continued.melds).toEqual(winner.melds);

    const visible = countSichuan(continued);
    const expected = Array<number>(27).fill(0);
    expected[0] = 3;
    expected[12] = 1;
    expect(visible).toEqual(expected);

    // 新受众只能依据自己的授权投影重新建立操作与计数资格。
    table.update(continued);
    await nextTick();
    expect(api.mine.value).toEqual(continued.mine);
    expect(counter.available.value).toBe(true);
    expect(counter.enabled.value).toBe(false);
    expect(counter.expanded.value).toBe(false);
    expect(api.current.value).toBeUndefined();
    expect(table.writes()).toHaveLength(0);
  } finally {
    table.stop();
  }
});

import { afterEach, expect, it, vi } from "vitest";
import { createSSRApp, effectScope, h, reactive } from "vue";
import { renderToString } from "vue/server-renderer";
import TableSeat from "../src/TableSeat.vue";
import TableTools from "../src/TableTools.vue";
import { seatClock, type ToolOptions, useTableCounter } from "../src/table-visual.js";

const scopes: ReturnType<typeof effectScope>[] = [];
afterEach(() => {
  for (const scope of scopes.splice(0)) scope.stop();
  vi.unstubAllGlobals();
});

const base: ToolOptions = {
  game: "M1",
  gameId: "fixture-round",
  seat: 0,
  player: true,
  preferenceKey: "fixture-A",
};

function setup(options = base) {
  const props = reactive({ ...options });
  const scope = effectScope();
  scopes.push(scope);
  const counter = scope.run(() => useTableCounter(props));
  if (!counter) throw Error("缺少记牌器");
  return { ...counter, props };
}

function memory() {
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
  });
  return data;
}

it("按账号和玩法只保存开关，收起保留入口，关闭后不挂载内容", () => {
  const data = memory();
  const c = setup();
  expect(c.enabled.value).toBe(false);
  c.toggle();
  expect(c.expanded.value).toBe(true);
  c.fold();
  expect(c.expanded.value).toBe(false);
  expect(c.enabled.value).toBe(true);
  expect(setup().enabled.value).toBe(true);
  expect(setup({ ...base, preferenceKey: "fixture-B" }).enabled.value).toBe(false);
  for (const game of ["D1", "M2", "X1"] as const) {
    expect(setup({ ...base, game }).enabled.value).toBe(false);
  }
  expect([...data.values()]).toEqual(["1"]);
  expect([...data.keys()].join()).not.toContain(base.gameId);
  c.fold();
  c.toggle();
  expect(c.expanded.value).toBe(false);
  expect(setup().enabled.value).toBe(false);
});

it("换座、换局、急需应答、换账号或失权不会沿用已展开面板", () => {
  memory();
  const c = setup();
  c.toggle();
  c.props.seat = 1;
  expect(c.expanded.value).toBe(false);
  c.fold();
  expect(c.expanded.value).toBe(true);
  c.props.gameId = "next";
  expect(c.expanded.value).toBe(false);
  c.fold();
  c.props.urgent = true;
  c.fold();
  expect(c.expanded.value).toBe(false);
  c.props.urgent = false;
  expect(c.expanded.value).toBe(false);
  c.fold();
  c.props.player = false;
  c.toggle();
  expect(c.enabled.value).toBe(false);
  expect(c.expanded.value).toBe(false);
  c.props.player = true;
  expect(c.enabled.value).toBe(true);
  expect(c.expanded.value).toBe(false);
  c.fold();
  c.props.preferenceKey = "fixture-B";
  expect(c.enabled.value).toBe(false);
  expect(c.expanded.value).toBe(false);
  c.props.preferenceKey = base.preferenceKey;
  c.props.game = "M2";
  expect(c.enabled.value).toBe(false);
});

it("两位玩家互换开关，跨标签只刷新相同偏好，关闭立即收起", () => {
  const data = memory();
  const a = setup();
  const b = setup({ ...base, preferenceKey: "fixture-B", seat: 2 });
  a.toggle();
  expect([a.expanded.value, b.enabled.value]).toEqual([true, false]);
  const [key] = data.keys();
  if (!key) throw Error("没有保存开关");
  b.toggle();
  b.sync(key);
  expect(b.expanded.value).toBe(true);
  data.set(key, "0");
  a.sync(key);
  expect([a.expanded.value, a.enabled.value, b.enabled.value]).toEqual([false, false, true]);
  expect(setup().enabled.value).toBe(false);
  expect(setup(b.props).enabled.value).toBe(true);
});

it("无本人权限、无有效局次、席号越界和象棋均不能开启记牌器", () => {
  const data = memory();
  for (const options of [
    { ...base, player: false },
    { ...base, gameId: "" },
    { ...base, seat: -1 },
    { ...base, game: "D1" as const, seat: 3 },
    { ...base, game: "X1" as const },
  ]) {
    const c = setup(options);
    c.toggle();
    c.fold();
    expect(c.available.value || c.expanded.value || c.enabled.value).toBe(false);
  }
  expect(data.size).toBe(0);
});

it("本机存储抛错仍可用，同一会话保留开关；无命名空间不共享", () => {
  const fail = () => {
    throw Error("不可用");
  };
  vi.stubGlobal("localStorage", { getItem: fail, setItem: fail });
  const options = { ...base, preferenceKey: "fixture-unavailable" };
  const c = setup(options);
  c.toggle();
  expect(c.expanded.value).toBe(true);
  expect(setup(options).enabled.value).toBe(true);
  expect(setup({ ...options, game: "M2" }).enabled.value).toBe(false);
  const anonymous = setup({ ...base, preferenceKey: undefined });
  anonymous.toggle();
  expect(anonymous.enabled.value).toBe(true);
  expect(setup({ ...base, preferenceKey: undefined }).enabled.value).toBe(false);
});

it("旁观、象棋和未开启时均不调用记牌插槽", async () => {
  memory();
  const slot = vi.fn(() => "测试计数");
  for (const options of [base, { ...base, player: false }, { ...base, game: "X1" as const }]) {
    const html = await renderToString(
      createSSRApp(() => h(TableTools, options, { default: slot })),
    );
    expect(html).not.toContain("记牌器");
    expect(html).not.toContain("测试计数");
  }
  expect(slot).not.toHaveBeenCalled();
});

it("座位计时不猜总时长，保持零值，头像拒绝非授权来源", async () => {
  expect(seatClock(61, 120)).toEqual({ text: "01:01", percent: (61 / 120) * 100 });
  expect(seatClock(0, 30)).toEqual({ text: "0", percent: 0 });
  expect(seatClock(4, 0)?.percent).toBeNull();
  expect(seatClock(null, 30)).toBeNull();
  const html = await renderToString(
    createSSRApp(() =>
      h(TableSeat, {
        seat: 0,
        active: true,
        seconds: 0,
        duration: 30,
        player: { name: "澄海", avatar: "https://example.invalid/unknown", offline: true },
      }),
    ),
  );
  expect(html).toContain("澄海");
  expect(html).toContain("离线");
  expect(html).not.toContain("example.invalid");
});

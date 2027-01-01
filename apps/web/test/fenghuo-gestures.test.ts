import { afterEach, describe, expect, it, vi } from "vitest";
import { effectScope, nextTick, ref } from "vue";
import { useInspectGesture, useOrderDrag } from "../src/fenghuo/gestures.js";

// 直接驱动 Vue 组件的手势处理器。坐标命中和触屏滑动另由浏览器验证。
function mount() {
  const tap = vi.fn(),
    inspect = vi.fn(),
    preview = vi.fn(),
    leave = vi.fn();
  const gestureKey = ref("甲");
  const scope = effectScope();
  const handlers = scope.run(() =>
    useInspectGesture(() => gestureKey.value, { tap, inspect, preview, leave }),
  );
  if (!handlers) throw new Error("缺少手势处理器");
  const invoke = (name: keyof typeof handlers, overrides: Partial<PointerEvent> = {}) => {
    handlers[name]({
      pointerId: 1,
      pointerType: "touch",
      isPrimary: true,
      button: 0,
      clientX: 100,
      clientY: 50,
      detail: 1,
      stopPropagation: () => {},
      ...overrides,
    });
  };
  return { invoke, tap, inspect, preview, gestureKey, stop: () => scope.stop() };
}
afterEach(() => vi.useRealTimers());

describe("烽火三国 · 说明与实际操作分离", () => {
  it("观星在本人窗口内跨牌松手才移动，滑出、取消、查看详情或换窗均不落位", () => {
    const scope = effectScope();
    const key = ref<string | undefined>("甲");
    const move = vi.fn();
    const gestures = scope.run(() => useOrderDrag(() => key.value, move));
    if (!gestures) throw new Error("缺少排序手势");
    const children = [0, 55].map((left) => ({
      getBoundingClientRect: () => ({ left, right: left + 50, top: 0, bottom: 60 }),
    }));
    const event = {
      currentTarget: { parentElement: { children }, setPointerCapture: vi.fn() },
      isPrimary: true,
      button: 0,
      clientX: 20,
      clientY: 20,
      pointerId: 1,
    } as unknown as PointerEvent;
    const end = { clientX: 80, clientY: 20, pointerId: 1 };
    gestures.start(event, 0);
    gestures.drop(event);
    gestures.start(event, 0);
    gestures.drop({ ...end, clientY: 90 });
    gestures.start(event, 0);
    gestures.cancel();
    gestures.drop(end);
    gestures.start(event, 0);
    key.value = undefined;
    gestures.drop(end);
    key.value = "乙";
    gestures.start(event, 0);
    key.value = "丙";
    gestures.drop(end);
    expect(move).not.toHaveBeenCalled();
    gestures.start(event, 0);
    gestures.locate(end);
    expect(gestures.over.value).toBe(1);
    gestures.drop(end);
    gestures.drop(end);
    expect(move.mock.calls).toEqual([[0, 1]]);
    expect(gestures.over.value).toBe(-1);
    scope.stop();
  });
  it("长按抬手不选牌，随后轻点与键盘激活仍可用", () => {
    vi.useFakeTimers();
    const m = mount();
    m.invoke("pointerdown");
    vi.advanceTimersByTime(449);
    expect(m.inspect).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    m.invoke("pointerup");
    m.invoke("click");
    expect(m.inspect).toHaveBeenCalledTimes(1);
    expect(m.tap).not.toHaveBeenCalled();
    m.invoke("pointerdown");
    m.invoke("pointerup");
    m.invoke("click");
    m.invoke("click", { detail: 0 });
    expect(m.tap).toHaveBeenCalledTimes(2);
    m.stop();
  });
  it("拖动、抬起时偏移、系统取消和跨窗抬手均不操作", async () => {
    vi.useFakeTimers();
    const m = mount();
    for (const event of ["pointermove", "pointerup", "pointercancel", "pointerleave"] as const) {
      m.invoke("pointerdown");
      m.invoke(event, { clientX: 120 });
      vi.advanceTimersByTime(700);
      m.invoke("click");
    }
    m.invoke("pointerdown");
    m.gestureKey.value = "乙";
    await nextTick();
    vi.advanceTimersByTime(700);
    m.invoke("pointerup");
    m.invoke("click");
    expect(m.tap).not.toHaveBeenCalled();
    expect(m.inspect).not.toHaveBeenCalled();
    m.stop();
  });
  it("鼠标悬停仅速览，触屏进入及卸载均不触发提示或操作", () => {
    vi.useFakeTimers();
    const m = mount();
    m.invoke("pointerenter");
    expect(m.preview).not.toHaveBeenCalled();
    m.invoke("pointerenter", { pointerType: "mouse" });
    expect(m.preview).toHaveBeenCalledOnce();
    m.invoke("pointerdown");
    m.stop();
    vi.advanceTimersByTime(700);
    expect(m.tap).not.toHaveBeenCalled();
    expect(m.inspect).not.toHaveBeenCalled();
  });
});

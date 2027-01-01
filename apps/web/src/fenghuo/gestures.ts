import { onScopeDispose, ref, watch } from "vue";

type Sample = Pick<PointerEvent, "pointerId" | "clientX" | "clientY">;
type Events = { tap: () => void; inspect: () => void; preview: () => void; leave: () => void };

// 只在本人的观星排牌行捕获指针。轻点、长按仍交给原有查阅手势。
export function useOrderDrag(
  windowId: () => string | undefined,
  move: (from: number, to: number) => void,
) {
  const over = ref(-1);
  let drag: { id: number; x: number; from: number; row: HTMLElement } | undefined;
  function cancel() {
    drag = undefined;
    over.value = -1;
  }
  function start(event: PointerEvent, from: number) {
    cancel();
    if (!windowId() || !event.isPrimary || event.button !== 0) return;
    const card = event.currentTarget as HTMLElement;
    if (!card.parentElement) return;
    card.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, x: event.clientX, from, row: card.parentElement };
  }
  function locate(event: Sample) {
    if (!drag || event.pointerId !== drag.id) return;
    over.value =
      Math.abs(event.clientX - drag.x) <= 9
        ? -1
        : Array.from(drag.row.children).findIndex((c) => {
            const box = c.getBoundingClientRect();
            return (
              event.clientX >= box.left &&
              event.clientX <= box.right &&
              event.clientY >= box.top &&
              event.clientY <= box.bottom
            );
          });
  }
  function drop(event: Sample) {
    if (!drag || event.pointerId !== drag.id) return;
    locate(event);
    if (over.value >= 0 && drag.from !== over.value) move(drag.from, over.value);
    cancel();
  }
  watch(windowId, cancel, { flush: "sync" });
  onScopeDispose(cancel);
  return { over, start, locate, drop, cancel };
}

export function useInspectGesture(windowId: () => string | undefined, events: Events) {
  let pointer: { id: number; x: number; y: number } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancelled = false;
  function cancel() {
    clearTimeout(timer);
    pointer = undefined;
    cancelled = true;
  }
  function pointerdown(event: Sample & Pick<PointerEvent, "isPrimary" | "button">) {
    if (!event.isPrimary || event.button !== 0) return cancel();
    cancelled = false;
    pointer = { id: event.pointerId, x: event.clientX, y: event.clientY };
    clearTimeout(timer);
    timer = setTimeout(() => {
      cancel();
      events.inspect();
    }, 450);
  }
  function pointermove(event: Sample) {
    if (
      pointer?.id === event.pointerId &&
      Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) > 9
    )
      cancel();
  }
  function pointerup(event: Sample) {
    pointermove(event);
    clearTimeout(timer);
    pointer = undefined;
  }
  function click(event: Pick<MouseEvent, "detail" | "stopPropagation">) {
    event.stopPropagation();
    // 键盘激活没有前置触点。长按、滑动或跨操作窗口抬手都不能变成选择。
    if (!cancelled || event.detail === 0) events.tap();
  }
  function pointerleave() {
    if (pointer) cancel();
    events.leave();
  }
  function pointerenter(event: Pick<PointerEvent, "pointerType">) {
    if (event.pointerType === "mouse") events.preview();
  }
  watch(windowId, cancel, { flush: "sync" });
  onScopeDispose(cancel);
  return {
    pointerenter,
    pointerleave,
    pointerdown,
    pointermove,
    pointerup,
    pointercancel: cancel,
    click,
  };
}

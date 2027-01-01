import { computed, type InjectionKey, nextTick, ref, useTemplateRef, watch } from "vue";
import type { useSound } from "./sound.js";

export interface ToolOptions {
  game: "D1" | "M1" | "M2" | "X1";
  gameId: string;
  player: boolean;
  preferenceKey?: string | undefined;
  seat?: number | undefined;
  urgent?: boolean | undefined;
}

// 父层可 provide(tableSoundKey, useSound())，存储不可写时也共享同一个静音状态。
export const tableSoundKey: InjectionKey<ReturnType<typeof useSound>> = Symbol("牌桌声音");
export const motionKey = "odysseia.table.reduce.v1";

// 只对写入失败的开关做内存降级，不留牌局、座位、头像或计数。
const temporary = new Map<string, boolean>();
export function readFlag(key: string) {
  if (temporary.has(key)) return temporary.get(key) === true;
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}
export function writeFlag(key: string, value: boolean) {
  try {
    localStorage.setItem(key, value ? "1" : "0");
    temporary.delete(key);
    return true;
  } catch {
    temporary.set(key, value);
    return false;
  }
}

export function useTableCounter(props: ToolOptions) {
  const available = computed(
    () =>
      props.player === true &&
      (props.game === "D1" || props.game === "M1" || props.game === "M2") &&
      !!props.gameId &&
      (props.seat === undefined ||
        (Number.isInteger(props.seat) &&
          props.seat >= 0 &&
          props.seat < (props.game === "D1" ? 3 : 4))),
  );
  const key = computed(() => {
    const scope = props.preferenceKey;
    // 缺少脱敏命名空间时仅在这次挂载内可用，不使用公共“访客”键。
    if (!available.value || !scope?.trim() || /^\d+$/.test(scope.trim())) return null;
    return `odysseia.table.counter.v1.${props.game}.${scope}`;
  });
  const enabled = ref(false);
  const expanded = ref(false);
  const saved = ref(true);
  function reset() {
    expanded.value = false;
    enabled.value = !!key.value && readFlag(key.value);
    saved.value = !!key.value && !temporary.has(key.value);
  }
  watch(
    [
      () => props.game,
      () => props.preferenceKey,
      () => props.gameId,
      () => props.seat,
      () => props.player,
    ],
    reset,
    { flush: "sync", immediate: true },
  );
  watch(
    () => props.urgent,
    () => {
      expanded.value = false;
    },
    { flush: "sync" },
  );
  function toggle() {
    if (!available.value) return;
    enabled.value = !enabled.value;
    expanded.value = enabled.value && !props.urgent;
    saved.value = !!key.value && writeFlag(key.value, enabled.value);
  }
  function fold() {
    expanded.value = available.value && enabled.value && !props.urgent && !expanded.value;
  }
  function sync(changed: string | null) {
    if (key.value && (changed === null || changed === key.value)) reset();
  }
  return { available, enabled, expanded, saved, toggle, fold, sync };
}

export function seatClock(seconds?: number | null, duration?: number) {
  if (seconds == null || !Number.isFinite(seconds)) return null;
  const left = Math.max(0, Math.ceil(seconds));
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    text: left < 60 ? String(left) : `${pad(Math.floor(left / 60))}:${pad(left % 60)}`,
    percent:
      duration && Number.isFinite(duration) && duration > 0
        ? Math.min(100, (left / duration) * 100)
        : null,
  };
}

// 非模态浮层不接管桌面。指针转向牌桌时照常完成第一次操作。
export function useTablePopup() {
  const trigger = useTemplateRef<HTMLButtonElement>("trigger");
  const panel = useTemplateRef<HTMLElement>("panel");
  const open = ref(false);
  function close(restore = false) {
    open.value = false;
    if (restore) void nextTick().then(() => trigger.value?.focus({ preventScroll: true }));
  }
  watch(
    open,
    (visible, _, cleanup) => {
      if (!visible) return;
      function outside(event: Event) {
        const path = event.composedPath();
        if (
          panel.value &&
          !path.includes(panel.value) &&
          trigger.value &&
          !path.includes(trigger.value)
        )
          close();
      }
      document.addEventListener("pointerdown", outside, true);
      document.addEventListener("focusin", outside);
      cleanup(() => {
        document.removeEventListener("pointerdown", outside, true);
        document.removeEventListener("focusin", outside);
      });
      panel.value?.querySelector("button")?.focus({ preventScroll: true });
    },
    { flush: "post" },
  );
  return { open, trigger, close };
}

import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { TableFrame } from "./table-frame.js";

type Anchor = {
  game: string;
  version: number | string;
  chessWindow?: string;
  end: number | null;
  offset: number | undefined;
};

function valid(value: number) {
  return Number.isSafeInteger(value) && value >= 0;
}

// 仅记录公开时钟。以收帧时的单调时间换算截止，不累计定时器误差。
function anchor(f: TableFrame, at: number, last?: Anchor): Anchor | null {
  const { clock, view } = f;
  // 旋转和同窗重发不改变代次。平台停机恢复后重订阅，以新代逻辑余时为准。
  const game = JSON.stringify([f.game, view.gameId, f.epoch]);
  const chess = f.game === "x1" ? f.view : undefined;
  const version =
    f.game === "x1" ? (clock?.version ?? `${f.view.turn}:${f.view.line.length}`) : f.view.version;
  if (
    clock !== undefined &&
    (!clock ||
      !valid(clock.now) ||
      !valid(clock.version) ||
      clock.version !== version ||
      (clock.deadline !== null && !valid(clock.deadline)))
  )
    return null;
  const previous = last?.game === game ? last : undefined;
  if (
    previous &&
    typeof previous.version === "number" &&
    (typeof version !== "number" || version < previous.version)
  )
    return null;

  const now = clock?.now ?? chess?.now;
  const offset = now === undefined ? undefined : now - at;
  // 暂停帧之后，同窗迟到的旧秒数不能重新开放操作。
  if (previous?.version === version && previous.end === null) return previous;
  if (clock?.deadline === null || view.seconds === null)
    return { game, version, end: null, offset };
  if (!valid(view.seconds)) return null;
  const remaining = clock
    ? clock.deadline - clock.now
    : chess
      ? chess.clocks[chess.turn]
      : view.seconds * 1000;
  if (!Number.isFinite(remaining)) return null;
  // 求和、悔棋申请及拒绝会升版，但同一手的行棋主钟仍按原截止运行。
  const chessWindow =
    chess && clock ? `${chess.turn}:${chess.line.length}:${clock.deadline}` : undefined;
  const next = {
    game,
    version,
    ...(chessWindow !== undefined ? { chessWindow } : {}),
    end: at + Math.max(0, Math.min(view.seconds * 1000, remaining)),
    offset,
  };
  if (
    previous &&
    previous.end !== null &&
    (previous.version === version ||
      (chessWindow !== undefined && previous.chessWindow === chessWindow))
  ) {
    next.end = Math.min(previous.end, next.end);
    if (offset !== undefined && previous.offset !== undefined)
      next.offset = Math.max(previous.offset, offset);
  }
  return next;
}

export function useTableClock(source: () => TableFrame | null) {
  const seconds = ref<number | null>(null);
  const now = ref<number>();
  let last: Anchor | undefined;
  let current: Anchor | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let mounted = false;

  function tick() {
    clearTimeout(timer);
    const at = performance.now();
    const end = current?.end;
    const left = end == null ? 0 : Math.max(0, end - at);
    seconds.value = end === null ? null : Math.ceil(left / 1000);
    now.value = current?.offset === undefined ? undefined : Math.floor(at + current.offset);
    if (!mounted || !left) return;
    // 象棋答复与行棋主钟可能在不同的毫秒边界换秒。
    const frame = source();
    const expires = frame?.game === "x1" ? frame.view.pending?.expires : undefined;
    const reply = expires !== undefined && now.value !== undefined ? expires - now.value : 0;
    const delay = Math.min(left % 1000 || 1000, reply > 0 ? reply % 1000 || 1000 : 1000);
    timer = setTimeout(tick, Math.ceil(delay));
  }

  watch(
    source,
    (frame) => {
      current = frame && anchor(frame, performance.now(), last);
      if (current) last = current;
      tick();
    },
    { immediate: true },
  );
  onMounted(() => {
    mounted = true;
    tick();
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", tick);
  });
  onBeforeUnmount(() => {
    mounted = false;
    clearTimeout(timer);
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", tick);
  });

  // 即使后台节流或主线程繁忙导致换秒回调迟到，也在实际提交时再检查。
  function open(expires?: number) {
    const at = performance.now();
    if (current?.end == null || at >= current.end) return false;
    return expires === undefined || (current.offset !== undefined && at + current.offset < expires);
  }
  return { seconds, now, open };
}

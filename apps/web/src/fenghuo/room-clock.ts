import { onBeforeUnmount, onMounted, ref, watch } from "vue";

type Clock = { now: number; deadline: number | null };

// 只从本次同步的服务端逻辑毫秒取差值。换房、换局、换席时由宿主重建作用域。
export function useFenghuoSeconds(clock: () => Clock | null) {
  const seconds = ref<number | null>(null);
  let end: number | null = null;
  let mounted = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function tick() {
    clearTimeout(timer);
    const left = end === null ? null : Math.max(0, end - performance.now());
    seconds.value = left === null ? null : Math.ceil(left / 1000);
    if (mounted && left) timer = setTimeout(tick, Math.ceil(left % 1000 || 1000));
  }
  watch(
    clock,
    (value, old) => {
      if (value && value.deadline !== null) {
        const next = performance.now() + Math.max(0, value.deadline - value.now);
        // 同窗名单刷新不能补时。服务端改变截止（包括首次宽限）时按新值重新标定。
        end = old?.deadline === value.deadline && end !== null ? Math.min(end, next) : next;
      } else end = null;
      tick();
    },
    { immediate: true },
  );
  onMounted(() => {
    mounted = true;
    tick();
    document.addEventListener("visibilitychange", tick);
  });
  onBeforeUnmount(() => {
    mounted = false;
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", tick);
  });
  return seconds;
}

import { readFileSync } from "node:fs";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { getHeapStatistics } from "node:v8";
import { distribution } from "./mixed.mjs";

// 单次隔离试验的保护线，不能据此推断生产容量。PG、Redis 和宿主机由控制器另行保护。
export function protection(current, previous) {
  if (
    current.failures ||
    current.unexpectedDisconnects ||
    current.watchDisconnects ||
    current.watchInvalid
  )
    return "operation";
  if (current.heapUsed >= current.heapLimit * 0.85) return "heap";
  if (current.memoryLimit && current.memoryUsed >= current.memoryLimit * 0.85) return "memory";
  if (current.ackMs.p99 >= 2000 || current.watchAckMs?.p99 >= 2000) return "latency";
  if (current.loopP99Ms >= 500) return "loop";
  if (current.cpu >= 90 && previous?.cpu >= 90) return "cpu";
  return null;
}

function memory() {
  // 仅探测本容器统一层级，不读宿主进程列表或环境。
  try {
    const read = (name) => Number(readFileSync(`/sys/fs/cgroup/memory.${name}`, "utf8").trim());
    const used = read("current"),
      limit = read("max");
    return {
      memoryUsed: used,
      memoryLimit: Number.isSafeInteger(limit) && limit > 0 ? limit : null,
    };
  } catch {
    return { memoryUsed: null, memoryLimit: null };
  }
}

export function monitor(load) {
  const loop = monitorEventLoopDelay({ resolution: 20 });
  const windows = [];
  let stopped = null;
  let start = performance.now(),
    cpu = process.cpuUsage(),
    previous = load.counters();
  loop.enable();
  function capture(final = false) {
    const now = performance.now(),
      ms = now - start;
    if (final && ms < 1) return;
    const next = process.cpuUsage();
    const current = load.counters();
    const { heapUsed, rss } = process.memoryUsage();
    const sample = {
      ms: Math.ceil(ms),
      phase: current.phase,
      cpu: Math.round(((next.user + next.system - cpu.user - cpu.system) / (10 * ms)) * 100) / 100,
      heapUsed,
      heapLimit: getHeapStatistics().heap_size_limit,
      rss,
      ...memory(),
      loopMs: {
        n: loop.count,
        sum: loop.count ? (loop.mean * loop.count) / 1e6 : 0,
        mean: loop.count ? loop.mean / 1e6 : null,
        p50: loop.count ? loop.percentile(50) / 1e6 : null,
        p95: loop.count ? loop.percentile(95) / 1e6 : null,
        p99: loop.count ? loop.percentile(99) / 1e6 : null,
        max: loop.count ? loop.max / 1e6 : null,
      },
      loopP99Ms: loop.count ? Math.ceil(loop.percentile(99) / 10000) / 100 : null,
      online: current.online,
      connected: current.connected,
      watchOnline: current.watchOnline,
      watchConnected: current.watchConnected,
      totalConnected: current.connected + current.watchConnected,
      watchMessages: current.watchMessages - previous.watchMessages,
      watchBroadcasts: current.watchBroadcasts - previous.watchBroadcasts,
      watchDisconnects: current.watchDisconnects - previous.watchDisconnects,
      watchInvalid: current.watchInvalid - previous.watchInvalid,
      playing: current.playing,
      activePlayers: current.activePlayers,
      tables: current.tables,
      actions: current.actions - previous.actions,
      messages: current.messages - previous.messages,
      failures: current.failures - previous.failures,
      unexpectedDisconnects: current.unexpectedDisconnects - previous.unexpectedDisconnects,
      ackMs: distribution(load.takeTimings()),
      watchAckMs: distribution(load.takeWatchTimings()),
    };
    if (!final || ms >= 10000) stopped ??= protection(sample, windows.at(-1));
    else stopped ??= protection(sample);
    windows.push(sample);
    loop.reset();
    previous = current;
    cpu = next;
    start = now;
  }
  const timer = setInterval(capture, 10000);
  return {
    check() {
      if (stopped) throw Error("已触发隔离容量保护");
    },
    finish() {
      clearInterval(timer);
      capture(true);
      loop.disable();
      return { windows, stopped };
    },
  };
}

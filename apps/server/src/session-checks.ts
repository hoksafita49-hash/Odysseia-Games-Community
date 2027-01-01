// 只在本实例的本地会话终检期间登记。一次失效影响同一摘要的所有在途读取。
export function sessionChecks() {
  const pending = new Map<string, Set<AbortController>>();
  function invalidate(key: string) {
    const active = pending.get(key);
    if (active) for (const check of active) check.abort();
  }
  function watch(keys: string[]) {
    const check = new AbortController();
    for (const key of keys) {
      const active = pending.get(key) ?? new Set();
      active.add(check);
      pending.set(key, active);
    }
    return {
      signal: check.signal,
      current: () => !check.signal.aborted,
      close() {
        for (const key of keys) {
          const active = pending.get(key);
          if (active?.delete(check) && !active.size) pending.delete(key);
        }
      },
    };
  }
  return { invalidate, watch };
}

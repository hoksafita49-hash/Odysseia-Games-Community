import type { EntryStore } from "../src/friend-entry.js";

export function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

// 共用短期入口的内存存储。时间和账号映射由各用例提供，不访问 Discord 或外部存储。
export function entryMemory(now: () => number, account: EntryStore["account"]): EntryStore {
  const records = new Map<string, { value: string; until: number }>();
  const actors = new Map<string, string>();
  function read(key: string) {
    const row = records.get(key);
    return row && row.until > now() ? row.value : null;
  }
  return {
    async read(k) {
      return read(k);
    },
    async consume(k) {
      const v = read(k);
      records.delete(k);
      return v;
    },
    async put(k, value, seconds, onlyNew) {
      if (onlyNew && read(k) !== null) return false;
      records.set(k, { value, until: now() + seconds * 1000 });
      return true;
    },
    async account(actorId, verifiedGuild) {
      const key = await account(actorId, verifiedGuild);
      if (key) actors.set(key, actorId);
      return key;
    },
    async members(ids) {
      return ids.map((id) => actors.get(id) ?? "");
    },
  };
}

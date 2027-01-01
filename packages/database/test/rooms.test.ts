import type { Pool } from "pg";
import { expect, it } from "vitest";
import { type RoomChange, roomJournal } from "../src/rooms.js";

// 模拟单连接存储调用顺序。实际唯一约束由临时专库验证。
function switching(fault?: "抢位" | "失去回执") {
  const trace: string[] = [];
  async function query(sql: string, args: string[]) {
    const id = args?.[0];
    if (sql.startsWith("DELETE FROM private_seat")) trace.push("释放 " + id);
    if (sql.startsWith("INSERT INTO private_seat")) {
      trace.push("入席 " + id);
      if (fault === "抢位") return { rowCount: 0 };
    }
    if (sql.startsWith("INSERT INTO private_event")) trace.push("事件 " + id);
    if (["BEGIN", "COMMIT", "ROLLBACK"].includes(sql)) trace.push(sql);
    if (sql === "COMMIT" && fault === "失去回执") throw Error("未确认");
    return { rowCount: 1 };
  }
  const db = {
    connect: async () => ({ query, release: () => trace.push("归还") }),
  } as unknown as Pool;
  const change = (id: string): RoomChange => ({
    record: { id, revision: 2, snapshot: {} },
    members: id === "A" ? [] : [{ id: "player", seat: 0 }],
    receipts: [],
    event: {},
  });
  const journal = roomJournal(db);
  return { trace, run: () => journal.move?.(change("A"), change("B")) };
}

it("原房离开和目标原子入座共用事务，先移除旧席再校验新席", async () => {
  const t = switching();
  expect(await t.run()).toBe(true);
  expect(t.trace).toEqual([
    "BEGIN",
    "释放 A",
    "事件 A",
    "释放 B",
    "入席 B",
    "事件 B",
    "COMMIT",
    "归还",
  ]);
});

it("只有版本写入后数据库确认整桌席位未变才省略席位写入，事件和回执仍然提交", async () => {
  const trace: string[] = [];
  const members = [
    { id: "a", seat: 0 },
    { id: "b", seat: 2 },
  ];
  let same = true;
  const db = {
    connect: async () => ({
      release() {},
      async query(sql: string, args: unknown[]) {
        trace.push(
          sql
            .split(/[\s(]+/)
            .slice(0, 3)
            .join(" "),
        );
        if (sql.startsWith("UPDATE private_room")) {
          expect(sql).toContain("private_seat");
          expect(JSON.parse(String(args[3]))).toEqual({ a: 0, b: 2 });
          return { rowCount: 1, rows: [{ same }] };
        }
        return { rowCount: 1 };
      },
    }),
  } as unknown as Pool;
  const journal = roomJournal(db);
  const write = (revision: number) =>
    journal.save({
      record: { id: "room", revision, snapshot: {} },
      members,
      event: {},
      receipts: [{ owner: "a", actionId: "intent", digest: "act" }],
    });
  await write(5);
  expect(trace).toEqual([
    "BEGIN",
    "UPDATE private_room SET",
    "INSERT INTO private_receipt",
    "INSERT INTO private_event",
    "COMMIT",
  ]);
  same = false;
  trace.length = 0;
  await write(6);
  expect(trace.filter((q) => q.endsWith("private_seat"))).toEqual([
    "DELETE FROM private_seat",
    "INSERT INTO private_seat",
    "INSERT INTO private_seat",
  ]);
});
it("目标席位冲突时整笔回滚，未知提交结果不能声称换房失败", async () => {
  const t = switching("抢位");
  expect(await t.run()).toBe(false);
  expect(t.trace.slice(-2)).toEqual(["ROLLBACK", "归还"]);
  expect(t.trace).not.toContain("COMMIT");
  const unclear = switching("失去回执");
  await expect(unclear.run()).rejects.toThrow("未确认");
});

function seven(game: string, last: number) {
  const trace: string[] = [];
  const snapshot = {
    id: "A",
    revision: 2,
    format: `free-v2/${game}`,
    members: [{ id: "player", seat: last }],
    held: [] as RoomChange["members"],
  };
  const change = {
    record: { id: snapshot.id, revision: snapshot.revision, snapshot },
    members: structuredClone(snapshot.members),
    receipts: [],
    event: {},
  };
  const db = {
    query: async () => ({ rows: [{ ...change.record, bindings: change.members }] }),
    connect: async () => ({
      query: async (sql: string) => {
        trace.push(sql);
        return { rowCount: 1 };
      },
      release: () => trace.push("归还"),
    }),
  } as unknown as Pool;
  return { journal: roomJournal(db, "seven"), trace, snapshot, change };
}

it.each([
  ["x1", 2],
  ["d1", 3],
  ["m1", 4],
  ["m2", 4],
  ["fog", 4],
  ["fuse", 5],
  ["fh5", 5],
  ["fh8", 8],
] as const)("008 的 %s 房即使只剩一席也按本房规格 %i 限制读写", async (game, count) => {
  const good = seven(game, count - 1);
  await good.journal.save(good.change);
  expect(good.trace.slice(-2)).toEqual(["COMMIT", "归还"]);
  expect(await good.journal.load()).toEqual([good.change.record]);
  const bad = seven(game, count);
  await expect(bad.journal.save(bad.change)).rejects.toThrow("越界");
  await expect(bad.journal.load()).rejects.toThrow("越界");
  expect(bad.trace).toEqual(["BEGIN", "ROLLBACK", "归还"]);
});

it.each(["负数", "非整数", "未知规格", "同席", "同户", "错席", "缺保留席", "房号", "修订"])(
  "恢复或保存八席时拒绝%s，不遗留部分变更",
  async (why) => {
    const { change, snapshot, journal, trace } = seven("fh8", 7);
    if (why === "负数") change.members[0] = { id: "player", seat: -1 };
    if (why === "非整数") change.members[0] = { id: "player", seat: 0.5 };
    if (why === "未知规格") snapshot.format = "free-v2/fh6";
    if (why === "同席" || why === "同户") {
      const other = why === "同席" ? { id: "other", seat: 7 } : { id: "player", seat: 5 };
      change.members.push(other);
      snapshot.members.push(other);
    }
    if (why === "错席") snapshot.members[0] = { id: "player", seat: 6 };
    if (why === "缺保留席") snapshot.held.push({ id: "other", seat: 5 });
    if (why === "房号") snapshot.id = "B";
    if (why === "修订") snapshot.revision++;
    await expect(journal.save(change)).rejects.toThrow();
    await expect(journal.load()).rejects.toThrow();
    expect(trace).toEqual(["BEGIN", "ROLLBACK", "归还"]);
  },
);

it("008 的占席核对不依赖顺序，保留席参与唯一校验，空房只允许清理", async () => {
  const { change, snapshot, journal } = seven("m1", 3);
  const other = { id: "other", seat: 0 };
  change.members.unshift(other);
  snapshot.held.push(other);
  await journal.save(change);
  expect(await journal.load()).toEqual([change.record]);
  snapshot.members.length = snapshot.held.length = change.members.length = 0;
  await journal.save(change);
  await expect(journal.load()).rejects.toThrow("缺少占席");
});

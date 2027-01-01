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

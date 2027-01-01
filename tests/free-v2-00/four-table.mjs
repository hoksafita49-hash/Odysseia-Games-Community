import assert from "node:assert/strict";

// 仅限一次创建一桌的隔离实测。跨玩法日志、身份和原始房间状态留在宿主。
export function forGame(host, game, seats) {
  const installed = host.plans.find((item) => item.game === game);
  assert(installed, "本次共服没有该玩法");
  const count = seats === undefined ? installed.count : seats;
  assert(
    Number.isInteger(count) &&
      count <= installed.count &&
      (game === "fuse" ? count >= 2 : count === installed.count),
    "试桌人数不符",
  );
  // 工坊可以未满五人开局。联机核验只跟踪实际入席的人，保留大厅容量。
  const plan =
    count === installed.count
      ? installed
      : { ...installed, count, identities: installed.identities.slice(0, count) };
  const table = {
    front: host.front,
    accounts: host.accounts,
    plan,
    issue: (index, url) => host.issue(game, index, url),
    get changes() {
      const rows = [...host.logs.values()].filter((room) => room[0]?.event.game === game);
      assert.equal(rows.length, 1, "对应玩法应恰有一桌");
      assert(
        rows[0].every((r) => r.event.game === game),
        "房间事件混入其他玩法",
      );
      return rows[0];
    },
    beginRematch() {
      table.checkpoint()();
      const rows = table.changes;
      const old = rows.at(-1);
      const n = rows.length;
      return () => {
        assert(table.changes === rows && rows.length === n + plan.count, "再开次数不符");
        const next = rows.at(-1).event.gameId;
        assert(next && next !== old.event.gameId, "新局没有换局号");
        for (const [seat, row] of rows.slice(n).entries()) {
          const owner = old.members.find((m) => m.seat === seat).id;
          assert(
            row.record.id === old.record.id && row.event.kind === "again",
            "再开期间换房或误操作",
          );
          assert(row.receipts.length === 1 && row.receipts[0].owner === owner, "再开回执串席");
          assert(
            row.event.gameId === (seat === plan.count - 1 ? next : old.event.gameId),
            "未齐员就开始下一局",
          );
        }
        table.checkpoint()();
      };
    },
    checkpoint() {
      const rows = table.changes;
      const last = rows.at(-1);
      const { id } = last.record;
      const { gameId } = last.event;
      assert(id && gameId, "尚未开局");
      const owners = plan.identities.map((user) => host.accounts.get(user.id)?.accountId);
      assert(owners.every(Boolean) && new Set(owners).size === plan.count, "合成账号不完整");
      function sameSeats(row) {
        assert(row.record.id === id && row.event.gameId === gameId, "房间或牌局已变化");
        assert.equal(row.members.length, owners.length, "席数已变化");
        assert(
          owners.every((owner, seat) => row.members.some((m) => m.id === owner && m.seat === seat)),
          "席位已变化",
        );
      }
      sameSeats(last);
      const n = rows.length;
      return () => {
        const latest = table.changes;
        assert(latest === rows && latest.length >= n, "历史记录被替换");
        sameSeats(latest.at(-1));
        for (const row of latest.slice(n)) {
          sameSeats(row);
          assert.equal(row.event.kind, "presence", "刷新期间有额外指令或超时");
        }
      };
    },
  };
  return table;
}

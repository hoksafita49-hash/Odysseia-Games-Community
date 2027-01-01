// 只在 storage.mjs 核实的临时空库迁移完成后执行。走与正式服相同的房间事务。
import { randomUUID } from "node:crypto";
import { roomJournal } from "@odysseia/database/rooms";
import { need } from "../free-v2-01/fixture-four.mjs";

export async function checkSeatMove(db) {
  const {
    rows: [{ isolated }],
  } = await db.query(
    "SELECT current_database()='odysseia_party_test' AND NOT EXISTS(SELECT 1 FROM private_room) AND NOT EXISTS(SELECT 1 FROM account) AS isolated",
  );
  need(isolated && process.env.ODYSSEIA_PARTY_QA === "temporary", "换桌仅在合成空库检查");
  const { rows } = await db.query(
    "INSERT INTO account(discord_id) SELECT (500000 + n)::text FROM generate_series(1,4) s(n) RETURNING id",
  );
  const [one, two, host, guest] = rows.map((item) => item.id);
  const [a, b, target] = [randomUUID(), randomUUID(), randomUUID()];
  const journal = roomJournal(db);
  const change = (id, revision, roster, receipt) => ({
    record: { id, revision, snapshot: { seatCheck: true, revision } },
    members: roster.map(([id, seat]) => ({ id, seat })),
    event: { kind: "seat-check", revision },
    receipts: receipt ? [receipt] : [],
  });
  const marker = (owner) => ({ owner, actionId: randomUUID(), digest: "confirmed" });
  const seats = async () =>
    (
      await db.query(
        "SELECT account_id,room_id,seat,xmin::text AS stamp FROM private_seat ORDER BY account_id",
      )
    ).rows;
  const original = [
    [host, 0],
    [guest, 2],
  ];
  await journal.save(change(a, 1, [[one, 0]]));
  await journal.save(change(b, 1, [[two, 0]]));
  await journal.save(change(target, 1, original));
  const before = await seats();
  const same = marker(host);
  await journal.save(change(target, 2, original, same));
  need(
    JSON.stringify(await seats()) === JSON.stringify(before) &&
      (await journal.receipt(host, same.actionId)) === same.digest,
    "同席保存应只更新桌、事件和回执",
  );
  // 两位玩家均离开原桌争抢同一目标。失败方的离桌、入口回执和事件应全部回滚。
  const actors = [
    [one, a],
    [two, b],
  ].map(([player, from]) => ({ player, from, receipt: marker(player) }));
  const result = await Promise.all(
    actors.map(({ player, from, receipt }) =>
      journal.move(change(from, 2, [], receipt), change(target, 3, [...original, [player, 4]])),
    ),
  );
  need(result.filter(Boolean).length === 1, "并发抢同一席只能成功一次");
  const win = actors[result.indexOf(true)],
    lost = actors[result.indexOf(false)];
  const current = await seats();
  need(
    current.length === 4 &&
      current.some((s) => s.account_id === win.player && s.room_id === target && s.seat === 4) &&
      current.some(
        (s) => s.account_id === lost.player && s.room_id === lost.from && s.seat === 0,
      ) &&
      (await journal.receipt(win.player, win.receipt.actionId)) === "confirmed" &&
      (await journal.receipt(lost.player, lost.receipt.actionId)) === null,
    "抢位失败须保留原席且不生成回执",
  );
  const contested = await journal.move(
    change(lost.from, 2, [], lost.receipt),
    change(target, 4, [...original, [lost.player, 4], [win.player, 4]]),
  );
  const {
    rows: [counts],
  } = await db.query(
    "SELECT (SELECT count(*)::int FROM private_event WHERE room_id=$1) AS events, (SELECT revision::int FROM private_room WHERE id=$2) AS revision",
    [lost.from, target],
  );
  need(
    !contested &&
      counts.events === 1 &&
      counts.revision === 3 &&
      JSON.stringify(await seats()) === JSON.stringify(current),
    "实际座次冲突必须回滚两桌",
  );
  await journal.save(change(lost.from, 2, []));
  await journal.save(change(target, 4, []));
  need(!(await seats()).length && !(await journal.load()).length, "离桌后残留原席");
}

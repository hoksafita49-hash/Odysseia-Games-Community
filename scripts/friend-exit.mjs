// 只核本机合成房间日志。离开队伍、结束对局、释放唯一占席是三个不同条件。
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual as same } from "node:util";
import { need } from "../tests/free-v2-01/fixture-four.mjs";
import { checkEmpty } from "./friend-cases.mjs";

const actions = (bot, plan, op, data) =>
  Promise.all(plan.identities.map(({ id }) => bot.dispatch(id, op, data)));
const create = (bot, plan) => actions(bot, plan, "create", { game: "x1" });

export async function checkMahjongExit(lab, bot, plan, rows, start) {
  const { game, count } = plan;
  const prior = rows[start - 1];
  const m2 = game === "m2";
  const api = lab.installed[game];
  const engine = m2 ? api.sichuanEngine : api.standardEngine;
  const restore = (row) => engine.restore(row.record.snapshot.snapshot);
  const opened = restore(prior);
  const timer = engine.timer(opened);
  const exits = rows.slice(start);
  need(
    timer &&
      prior.event.kind === "again" &&
      prior.event.seq === 1 &&
      exits.length === count &&
      exits.every(
        ({ event, record }, i) =>
          event.kind === "leave" &&
          event.gameId === prior.event.gameId &&
          event.seq === i + 2 &&
          event.at < timer.deadline &&
          record.snapshot.members.length === count - i - 1,
      ),
    "必须在再开原窗内逐席主动退出",
  );
  if (!m2) {
    const last = restore(exits.at(-1));
    need(
      engine.timer(last) === null && engine.finish(last)?.reason === "abandoned",
      "大众麻将再开摸打时全离应随末席离开结束",
    );
    return;
  }
  const owners = plan.identities.map(({ id }) => lab.accounts.get(id).accountId);
  for (const [i, row] of exits.entries()) {
    const { members, held } = row.record.snapshot;
    const state = restore(row);
    need(
      engine.project(state, null).phase === "exchange" &&
        same(engine.timer(state), timer) &&
        !engine.finish(state) &&
        held.length === i + 1 &&
        row.members.length === count &&
        owners.every(
          (id, seat) =>
            row.members.some((m) => m.id === id && m.seat === seat) &&
            (seat <= i ? held : members).some((m) => m.id === id && m.seat === seat),
        ),
      "换三张全退前后应保留原截止，成员与保座分开且不得串席",
    );
  }
  const n = rows.length;
  const wall = timer.deadline + prior.record.snapshot.offset;
  const directory = await bot.dispatch(plan.identities[0].id, "panel");
  need(
    directory.status === "ok" &&
      !directory.waiting &&
      !directory.playing &&
      (await actions(bot, plan, "mine")).every((r) => r.status === "no_room"),
    "全员离开应立即从目录和本人队伍移除",
  );
  const blocked = await create(bot, plan);
  need(
    Date.now() < wall &&
      rows.length === n &&
      lab.logs.size === 1 &&
      blocked.every((r) => r.status === "occupied" && !r.teamId && !r.link),
    "固定窗未收尾时不得重复占席或签发新入口",
  );
  // 用原局逻辑截止换算墙钟。到点后只观察 realtime.ts 每 100 毫秒一次的宿主推进，不发命令补裁。
  const pulse = 100;
  for (let at = wall; rows.length === n && at <= wall + 5 * pulse; at += pulse)
    await delay(Math.max(0, at - Date.now()));
  const end = rows[n];
  need(
    rows.length === n + 1 &&
      Date.now() >= wall &&
      end.event.kind === "boundary" &&
      end.event.gameId === prior.event.gameId &&
      end.event.at === timer.deadline &&
      end.event.seq === exits.at(-1).event.seq + 1 &&
      !end.receipts.length,
    "原截止必须恰好落一笔边界，不得提前、续窗或重复结算",
  );
  const final = restore(end);
  const result = engine.finish(final);
  need(
    engine.timer(final) === null &&
      result?.reason === "beforeMissing" &&
      result.players.length === count &&
      result.players.every((m) => m.left && !m.won),
    "换三张全退只裁决一次，无下一窗",
  );
  console.log("四川麻将全退已离队，四席原窗内拒绝另占，按原截止收尾一次");
}

// 无等待、无重试。四人沿各自的原身份同时发起下一桌，分别核对新的实际占席与解散。
export async function checkNewTeams(lab, bot, plan, rows) {
  const { count, identities } = plan;
  const n = rows.length;
  need(lab.logs.size === 1 && lab.logs.get(rows[0].record.id) === rows, "原两局只应有一桌");
  const opened = await create(bot, plan);
  need(
    lab.logs.size === count + 1 && new Set(opened.map((r) => r.teamId)).size === count,
    "终局释放后首次建队应全部成功",
  );
  await Promise.all(
    opened.map(async (reply, i) => {
      const actor = identities[i].id;
      const teamId = reply.teamId;
      const events = lab.logs.get(teamId);
      need(
        reply.status === "ok" &&
          reply.game === "x1" &&
          reply.link &&
          reply.team?.seats.length === 1 &&
          reply.team.seats[0].status === "reserved" &&
          reply.team?.hostId === actor &&
          events?.length === 1 &&
          events[0].event.kind === "create" &&
          events[0].members.length === 1 &&
          events[0].members[0].id === lab.accounts.get(actor).accountId,
        "离席账号须立即在新房取得本人唯一席位",
      );
      const closed = await bot.dispatch(actor, "teamDisband", { teamId });
      need(
        closed.status === "ok" &&
          events.length === 2 &&
          events[1].event.kind === "leave" &&
          !events[1].members.length,
        "新建的测试队伍应自行解散并释放名额",
      );
    }),
  );
  need(rows.length === n, "后续建队不能引发原房二次裁决");
  await checkEmpty(bot, plan, rows);
  console.log("四人终局释放后首次建队及解散通过");
}

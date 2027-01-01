// 仅在带四玩法 offers 的隔离实例上无参运行，不访问持久库或修改时钟。
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual as same } from "node:util";

// 在装配任何工作区包或测试传输之前先拒绝普通进程。
if (!import.meta.main || process.argv.length !== 2 || process.env.NODE_ENV !== "test") {
  console.error("仅允许专用测试子进程无参运行");
  process.exit(2);
}
const { roomEvents } = await import("@odysseia/core/room");
const { need, withFour } = await import("./fixture-four.mjs");
const { opening, peer } = await import("./play-four.mjs");

let phase = "装配";
const sync = { type: "sync" };
const read = (ps) => Promise.all(ps.map((p) => p.send(sync)));
const ready = (roomId, readyEpoch) => ({
  type: "ready",
  actionId: randomUUID(),
  roomId,
  gameId: null,
  readyEpoch,
  ready: true,
});

async function waiting(lab, plan, ps, guest) {
  const { game, count } = plan,
    [host] = ps;
  phase = game + " 事前预约";
  const { roomId, locator } = await host.send({
    type: "create",
    mode: "free",
    game,
    preset: "standard",
    actionId: randomUUID(),
  });
  const rows = lab.logs.get(roomId);
  need(locator && rows?.length === 1, "空房邀请");
  // 在满员前独立领取两张引用，一张测试满员，另一张在轮换定位串后首次使用。
  const fullRef = await guest.locate(locator),
    oldRef = await guest.locate(locator);
  need(fullRef !== oldRef, "独立引用");
  for (const p of ps.slice(1)) await p.join(locator);
  const seat = await host.send(sync);
  const old = ready(roomId, seat.readyEpoch);
  await host.send(old);
  phase = game + " 满员拒绝";
  const before = await read(ps),
    saved = structuredClone(lab.logs);
  const empty = () => guest.send(sync).then((r) => need(r === null, "访客不得有房"));
  const guestId = lab.accounts.get(lab.guest.identities[0].id).accountId;
  need(
    before.every(
      (r, i) =>
        r.phase === "waiting" &&
        r.gameId === null &&
        r.self === i &&
        r.roomId === roomId &&
        r.members.length === count &&
        r.locator === null &&
        r.members.every((m, j) => m.online && m.ready === (j === 0)),
    ) && [...lab.logs.values()].every((log) => !log.at(-1).members.some((m) => m.id === guestId)),
    "满房及访客空闲",
  );
  const seen = ps.map((p) => p.pushes.length);
  await empty();
  await guest.redeem(fullRef, true);
  await empty();
  need(
    same(before, await read(ps)) &&
      same(saved, lab.logs) &&
      ps.every((p, i) => p.pushes.length === seen[i]),
    "超员拒绝不能写入、清准备或推送",
  );

  phase = game + " 有空席时旧邀请失效";
  const leaving = ps.at(-1);
  need(
    (await leaving.send({ type: "leave", actionId: randomUUID(), roomId, gameId: null })) === null,
    "主动离席",
  );
  const open = await host.send(sync);
  need(
    open.locator &&
      open.locator !== locator &&
      open.members.length === count - 1 &&
      open.readyEpoch > old.readyEpoch &&
      open.members.every((m) => !m.ready),
    "邀请与确认轮次更新",
  );
  const vacated = structuredClone(lab.logs);
  await guest.redeem(oldRef, true);
  await guest.join(locator, true);
  await empty();
  need(
    guest.pushes.every(
      (e) => e.name === roomEvents.state && e.args.length === 1 && e.args[0] === null,
    ),
    "访客拒绝期间不接收房态",
  );
  phase = game + " 旧确认与回执";
  await host.send({ ...old, actionId: randomUUID() }, "STALE");
  await host.send({ ...old, ready: false }, "BAD_COMMAND");
  need(
    same(await host.send(old), open) &&
      same(await host.send(sync), open) &&
      same(vacated, lab.logs),
    "原号只读新状态，旧轮次不得恢复准备",
  );
  // 第十四人留到最后一桌才入席，前四次超员均无其他占席。新邀请验证本人确实有准入资格。
  const replacement = game === "m2" ? guest : leaving;
  await replacement.join(open.locator);
  ps[count - 1] = replacement;
  const full = await read(ps);
  need(
    full.every(
      (r, i) =>
        r.self === i &&
        r.roomId === roomId &&
        r.phase === "waiting" &&
        r.readyEpoch > open.readyEpoch &&
        r.readyEpoch === full[0].readyEpoch &&
        r.members.length === count &&
        r.members.every((m) => m.online && !m.ready),
    ),
    "新邀请补位",
  );
  if (replacement === guest)
    need(
      (await leaving.send(sync)) === null &&
        rows.at(-1).members.some((m) => m.id === guestId && m.seat === count - 1),
      "独立访客补位",
    );
  return { game, ps, rows, roomId, readyEpoch: full[0].readyEpoch };
}

// 只等待服务端原有推送。保护时限只会使测试失败，不会推进房间或替代超时。
function nextWindow(socket, first) {
  return new Promise((resolve, reject) => {
    function finish(r) {
      clearTimeout(limit);
      socket.off(roomEvents.state, onState);
      socket.off("disconnect", lost);
      if (r) resolve(r);
      else reject(Error("未收到服务端换窗"));
    }
    const lost = () => finish(null);
    function onState(r) {
      if (r?.gameId === first.gameId && r.stateVersion > first.stateVersion) finish(r);
    }
    const limit = setTimeout(lost, 30000);
    socket.on(roomEvents.state, onState);
    socket.once("disconnect", lost);
  });
}

async function stale({ game, ps, rows, roomId, readyEpoch }, installed) {
  phase = game + " 开局";
  for (const p of ps) await p.send(ready(roomId, readyEpoch));
  const before = await read(ps);
  const [actor, action] = opening(
    game,
    before.map((r) => r.frame.view),
    installed,
  );
  const r = before[actor],
    p = ps[actor];
  const cmd = {
    type: "act",
    roomId,
    gameId: r.gameId,
    expectedVersion: r.stateVersion,
    actionId: randomUUID(),
    action,
  };
  phase = game + " 合法首步";
  let current = await p.send(cmd);
  need(
    rows.at(-1).event.kind === "act" && rows.at(-1).receipts[0].actionId === cmd.actionId,
    "受理首步",
  );
  if (game === "m2") {
    phase = "m2 自然换窗";
    need(
      current.stateVersion === r.stateVersion && current.frame.view.mine.locked?.length === 3,
      "本人已锁定",
    );
    current = await nextWindow(p.socket, r);
    need(
      current.frame.view.stage === "declare" &&
        rows.at(-1).event.kind === "boundary" &&
        rows.at(-1).event.at === r.frame.clock.deadline &&
        current.frame.clock.now >= r.frame.clock.deadline,
      "必须由真实服务器时钟切窗",
    );
  }
  phase = game + " 旧动作拒绝";
  need(current.stateVersion > cmd.expectedVersion && current.gameId === r.gameId, "真实版本推进");
  const snapshot = structuredClone(rows);
  await p.send({ ...cmd, actionId: randomUUID() }, "STALE");
  await p.send({ ...cmd, expectedVersion: current.stateVersion }, "BAD_COMMAND");
  // 旧摘要只支持读当前视图，不能复活之前的阶段或发出第二次动作。
  for (const v of [await p.send(cmd), await p.send(sync)])
    need(
      v.roomId === roomId &&
        v.gameId === r.gameId &&
        v.self === actor &&
        v.version === current.version &&
        v.stateVersion === current.stateVersion &&
        v.frame.clock.deadline === current.frame.clock.deadline,
      "读回当前局与时钟",
    );
  need(
    same(snapshot, rows) &&
      rows.flatMap((row) => row.receipts).filter((a) => a.actionId === cmd.actionId).length === 1,
    "过窗命令无新增回执、无改写",
  );
}

async function capacity(lab) {
  const sockets = [],
    tables = [];
  try {
    phase = "独立合成身份";
    const guest = await peer({ ...lab, plan: lab.guest }, 0, sockets);
    const groups = [];
    for (const plan of lab.plans) {
      const ps = [];
      for (let i = 0; i < plan.count; i++) ps.push(await peer({ ...lab, plan }, i, sockets));
      groups.push({ plan, ps });
    }
    need(
      lab.accounts.size === 14 &&
        new Set([...lab.accounts.values()].map((a) => a.accountId)).size === 14 &&
        groups.at(-1).plan.game === "m2",
      "访客与原席必须独立",
    );
    for (const { plan, ps } of groups) tables.push(await waiting(lab, plan, ps, guest));
    need(lab.logs.size === 4, "仅四房");
    const seats = [...lab.logs.values()].flatMap((rows) => rows.at(-1).members.map((m) => m.id));
    need(seats.length === 13 && new Set(seats).size === 13, "四房十三席");
    console.log("四房满员拒绝、空席旧邀请拒绝、换位清确认、旧轮次拒绝和新邀请通过");
    for (const t of tables) await stale(t, lab.installed[t.game]);
    need(sockets.length === 14 && sockets.every((s) => s.connected), "全程保持独立连接");
    phase = "关闭";
  } finally {
    for (const socket of sockets) socket.disconnect();
  }
}

try {
  await withFour(capacity, { visitor: true });
  console.log("同服十四端四桌通过，旧动作拒绝、原号只读、改参拒绝，四川换牌按真实截止收窗");
} catch {
  console.error("超员与失效验证未通过，阶段", phase);
  process.exitCode = 1;
}

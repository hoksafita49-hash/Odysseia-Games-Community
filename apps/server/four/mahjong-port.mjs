const seated = (s) => Number.isInteger(s) && s >= 0 && s < 4;

// M16、M19、M32 只用已裁定的整批结果，不下发番表、牌面、付款明细或私锁序号。
function standardWin(result) {
  const wins = result?.theory?.wins;
  if (
    result?.game !== "standard" ||
    result.mode !== "free" ||
    result.ruleVersion !== "M1-R0.3" ||
    result.reason !== "win" ||
    !Number.isSafeInteger(result.finalVersion) ||
    result.finalVersion < 2 ||
    !Array.isArray(wins) ||
    wins.length < 1 ||
    wins.length > 3 ||
    !Array.isArray(result.winners) ||
    result.winners.length !== wins.length
  )
    return null;
  const seats = [...result.winners];
  const { sourceSeat, face } = result.theory;
  if (
    !seated(sourceSeat) ||
    new Set(seats).size !== seats.length ||
    seats.some((seat, i) => !seated(seat) || wins[i]?.seat !== seat)
  )
    return null;
  const [first] = wins;
  if (first.source === "self" || first.source === "kongDraw")
    return wins.length === 1 && first.seat === sourceSeat && first.fan?.自摸 === 1
      ? { kind: "self", version: result.finalVersion, seats }
      : null;

  // 先区分同批来源。多人抢杠也只发 M19。
  if (
    seats.includes(sourceSeat) ||
    !Number.isInteger(face) ||
    face < 0 ||
    face > 33 ||
    wins.some((win) => win.source !== first.source || win.face !== face)
  )
    return null;
  if (first.source === "rob")
    return wins.every((win) => win.fan?.抢杠 === 1)
      ? { kind: "rob", version: result.finalVersion, seats }
      : null;

  // 两类弃牌共用 M32，仅在整批来源与每席番项一致时发布，不另发杠上炮标记。
  const { eventId, transfers } = result.theory;
  const kong = first.source === "kongDiscard";
  if (
    (!kong && first.source !== "discard") ||
    seats.length < 2 ||
    typeof eventId !== "string" ||
    !eventId ||
    !Array.isArray(transfers) ||
    transfers.length !== seats.length
  )
    return null;
  for (const { seat, fan, weight } of wins) {
    const payment = transfers.find((t) => t?.to === seat);
    if (
      !fan ||
      fan.抢杠 !== undefined ||
      fan.自摸 !== undefined ||
      fan.杠上花 !== undefined ||
      fan.杠上炮 !== (kong ? 1 : undefined) ||
      !Number.isSafeInteger(weight) ||
      weight < 1 ||
      payment?.eventId !== eventId ||
      payment.from !== sourceSeat ||
      payment.weight !== weight
    )
      return null;
  }
  return { kind: "discard", source: sourceSeat, version: result.finalVersion, seats };
}

// 供权威房间宿主调用。订阅代次和席位来自当前绑定，不能取自客户端命令。
// 每次受理后先按独立持久修订提交 snapshot；公开窗号只用于客户端 expectedVersion。
export function mahjongPort(plan, api) {
  const { game } = plan;
  if ((game !== "m1" && game !== "m2") || plan.count !== 4) throw Error("麻将房型无效");
  const standard = game === "m1";
  const adapter = standard ? api.m1Free : api.sichuanFreeRoom;
  const engine = standard ? api.standardEngine : api.sichuanEngine;
  function init(gameId, ctx) {
    const input = plan.input(gameId);
    if (
      input.mode !== "free" ||
      input.gameId !== gameId ||
      input.timing !== "standard" ||
      input.ruleVersion !== (standard ? "M1-R0.3" : "M2-R0.3")
    )
      throw Error("仅接受标准免费麻将");
    return standard
      ? adapter.init(gameId, ctx, input.timing)
      : adapter.init(gameId, input.timing, ctx);
  }
  function project(state, { gameId, seat, epoch }, now) {
    if ((seat !== null && !seated(seat)) || !Number.isSafeInteger(epoch) || epoch < 0) return null;
    const p = adapter.project(state, seat, now);
    const view = standard ? p.view : p;
    if (
      view.gameId !== gameId ||
      view.viewerSeat !== (seat ?? undefined) ||
      (seat === null && view.mine !== null)
    )
      return null;
    return { stateVersion: view.version, frame: { game, epoch, view } };
  }
  function act(state, { roomId, gameId, seat }, request, ctx) {
    if (
      !seated(seat) ||
      request?.gameId !== gameId ||
      request.roomId !== roomId ||
      typeof request.actionId !== "string" ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(request.actionId)
    )
      return null;
    const p = engine.project(state, seat);
    if (!p.mine || p.gameId !== gameId || request.expectedVersion !== p.version) return null;
    return standard
      ? adapter.reduce(state, seat, roomId, request, ctx)
      : adapter.act(state, roomId, seat, request, ctx);
  }
  return Object.freeze({
    ...(standard ? { mahjongWin: standardWin } : {}),
    init,
    project,
    act,
    restore: adapter.restore,
    snapshot: engine.snapshot,
    timer: engine.timer,
    timeout: engine.timeout,
    leave: engine.leave,
    finish: engine.finish,
  });
}

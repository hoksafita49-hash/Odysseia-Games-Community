// 房间负责会话与席位绑定，工坊只接受本局原始命令。开局人数不随离席缩减。
export function fusePort(api) {
  const { fuseRound: engine, roundVersion } = api;
  const game = "fuse";
  const id = (s) => s.board.gameId;
  const playerCount = (s) => s.board.players.length;
  const seated = (s, seat) => Number.isInteger(seat) && seat >= 0 && seat < playerCount(s);

  function act(s, { roomId, gameId, seat }, c, ctx) {
    if (
      !seated(s, seat) ||
      typeof roomId !== "string" ||
      !roomId.trim() ||
      gameId !== id(s) ||
      c?.type !== "act" ||
      Object.getPrototypeOf(c) !== Object.prototype ||
      c.roomId !== roomId ||
      c.gameId !== gameId ||
      Object.keys(c).length !== 6 ||
      !["type", "roomId", "gameId", "expectedVersion", "actionId", "action"].every((key) =>
        Object.hasOwn(c, key),
      ) ||
      typeof c.actionId !== "string" ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(c.actionId)
    )
      return null;
    const { expectedVersion, actionId, action } = c;
    // 不从服务端补写版本、重选目标或重建手牌实体。引擎逐字段校验本人合法动作。
    return engine.reduce(s, { gameId, seat, expectedVersion, actionId, action }, ctx);
  }

  function project(s, { gameId, seat, epoch }, _at) {
    if (
      gameId !== id(s) ||
      (seat !== null && !seated(s, seat)) ||
      !Number.isSafeInteger(epoch) ||
      epoch < 0
    )
      return null;
    const view = engine.project(s, seat);
    // 选人或给牌时不同席看到不同版本和截止，不能回传快照序号或内部计时窗。
    return { frame: { game, epoch, view }, stateVersion: view.baseVersion };
  }

  return Object.freeze({
    game,
    id,
    version: (s) => s.board.version,
    // 选人和给牌的受众与引擎投影一致。只取席号，不为通知列表重建每人的手牌。
    privateSeats({ board: { owner, stage } }) {
      if (stage.type === "give") return [owner, stage.target];
      return "id" in stage ? [owner] : null;
    },
    playerCount,
    review: () => false,
    wonSeat: (s, seat) => seated(s, seat) && s.board.players[seat].out !== null,
    init: (gameId, ctx, seats) => engine.init({ gameId, ruleVersion: roundVersion, seats }, ctx),
    act,
    project,
    presence: engine.presence,
    snapshot: engine.snapshot,
    restore: engine.restore,
    timer: engine.timer,
    timeout: engine.timeout,
    leave: engine.leave,
    finish: engine.finish,
    summary(result, seat) {
      if (result.winner === null) return "本局无胜者";
      if (seat === null) return `${result.winner + 1} 号位获胜`;
      return result.winner === seat ? "本局获胜" : "本局出局";
    },
  });
}

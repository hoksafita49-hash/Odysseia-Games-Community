// 仅七款装配加载。两个桌型共用同一规则引擎，人数不因离席改变。
const envelope = ["type", "roomId", "gameId", "expectedVersion", "actionId", "action"];
const uuid = (s) =>
  typeof s === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(s);

// 公开视图逐层选取。不能把将来加到引擎对象上的内部字段带进观战与结果。
function select(source, keys) {
  const out = {};
  for (const key of keys.split(" ")) {
    const value = source[key];
    if (value !== null && !["string", "number", "boolean"].includes(typeof value))
      throw Error("烽火三国公开字段无效");
    out[key] = value;
  }
  return out;
}
const cards = (items) => items.map((item) => select(item, "id artId suit rank"));
function lines(items) {
  if (!Array.isArray(items) || !items.every((s) => typeof s === "string"))
    throw Error("烽火三国公开提示无效");
  return [...items];
}

function resultView(result, includeId) {
  const data = select(result, "ruleVersion seats winner reason");
  if (includeId) data.gameId = result.gameId;
  data.players = result.players.map((p) => select(p, "seat role hero dead left won"));
  return data;
}

function visible(view, personal, spectator) {
  if (personal === null ? view.self !== null : view.self?.seat !== personal)
    throw Error("烽火三国投影席位不符");
  if ((view.stage === "end") !== (view.result !== null)) throw Error("烽火三国结果与当前阶段不符");
  const data = select(
    view,
    "ruleVersion seats scene lord round turn stage phase actor deadline prompt source target face remaining discardCount",
  );
  data.players = view.players.map((p) => {
    const player = select(
      p,
      "seat role hero hp maxHp count dead left offline chained flipped dying range distance",
    );
    if (!view.result && !p.dead && p.seat !== view.lord && p.seat !== personal) player.role = null;
    if (view.stage === "choose" && p.seat !== view.lord) player.hero = null;
    player.equipment = cards(p.equipment);
    player.judgments = cards(p.judgments);
    player.marks = lines(p.marks);
    return player;
  });
  data.table = cards(view.table);
  data.logs = lines(view.logs);
  data.self = view.self;
  data.result = view.result && resultView(view.result, !spectator);
  if (!spectator) {
    data.gameId = view.gameId;
    data.baseVersion = view.baseVersion;
  }
  return data;
}

export function fenghuoPort(api, seats) {
  const { fenghuoEngine: engine, fenghuoVersion: ruleVersion } = api;
  if (
    (seats !== 5 && seats !== 8) ||
    api.deckSource !== "FH-160-A1" ||
    ruleVersion !== `fenghuo-${api.deckSource}` ||
    ![
      "init",
      "reduce",
      "presence",
      "project",
      "timer",
      "leave",
      "timeout",
      "finish",
      "snapshot",
      "restore",
    ].every((method) => typeof engine?.[method] === "function")
  )
    throw Error("烽火三国引擎、人数或规则版本不符");
  const game = seats === 5 ? "fh5" : "fh8";
  const seated = (seat) => Number.isInteger(seat) && seat >= 0 && seat < seats;
  const id = (s) => s.board.gameId;
  // 历史按发言时的在局席位保存。短断不算阵亡，实时收发仍需本人在线。
  function inPlay(s, seat) {
    if (!seated(seat) || s.board.result !== null) return false;
    const player = s.board.players[seat];
    return player?.seat === seat && player.dead === false && player.left === false;
  }
  function identityAlive(s, seat) {
    return inPlay(s, seat) && s.board.players[seat].offline === false;
  }
  function validate(s) {
    if (
      s.board.seats !== seats ||
      s.board.ruleVersion !== ruleVersion ||
      s.board.players.length !== seats ||
      !s.board.players.every((p, i) => p.seat === i)
    )
      throw Error("烽火三国快照与桌型不符");
    return s;
  }
  function act(s, { roomId, gameId, seat }, c, ctx) {
    if (
      !seated(seat) ||
      s.board.players[seat].dead ||
      s.board.players[seat].left ||
      !uuid(roomId) ||
      gameId !== id(s) ||
      c?.type !== "act" ||
      Object.getPrototypeOf(c) !== Object.prototype ||
      Object.keys(c).length !== envelope.length ||
      !envelope.every((field) => Object.hasOwn(c, field)) ||
      !uuid(c.actionId) ||
      c.gameId !== gameId ||
      c.roomId !== roomId ||
      c.expectedVersion !== s.board.version
    )
      return null;
    const { actionId, expectedVersion, action } = c;
    return engine.reduce(s, { gameId, seat, actionId, expectedVersion, action }, ctx);
  }
  function project(s, { gameId, seat, epoch }) {
    if (
      gameId !== id(s) ||
      !Number.isSafeInteger(epoch) ||
      epoch < 0 ||
      (seat !== null && (!seated(seat) || s.board.players[seat].left))
    )
      return null;
    // 阵亡留桌只看公开局面，不再通过个人席获取选择或手牌。
    const personal = seat === null || s.board.players[seat].dead || s.board.result ? null : seat;
    const view = visible(engine.project(s, personal), personal, false);
    if (
      view.gameId !== gameId ||
      view.seats !== seats ||
      view.ruleVersion !== ruleVersion ||
      view.players.length !== seats
    )
      throw Error("烽火三国视图与本局不符");
    return { frame: { game, epoch, view }, stateVersion: view.baseVersion };
  }
  return Object.freeze({
    game,
    id,
    inPlay,
    identityAlive,
    // 只向房间提供判据。救援中的嵌套响应由引擎统一识别，不能根据屏幕提示推测。
    identitySpeech(s, seat) {
      return (
        identityAlive(s, seat) &&
        typeof api.identitySpeech === "function" &&
        api.identitySpeech(s, seat) === true
      );
    },
    version: (s) => s.board.version,
    playerCount: (s) => s.board.players.length,
    review: () => false,
    // 宿主据此判断是否已经处理过离席。阵亡者仍可旁观后自行离开。
    wonSeat: (s, seat) => seated(seat) && s.board.players[seat].left,
    init(gameId, ctx, count) {
      if (count !== seats) throw Error("烽火三国开局人数不足或超出桌型");
      const next = engine.init({ gameId, ruleVersion, seats }, ctx);
      validate(next.state);
      return next;
    },
    act,
    project,
    publicView: (view) => visible(view, null, true),
    presence: engine.presence,
    timer: engine.timer,
    leave: engine.leave,
    timeout: engine.timeout,
    snapshot: engine.snapshot,
    restore: (snapshot) => validate(engine.restore(snapshot)),
    finish(s) {
      const result = engine.finish(s);
      if (!result) return null;
      if (
        result.gameId !== id(s) ||
        result.seats !== seats ||
        result.ruleVersion !== ruleVersion ||
        result.players.length !== seats ||
        !result.players.every((p, index) => p.seat === index)
      )
        throw Error("烽火三国结果与本局不符");
      return resultView(result, true);
    },
    summary(result, seat) {
      if (result.winner === null) return "本局无胜者";
      const text = { lord: "主公与忠臣获胜", rebel: "反贼获胜", spy: "内奸独胜" }[result.winner];
      return seat === null
        ? text
        : `${text} · ${result.players[seat].won ? "本局获胜" : "本局未胜"}`;
    },
  });
}

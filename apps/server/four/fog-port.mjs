import { isDeepStrictEqual } from "node:util";

/** @typedef {import("@odysseia/bluff-deck/fog-harbor").FogState} State */
/** @typedef {import("@odysseia/bluff-deck/fog-harbor").FogAction} Action */
/** @typedef {import("@odysseia/bluff-deck/fog-harbor").FogResult} Result */
/** @typedef {import("@odysseia/bluff-deck/fog-harbor").FogFrame} View */
/** @typedef {import("@odysseia/bluff-deck/fog-harbor").FogAct} Request */
/** @typedef {import("@odysseia/game-sdk").GameContext} Context */
/** @typedef {import("@odysseia/game-sdk").Seat} Seat */
/** @typedef {Pick<View, "roomId" | "gameId"> & {seat: Seat | null}} Binding */

const game = "fog";
const count = 4;
const ruleVersion = "fog-harbor-draft-2";

/** @param {unknown} seat @returns {seat is Seat} */
function seated(seat) {
  return typeof seat === "number" && Number.isInteger(seat) && seat >= 0 && seat < count;
}

/** @param {Binding} binding @param {State} s */
function bound(binding, s) {
  return (
    s?.journal?.input?.ruleVersion === ruleVersion &&
    binding?.gameId === s.gameId &&
    typeof binding.roomId === "string" &&
    binding.roomId.trim().length > 0
  );
}

/** @param {object} value @param {string[]} names */
function exact(value, ...names) {
  return (
    Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).length === names.length &&
    names.every((key) => Object.hasOwn(value, key))
  );
}

/** 只适配免费房。身份、席号、逻辑钟和重复请求的回执由房间持有。
 * @param {typeof import("@odysseia/bluff-deck/fog-harbor")} api
 */
export function fogPort(api) {
  const { fogHarborEngine: engine, disconnectFogSeat } = api;
  if (api.FOG_VERSION_2 !== ruleVersion) throw Error("雾港规则版本不匹配");

  /** @param {string} gameId @param {Context} ctx @param {number} seats */
  function init(gameId, ctx, seats) {
    if (seats !== count) throw Error("雾港须四席开局");
    return engine.init({ gameId, ruleVersion }, ctx);
  }

  /** @param {State} s @param {Binding} binding @param {Request} c @param {Context} ctx */
  function act(s, binding, c, ctx) {
    if (
      !bound(binding, s) ||
      !seated(binding.seat) ||
      c?.type !== "act" ||
      !exact(c, "type", "roomId", "gameId", "actionId", "expectedVersion", "action") ||
      c.roomId !== binding.roomId ||
      c.gameId !== binding.gameId ||
      typeof c.actionId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(c.actionId) ||
      c.expectedVersion !== s.actionVersion ||
      !c.action
    )
      return null;

    const { gameId, actionId, expectedVersion } = c;
    const { seat } = binding;
    /** @type {Action} */
    let action;
    if (c.action.type === "cut") {
      // 浏览器只能报当前剩余按钮的序号。不得把客户端提供的线号直接交给引擎。
      const { slot } = c.action;
      if (!exact(c.action, "type", "slot") || !Number.isInteger(slot) || slot < 1 || slot > 3)
        return null;
      const fuse = engine.project(s, seat).fuses[slot - 1];
      if (fuse === undefined) return null;
      action = { type: "cut", fuse };
    } else action = c.action;
    return engine.reduce(s, { gameId, actionId, seat, expectedVersion, action }, ctx);
  }

  /** @param {State} s @param {Binding & {epoch:number}} audience @param {number} at */
  function project(s, audience, at) {
    if (
      !bound(audience, s) ||
      (audience.seat !== null && !seated(audience.seat)) ||
      !Number.isSafeInteger(audience.epoch) ||
      audience.epoch < 0 ||
      !Number.isSafeInteger(at) ||
      at < s.now
    )
      return null;
    const { roomId, gameId, seat, epoch } = audience;
    const { phase, round, target, actor, players, last, reveal, hand, legal, fuses } =
      engine.project(s, seat);
    const due = engine.timer(s);
    /** @type {View} */
    const view = {
      roomId,
      gameId,
      ruleVersion,
      stateVersion: s.actionVersion,
      self: seat,
      clock: due ? { now: at, deadline: due.deadline } : null,
      game: {
        phase,
        round,
        target,
        actor,
        players,
        last,
        reveal,
        hand,
        legal,
        ...(fuses.length ? { ownFuses: fuses } : {}),
      },
      result: engine.finish(s),
    };
    return { frame: { game, epoch, view }, stateVersion: view.stateVersion };
  }

  /** @param {import("@odysseia/bluff-deck/fog-harbor").FogSnapshot} saved */
  function restore(saved) {
    if (saved?.ruleVersion !== ruleVersion || saved.data?.input?.ruleVersion !== ruleVersion)
      throw Error("雾港存档版本不匹配");
    const state = engine.restore(saved);
    if (!isDeepStrictEqual(engine.snapshot(state), saved)) throw Error("雾港存档与回放不符");
    return state;
  }

  /** @param {State} s @param {Seat} seat @param {"offline"|"online"} status @param {Context} ctx */
  function presence(s, seat, status, ctx) {
    return status === "offline" && seated(seat) && s.journal.input.ruleVersion === ruleVersion
      ? disconnectFogSeat(s, seat, ctx.now)
      : null;
  }

  /** @param {Result} result @param {Seat|null} seat */
  function summary(result, seat) {
    if (result?.reason === "all-left" && result.winner === null) return "本局无胜者";
    if (result?.reason !== "last" || !seated(result.winner) || !seated(seat)) return "本局结束";
    return result.winner === seat ? "本局获胜" : "本局落败";
  }

  // 待剪时退出或超时也会记为出局。只有最后实际剪中淘汰线才显示彩漆。
  /** @param {State} s */
  function outcome(s) {
    const last = s.journal.steps.at(-1);
    if (s.phase !== "finished") return { paint: null };
    if (last && "command" in last && last.command.action.type === "cut") {
      const seat = last.command.seat;
      if (s.reveal?.eliminated && !s.players[seat].forfeited) return { paint: seat };
    }
    // 质疑与离席一同结算时可能没有中间帧。只补回已经翻开的牌和公开裁决。
    const shown = engine.project(s, null).reveal;
    if (!shown) return { paint: null };
    const { target, seat, challenger, cards, penalized } = shown;
    return { paint: null, reveal: { target, seat, challenger, cards, penalized } };
  }

  return Object.freeze({
    game,
    /** @param {State} s */
    id: (s) => s.gameId,
    /** @param {State} s */
    version: (s) => s.actionVersion,
    review: () => false,
    /** @param {State} s */
    playerCount: (s) => engine.project(s, null).players.length,
    /** @param {State} s @param {Seat} seat */
    wonSeat: (s, seat) => seated(seat) && engine.project(s, null).players[seat]?.active === false,
    init,
    act,
    project,
    restore,
    presence,
    summary,
    outcome,
    snapshot: engine.snapshot,
    timer: engine.timer,
    timeout: engine.timeout,
    leave: engine.leave,
    finish: engine.finish,
  });
}

import type { RoomCommand, RoomView } from "@odysseia/core/room";
import type { GameContext } from "@odysseia/game-sdk";
import { uniqueCards } from "./cards.js";
import type { DoudizhuSpec, doudizhuEngine } from "./index.js";
import { type Action, type Seat, type Snapshot, type State, seats, type Three } from "./model.js";

type Setup = { gameId: string; turnMs: RoomView["turnMs"]; seats: readonly number[] };
type Act = Extract<RoomCommand<Action>, { type: "act" }>;

function uuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value)
  );
}

function fields(value: unknown, keys: string[]): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

function isAction(value: unknown): value is Action {
  if (fields(value, ["type"])) return value.type === "pass";
  if (fields(value, ["type", "yes"])) {
    return (
      (value.type === "call" || value.type === "rob" || value.type === "double") &&
      typeof value.yes === "boolean"
    );
  }
  return (
    fields(value, ["type", "cards"]) &&
    value.type === "play" &&
    Array.isArray(value.cards) &&
    value.cards.length > 0 &&
    value.cards.length <= 20 &&
    uniqueCards(value.cards)
  );
}

function isAct(value: unknown): value is Act {
  return (
    fields(value, ["type", "roomId", "actionId", "gameId", "expectedVersion", "action"]) &&
    value.type === "act" &&
    uuid(value.roomId) &&
    uuid(value.gameId) &&
    uuid(value.actionId) &&
    Number.isSafeInteger(value.expectedVersion) &&
    isAction(value.action)
  );
}

type PublicAction = "call" | "noCall" | "rob" | "noRob" | "double" | "noDouble" | "pass";

// 只按本副公开记录重建，旧快照无需保存额外状态。暗选在统一揭晓前不改变提示。
function table(view: DoudizhuSpec["view"], now: number) {
  const { gameId, version, phase, actor, landlord, deadline, bottom, counts, table, self } = view;
  let played: number[] | undefined;
  const seatActions: Three<PublicAction | null> = [null, null, null];
  for (const [index, item] of view.history.entries()) {
    if (item.type === "deal") {
      played = item.deal === view.deal ? [] : undefined;
      seatActions.fill(null);
    } else if (played) {
      switch (item.type) {
        case "call":
          seatActions[item.seat] = item.yes ? "call" : "noCall";
          break;
        case "rob":
          seatActions[item.seat] = item.yes ? "rob" : "noRob";
          break;
        case "reveal":
          for (const seat of seats) seatActions[seat] = item.choices[seat] ? "double" : "noDouble";
          break;
        case "play":
          played.push(...item.cards);
          seatActions[item.seat] = null;
          break;
        case "pass":
          // 隔手压过后，先前的「不要」仍属于原席。只有连续两过才换轮。
          if (view.history[index - 1]?.type === "pass") seatActions.fill(null);
          else seatActions[item.seat] = "pass";
          break;
        case "cancel":
        case "end":
          seatActions.fill(null);
          break;
      }
    }
  }
  return {
    gameId,
    version,
    phase,
    actor,
    landlord,
    seconds: deadline === null ? null : Math.max(0, Math.ceil((deadline - now) / 1000)),
    busy: false,
    bottom: landlord === null ? null : bottom,
    counts,
    table: table ? { seat: table.seat, cards: table.cards } : null,
    multipliers: view.multipliers.map(({ farmer, raw, capped }) => ({ farmer, raw, capped })),
    self: self ? { seat: self.seat, hand: self.hand, choice: self.choice } : null,
    ...(self ? { viewerSeat: self.seat } : {}),
    ...(played === undefined ? {} : { played }),
    ...(seatActions.some(Boolean) ? { seatActions } : {}),
  };
}

/** 只供服务端调用。房间先完成身份、观战授权、当前连接与回执去重，再按房串行调用。
 * timer、timeout、leave、snapshot、finish 沿用原引擎。事件和快照只留服务端。
 */
export function createFreeRoom(engine: typeof doudizhuEngine) {
  return {
    seats,
    init(input: Setup, ctx: GameContext<Seat>) {
      if (
        !uuid(input.gameId) ||
        (input.turnMs !== 20000 && input.turnMs !== 40000) ||
        !Array.isArray(input.seats) ||
        input.seats.length !== seats.length ||
        !seats.every((seat) => input.seats.includes(seat))
      )
        throw new Error("斗地主免费房开局参数不合法");
      return engine.init(
        {
          gameId: input.gameId,
          ruleVersion: "D1-R0.3",
          mode: "free",
          clock: input.turnMs === 20000 ? "standard" : "relaxed",
        },
        ctx,
      );
    },

    restore(gameId: string, saved: Snapshot) {
      if (!uuid(gameId) || saved.data.input.gameId !== gameId || saved.data.input.mode !== "free")
        throw new Error("斗地主免费房快照不匹配");
      return engine.restore(saved);
    },

    reduce(
      state: State,
      roomId: string,
      trustedSeat: number | null,
      raw: unknown,
      ctx: GameContext<Seat>,
    ) {
      const seat = seats.find((s) => s === trustedSeat);
      if (
        seat === undefined ||
        state.journal.input.mode !== "free" ||
        !isAct(raw) ||
        raw.roomId !== roomId
      )
        return null;
      // 加倍暗选只增长内部快照版本。引擎校验原始公开版本、局号、轮次和截止。
      const { gameId, expectedVersion, actionId, action } = raw;
      return engine.reduce(state, { gameId, expectedVersion, actionId, seat, action }, ctx);
    },

    project(state: State, trustedSeat: number | null, now: number) {
      const seat = trustedSeat === null ? null : seats.find((s) => s === trustedSeat);
      if (
        seat === undefined ||
        state.journal.input.mode !== "free" ||
        !Number.isSafeInteger(now) ||
        now < (state.journal.steps.at(-1)?.now ?? state.journal.start)
      )
        throw new Error("斗地主免费房投影参数不合法");
      return table(engine.project(state, seat), now);
    },
  };
}

/** 已确认的五人和八人共用规则。开局按协议版本锁定，房主不能覆盖。 */
export const confirmedRules = Object.freeze({
  lordPool: Object.freeze(["H01", "H13", "H25", "H40", "H48"] as const),
  lordExtra: 3,
  candidates: 5,
  opening: 4,
  firstDraw: 2,
  draw: 2,
  rebelReward: 3,
  punishLord: true,
  direction: 1,
  rescueOrder: "turn",
  emptyPile: "abort",
  ms: Object.freeze({
    lord: 30_000,
    choose: 30_000,
    play: 40_000,
    respond: 10_000,
    counter: 5_000,
    skill: 10_000,
    rescue: 10_000,
    discard: 15_000,
  }),
});

/** 其余口径仅用于隔离试局，不代表正式版本。 */
export const trial = Object.freeze({
  ...confirmedRules,
  counterOrder: "turn",
  maxRounds: 200,
  exit: "keep-seat",
  selection: "first",
  forcedDiscard: "hand-order",
});

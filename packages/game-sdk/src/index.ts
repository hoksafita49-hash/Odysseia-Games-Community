import type { Action, BluffSpec, Seat } from "./bluff.js";

export type { Action, BluffSpec, Card, GameInput, GameView, Rank, Seat, Theory } from "./bluff.js";
export { seats } from "./bluff.js";

/** 引擎自定席位范围、响应窗口、视图与终局结构。SDK 不导入任何玩法实现。 */
export interface EngineSpec {
  seat: number;
  action: unknown;
  event: unknown;
  input: { gameId: string; ruleVersion: string };
  view: unknown;
  snapshot: unknown;
  result: unknown;
}
export function isSeat(value: unknown, count: number): value is number {
  return (
    Number.isSafeInteger(count) &&
    count > 0 &&
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value < count
  );
}
export interface GameContext<S extends number = Seat> {
  /** 按服务端权威受理序排列，同刻动作或超时裁决后再合并离席，终局只判一次。 */
  leaving?: readonly S[];
  /** 服务端逻辑毫秒，平台暂停期间不推进。 */
  now: number;
  /** [0, maxExclusive) 无偏整数。由服务端保存抽取记录。 */
  random(maxExclusive: number): number;
}
export interface GameCommand<A = Action, S extends number = Seat> {
  gameId: string;
  actionId: string;
  expectedVersion: number;
  seat: S;
  action: A;
}
export interface Timer {
  /** 多响应窗口时指向当前需唤醒的窗口，详细响应保存在状态中。 */
  windowId?: string;
  generation: number;
  deadline: number;
}
export interface GameEvent {
  type: string;
  [key: string]: unknown;
}
export interface Step<State, E = GameEvent> {
  state: State;
  events: readonly E[];
}
export interface GameSnapshot<Data = unknown, Version extends string = "Y-0.3"> {
  ruleVersion: Version;
  stateVersion: number;
  eventSeq: number;
  data: Data;
}
/** 引擎必须纯转换，失败返回 null 且不抽随机。动作仅在当前计时窗内受理。
 * 运行时按局、可信席位、动作 ID 去重。状态版本每次成功递增，事件序号按事件递增。
 * 状态、事件和快照只存服务端，前端仅接收 project 与 finish 的公开结果。 */
export interface GameEngine<State, Spec extends EngineSpec = BluffSpec> {
  init(input: Spec["input"], ctx: GameContext<Spec["seat"]>): Step<State, Spec["event"]>;
  reduce(
    state: State,
    command: GameCommand<Spec["action"], Spec["seat"]>,
    ctx: GameContext<Spec["seat"]>,
  ): Step<State, Spec["event"]> | null;
  timeout(
    state: State,
    timer: Timer,
    ctx: GameContext<Spec["seat"]>,
  ): Step<State, Spec["event"]> | null;
  /** seats 按服务端权威受理序排列。顺序敏感的玩法不得按颜色或席号推断。 */
  leave(
    state: State,
    seats: readonly Spec["seat"][],
    ctx: GameContext<Spec["seat"]>,
  ): Step<State, Spec["event"]> | null;
  timer(state: State): Timer | null;
  project(state: State, seat: Spec["seat"] | null): Spec["view"];
  snapshot(state: State): Spec["snapshot"];
  restore(data: Spec["snapshot"]): State;
  finish(state: State): Spec["result"] | null;
}

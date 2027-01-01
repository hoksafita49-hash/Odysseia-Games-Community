import {
  type Action,
  type DoudizhuSpec,
  doudizhuFreeRoom,
  doudizhuEngine as engine,
  type Seat,
  type Snapshot,
} from "@odysseia/doudizhu";
import type { DView } from "../src/table-views.js";

type Projection = DoudizhuSpec["view"];

/**
 * 仅从当前受众获准的投影生成展示字段。
 * 不传递历史原文、倍率来源、引擎事件、命令或快照。
 */
export function toDView(projection: Projection, now: number): DView {
  const { self, table, deadline, landlord, bottom } = projection;

  // 只认本副牌对应的公开发牌记录。缺少起点时不伪造完整累计。
  let played: number[] | undefined;
  for (const item of projection.history) {
    if (item.type === "deal") {
      played = item.deal === projection.deal ? [] : undefined;
    } else if (item.type === "play") {
      played?.push(...item.cards);
    }
  }

  return {
    gameId: projection.gameId,
    version: projection.version,
    phase: projection.phase,
    actor: projection.actor,
    landlord,
    seconds: deadline === null ? null : Math.max(0, Math.ceil((deadline - now) / 1000)),
    busy: false,
    bottom: landlord !== null && bottom !== null ? [...bottom] : null,
    counts: [...projection.counts],
    table: table ? { seat: table.seat, cards: [...table.cards] } : null,
    multipliers: projection.multipliers.map(({ farmer, raw, capped }) => ({
      farmer,
      raw,
      capped,
    })),
    self: self
      ? {
          seat: self.seat,
          hand: [...self.hand],
          choice: self.choice,
        }
      : null,
    ...(self ? { viewerSeat: self.seat } : {}),
    ...(played === undefined ? {} : { played }),
  };
}

/**
 * 工程隔离样本。固定抽取剩余实体中的第一张，首叫席为 0。
 * 所有时间均为外部注入的逻辑毫秒。
 */
function trace(viewer: 0 | null): DView[];
function trace(viewer: "pair"): readonly [DView, DView];
function trace(viewer: "straight"): DView;
function trace(viewer: 0 | null | "pair" | "straight"): DView | DView[] | readonly [DView, DView] {
  const gameId = viewer === "straight" ? "visual-d1-straight" : "visual-d1-r1";
  const random = () => 0;
  let now = 1000;
  let serial = 0;
  let state = engine.init(
    {
      gameId,
      ruleVersion: "D1-R0.3",
      mode: "free",
      clock: "standard",
    },
    { now, random },
  ).state;

  const frames: DView[] = [];

  function capture() {
    if (viewer === 0 || viewer === null) frames.push(toDView(engine.project(state, viewer), now));
  }

  function command(seat: Seat, action: Action) {
    now += 1000;
    const { version } = engine.project(state, null);
    const next = engine.reduce(
      state,
      {
        gameId,
        seat,
        expectedVersion: version,
        actionId: `visual-d1-${++serial}`,
        action,
      },
      { now, random },
    );
    if (!next) throw new Error(`斗地主轨迹第 ${serial} 步未获接受`);
    state = next.state;
  }

  function advance(seat: Seat, action: Action) {
    command(seat, action);
    capture();
  }

  capture();

  // 0 叫，1 抢，2 不抢，0 抢回。两次有效抢地主。
  advance(0, { type: "call", yes: true });
  advance(1, { type: "rob", yes: true });
  advance(2, { type: "rob", yes: false });
  advance(0, { type: "rob", yes: true });

  // 本人明确选择不加倍，false 必须与未选择的 null 区分。
  advance(0, { type: "double", yes: false });

  // 其他席的暗选只交引擎，不因其私有动作生成额外展示帧。
  command(1, { type: "double", yes: true });
  command(2, { type: "double", yes: false });

  const timer = engine.timer(state);
  if (!timer) throw new Error("斗地主加倍窗口缺少计时器");
  now = timer.deadline;
  const revealed = engine.timeout(state, timer, { now, random });
  if (!revealed) throw new Error("斗地主加倍截止未获接受");
  state = revealed.state;
  if (viewer === "straight") {
    command(0, { type: "play", cards: [18, 12, 9, 6, 0] });
    command(1, { type: "pass" });
    return {
      ...doudizhuFreeRoom.project(state, 2, now),
      seats: ["云帆", "小禾", "青舟"].map((name) => ({ name })),
    };
  }
  if (viewer === "pair") {
    const landlord = toDView(engine.project(state, 0), now);
    const farmer = toDView(engine.project(state, 1), now);
    if (landlord.landlord !== 0 || landlord.self?.seat !== 0 || farmer.self?.seat !== 1)
      throw new Error("斗地主双席首出投影不符合预期");
    return [landlord, farmer] as const;
  }
  capture();

  // 本人先出明示底牌中的大王，两家过牌后清桌。
  advance(0, { type: "play", cards: [53] });
  advance(1, { type: "pass" });
  advance(2, { type: "pass" });

  // 原始快照始终留在轨迹驱动层，恢复后重新调用 project。
  const saved: Snapshot = JSON.parse(JSON.stringify(engine.snapshot(state)));
  state = engine.restore(saved);
  capture();

  // 恢复后继续正式命令。本人出 3，对手跟 4，第二次清桌。
  advance(0, { type: "play", cards: [0] });
  advance(1, { type: "play", cards: [4] });
  advance(2, { type: "pass" });
  advance(0, { type: "pass" });

  return frames;
}

/** 本人视角，不包含其他席位的私有投影。 */
export function d1Frames(): DView[] {
  return trace(0);
}

/** 从相同初始条件独立驱动的纯公开观战视角。 */
export function d1SpectatorFrames(): DView[] {
  return trace(null);
}

/** 上家过牌后，保留五张顺子及公开提示的农民本人投影。 */
export function d1Straight(): DView {
  return trace("straight");
}

/** 同一首出时点的地主、农民本人投影，供隔离双页分别挂载。 */
export function d1Pair(): readonly [DView, DView] {
  return trace("pair");
}

import {
  sichuanEngine as engine,
  type Response,
  type Seat,
  type SichuanAction,
  seats,
  sichuanRules,
} from "@odysseia/mahjong";
import type { MahjongView, ResponseOption, TileMove } from "../src/table-views.js";

type Projection = ReturnType<typeof engine.project>;
type Mine = NonNullable<MahjongView["mine"]>;
const { required } = sichuanRules;

function response(choice: Response): ResponseOption {
  return "tiles" in choice
    ? { kind: choice.kind, tiles: [...choice.tiles] }
    : { kind: choice.kind };
}

function move(action: SichuanAction): TileMove {
  switch (action.kind) {
    case "discard":
    case "addedKong":
    case "concealedKong":
      return { kind: action.kind, tile: action.tile };
    case "self":
      return { kind: "self" };
    case "respond":
      return { kind: "respond", choice: response(action.choice) };
    default:
      throw Error("摸打投影包含其他阶段的动作");
  }
}

function privateView(m: Projection["mine"]): MahjongView["mine"] {
  if (!m) return null;
  const mine: Mine = {
    hand: { concealed: [...m.hand.concealed] },
    passed: m.passed,
  };
  if (m.sent) mine.sent = [...m.sent];
  if (m.received) mine.received = [...m.received];

  if ("locked" in m) {
    const lock = m.locked;
    if (lock === null || typeof lock === "number") mine.locked = lock;
    else if (Array.isArray(lock)) mine.locked = [...lock];
    else mine.locked = response(lock);
  }
  if ("suits" in m) mine.suits = [...m.suits];
  if ("responses" in m) mine.responses = m.responses.map(response);
  if ("drawn" in m) mine.drawn = m.drawn;
  if ("actions" in m) mine.actions = m.actions.map(move);
  return mine;
}

// 只接收按可信席位生成的授权投影。旁观入口即使误传本人投影也不复制私有字段。
export function toM2View(p: Projection, viewerSeat: Seat | null, now: number): MahjongView {
  return {
    gameId: p.gameId,
    variant: "四川麻将",
    version: p.version,
    stage: p.phase,
    seconds: p.deadline === null ? null : Math.max(0, Math.ceil((p.deadline - now) / 1000)),
    busy: false,
    dealer: p.dealer,
    actor: p.actor,
    remaining: p.remaining,
    seats: seats.map((seat) => ({ name: `测试席 ${seat + 1}` })),
    ...(viewerSeat === null ? {} : { viewerSeat }),
    counts: p.hands.map((hand) => hand.count),
    river: p.river.map(({ seat, face, taken }) => ({ seat, face, taken })),
    melds: p.hands.map((hand) =>
      hand.melds.map((meld) =>
        meld.kind === "concealedKong"
          ? { kind: "concealedKong" as const }
          : { kind: meld.kind, faces: [...meld.faces] },
      ),
    ),
    missing: p.missing === null ? null : [...p.missing],
    direction: p.direction,
    batches: p.batches.map(({ kind, wins }) => ({
      kind,
      wins: wins.map(({ seat }) => ({ seat })),
    })),
    offer: p.offer ? { kind: p.offer.kind, source: p.offer.source, face: p.offer.face } : null,
    mine: viewerSeat === null ? null : privateView(p.mine),
  };
}

// 仅用于隔离验证。确定性随机源控制庄位和少量洗牌交换，实际发牌、
// 换牌、定缺、碰牌、胡牌与续局全部由公开引擎入口裁决。
function replayM2() {
  const frames: MahjongView[] = [];
  const swaps = new Map<number, number>([
    [59, 27],
    [58, 43],
    // 让 3 席也听第二张弃牌，合法放弃后仍由 2 席首胡。0 席有缺门，无须过牌。
    [53, 31],
    [51, 11],
    [16, 8],
  ]);
  let first = true;
  let now = 0;
  let sequence = 0;
  const gameId = "visual-m2-r1";
  let state = engine.init(
    { gameId, ruleVersion: "M2-R0.3", mode: "free", timing: "standard" },
    {
      now,
      random(limit) {
        if (first) {
          first = false;
          return 0;
        }
        const index = limit - 1;
        return swaps.get(index) ?? index;
      },
    },
  ).state;

  function capture(seat: Seat | null = 0) {
    const projection = engine.project(state, seat);
    if (seat === null && projection.mine !== null) {
      throw new Error("四川麻将观战原始投影仍携带私有数据");
    }
    frames.push(toM2View(projection, seat, now));
  }

  function submit(seat: Seat, action: SichuanAction) {
    const p = engine.project(state, seat);
    const step = engine.reduce(
      state,
      {
        gameId: p.gameId,
        expectedVersion: p.version,
        actionId: `m2-${++sequence}`,
        seat,
        action,
      },
      { now, random: () => 0 },
    );
    if (!step) throw Error(`四川投影样本动作未获接受：${action.kind}`);
    state = step.state;
  }

  function expire() {
    const timer = required(engine.timer(state) ?? undefined);
    now = timer.deadline;
    const step = engine.timeout(state, timer, { now, random: () => 0 });
    if (!step) throw Error("四川投影样本收窗失败");
    state = step.state;
  }

  function restore() {
    state = engine.restore(JSON.parse(JSON.stringify(engine.snapshot(state))));
  }

  function discard(seat: Seat, tile: number) {
    const mine = engine.project(state, seat).mine;
    if (!mine || !("actions" in mine)) throw Error("缺少本人摸打投影");
    const action = mine.actions.find((a) => a.kind === "discard" && a.tile === tile);
    submit(seat, required(action));
  }

  function respond(seat: Seat, kind: "pong" | "pass" | "win") {
    const mine = engine.project(state, seat).mine;
    if (!mine || !("responses" in mine)) throw Error("缺少本人响应投影");
    const choice = required(mine.responses.find((r) => r.kind === kind));
    submit(seat, { kind: "respond", choice });
  }

  capture(); // 0 起手
  for (const seat of seats) {
    const hand = required(engine.project(state, seat).mine?.hand.concealed);
    submit(seat, { kind: "swap", tiles: hand.slice(0, 3) });
  }
  capture(); // 1 已锁换牌，尚未揭晓方向

  expire();
  capture(); // 2 统一换牌完成，进入定缺
  now += 1000;
  for (const seat of seats) {
    submit(seat, { kind: "missing", suit: seat === 0 ? 0 : 2 });
  }
  capture(); // 3 本人锁缺万
  restore();
  capture(); // 4 同窗恢复
  capture(null); // 5 同窗旁观

  expire();
  capture(); // 6 定缺公开，庄家摸打
  discard(0, 3);
  capture(); // 7 首张弃牌
  respond(1, "pong");
  expire();
  capture(); // 8 碰牌完成，原河牌已领取

  discard(1, 49);
  capture(3); // 9 第二张弃牌，3 席可胡
  respond(3, "pass");
  capture(3); // 10 本人响应私锁
  respond(2, "win");
  expire();
  restore();
  capture(); // 11 首胡后继续血战

  if (engine.project(state, 2).mine !== null) {
    throw Error("已胡席仍携带私有投影");
  }
  capture(2); // 12 已胡席旁观
  capture(null); // 13 普通旁观

  function player(seat: Seat) {
    const view = toM2View(engine.project(state, seat), seat, now);
    if (!view.mine || view.stage !== "turn" || view.seconds === null || view.seconds <= 5) {
      throw Error("四川双人记牌样本缺少可展开记牌器的在局席");
    }
    return view;
  }
  return { frames, player };
}

export function m2Frames(): MahjongView[] {
  return replayM2().frames;
}

export function m2Pair(): readonly [MahjongView, MahjongView] {
  const { player } = replayM2();
  return [player(0), player(1)];
}

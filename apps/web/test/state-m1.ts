import {
  standardEngine as engine,
  type Response,
  type Seat,
  type StandardAction,
  type StandardSpec,
  standardVersion,
} from "@odysseia/mahjong";
import type { MahjongView, ResponseOption, TileMove } from "../src/table-views.js";

type Projection = StandardSpec["view"];

function response(choice: Response): ResponseOption {
  if ("tiles" in choice) {
    return { kind: choice.kind, tiles: [...choice.tiles] };
  }
  return { kind: choice.kind };
}

function move(action: StandardAction): TileMove {
  if (action.kind === "respond") {
    return { kind: "respond", choice: response(action.choice) };
  }
  if (action.kind === "self") return { kind: "self" };
  return { kind: action.kind, tile: action.tile };
}

// 仅接收对应受众的 project 结果。当前逻辑时钟由隔离驱动提供。
export function toM1View(projection: Projection, viewer: Seat | null, now: number): MahjongView {
  const { phase, deadline } = projection;
  const mine = viewer === null ? null : projection.mine;
  const offer =
    phase.kind === "discard" || phase.kind === "rob"
      ? { kind: phase.kind, source: phase.seat, face: phase.face }
      : null;

  return {
    gameId: projection.gameId,
    version: projection.version,
    variant: "大众麻将",
    stage: phase.kind === "turn" ? "turn" : phase.kind === "end" ? "end" : "response",
    actor: phase.kind === "turn" ? phase.seat : null,
    dealer: projection.dealer,
    seconds: deadline === null ? null : Math.max(0, Math.ceil((deadline - now) / 1000)),
    busy: false,
    remaining: projection.wallCount,
    counts: projection.players.map((player) => player.count),
    seats: projection.players.map((_, index) => ({ name: `测试席${index + 1}` })),
    ...(viewer !== null && mine ? { viewerSeat: viewer } : {}),
    river: projection.river.map(({ seat, face, takenBy }) => ({
      seat,
      face,
      takenBy,
    })),
    melds: projection.players.map((player) =>
      player.melds.map((meld) =>
        meld.kind === "concealedKong"
          ? { kind: "concealedKong" as const }
          : { kind: meld.kind, faces: [...meld.faces] },
      ),
    ),
    offer,
    result: projection.result ? { winners: [...projection.result.winners] } : null,
    mine: mine
      ? {
          hand: { concealed: [...mine.hand.concealed] },
          drawn: mine.drawn,
          locked: mine.locked ? response(mine.locked) : null,
          actions: mine.actions.map(move),
        }
      : null,
  };
}

// 合成隔离样例。固定返回合法随机下标 0，由正式引擎自行洗牌和发牌。
function playToClaim() {
  let now = 0;
  let serial = 0;
  let state = engine.init(
    {
      gameId: "视觉隔离大众麻将",
      ruleVersion: standardVersion,
      mode: "free",
      timing: "standard",
    },
    { now, random: () => 0 },
  ).state;

  const frames: MahjongView[] = [];

  function view(seat: Seat | null) {
    const projection = engine.project(state, seat);
    if (seat === null && projection.mine !== null) {
      throw new Error("大众麻将观战原始投影必须满足 mine === null");
    }
    return toM1View(projection, seat, now);
  }

  function context() {
    return {
      now,
      random: (): number => {
        throw new Error("发牌完成后不应重新抽取随机数");
      },
    };
  }

  function act(seat: Seat, matches: (action: TileMove) => boolean) {
    const current = view(seat);
    const action = current.mine?.actions?.find(matches);
    if (!action) throw new Error("当前本人投影缺少预期合法动作");

    now += 250;
    serial++;
    const step = engine.reduce(
      state,
      {
        gameId: current.gameId,
        seat,
        expectedVersion: current.version,
        actionId: `视觉动作${serial}`,
        action,
      },
      context(),
    );
    if (!step) throw new Error("正式引擎拒绝了投影给出的合法动作");
    state = step.state;
  }

  function expire() {
    const timer = engine.timer(state);
    if (!timer) throw new Error("预期中的行动窗缺少计时器");
    now = timer.deadline;
    const step = engine.timeout(state, timer, context());
    if (!step) throw new Error("正式引擎拒绝当前窗口的到期事件");
    state = step.state;
  }

  // 0 庄家本人开局。1 下家收到弃牌。2 同窗旁观。
  frames.push(view(0));
  act(0, (a) => a.kind === "discard" && a.tile === 4);
  frames.push(view(1), view(null));

  // 席 1 持有同面的三个实体，选择非首组，保留实体 5。
  act(
    1,
    (a) =>
      a.kind === "respond" &&
      a.choice.kind === "pong" &&
      a.choice.tiles[0] === 6 &&
      a.choice.tiles[1] === 7,
  );

  // 3 本人锁碰。4 锁碰后旁观。5、6 恢复后的同一对视图。
  frames.push(view(1), view(null));
  state = engine.restore(JSON.parse(JSON.stringify(engine.snapshot(state))));
  frames.push(view(1), view(null));

  // 7、8 到点碰牌，原弃牌成为历史引用。
  expire();
  return { frames, view, act, expire };
}

export function m1Pair(): readonly [MahjongView, MahjongView] {
  const { view } = playToClaim();
  return [view(1), view(0)];
}

export function m1Frames(): MahjongView[] {
  const { frames, view, act, expire } = playToClaim();
  frames.push(view(1), view(null));

  // 9 碰后弃牌。10 无人响应，下一席正常摸牌。
  act(1, (a) => a.kind === "discard" && a.tile === 8);
  frames.push(view(null));
  expire();
  frames.push(view(2));

  // 席 2、3、0 依次超时摸打，回到席 1。
  for (let i = 0; i < 3; i++) {
    expire();
    expire();
  }

  // 11 本人可补杠。12 抢杠窗旁观。13、14 全过后的本人和旁观。
  frames.push(view(1));
  act(1, (a) => a.kind === "addedKong" && a.tile === 5);
  frames.push(view(null));
  expire();
  frames.push(view(1), view(null));

  return frames;
}

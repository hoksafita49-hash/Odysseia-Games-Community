import { type Action, type Seat, type State, xiangqi } from "@odysseia/xiangqi";

export type XView = import("../src/table-views.js").ChessView;
type Projection = ReturnType<typeof xiangqi.project>;

const gameId = "visual-x1";
const red: Seat = 1;
const black: Seat = 0;

// 仅接收引擎按受众生成的投影。时间为同一局的服务端逻辑毫秒。
export function toXView(p: Projection, now?: number | null): XView {
  const at = typeof now === "number" && Number.isSafeInteger(now) && now >= p.opened ? now : null;
  const stopped = p.result !== null || p.ruling?.type === "review";
  const remaining =
    !stopped && at !== null && p.deadline !== null ? Math.max(0, p.deadline - at) : null;
  const clocks = { red: p.clocks.red, black: p.clocks.black };
  if (remaining !== null) clocks[p.turn] = remaining;

  const view: XView = {
    gameId: p.gameId,
    red: p.red,
    turn: p.turn,
    check: p.check,
    clocks,
    seconds: remaining === null ? null : Math.ceil(remaining / 1000),
    busy: !stopped && remaining === null,
    board: p.board.map((piece) =>
      piece === null ? null : { kind: piece.kind, color: piece.color },
    ),
    line: p.line.map(({ from, to }) => ({ from, to })),
    ruling:
      p.ruling?.type === "review" || p.ruling?.type === "change" ? { type: p.ruling.type } : null,
    result: p.result ? { winner: p.result.winner, reason: p.result.reason } : null,
  };

  // 公开帧不补本人字段，也不携带请求、申请次数或内部棋子编号。
  if (p.seat !== 0 && p.seat !== 1) return view;

  view.seat = p.seat;
  view.viewerSeat = p.seat;
  if (at === null || remaining === null || remaining === 0) return view;

  view.now = at;
  if (p.legal !== undefined) {
    view.legal = p.legal.map(({ from, to }) => ({ from, to }));
  }

  const request = p.pending;
  view.pending =
    request && request.expires > at
      ? {
          kind: request.kind,
          id: request.id,
          by: request.by,
          expires: request.expires,
        }
      : null;
  return view;
}

function advance(s: State, seat: Seat, action: Action, now: number): State {
  const step = xiangqi.reduce(
    s,
    {
      gameId,
      seat,
      action,
      actionId: `visual-x1-${s.version}`,
      expectedVersion: s.version,
    },
    {
      now,
      random() {
        throw new Error("象棋行棋期间不应再次分色");
      },
    },
  );
  if (!step) throw new Error(`象棋视觉样例动作被拒绝：${action.type}`);
  return step.state;
}

// 帧序为红方开局、黑方待答、同刻快照恢复、公开观战、黑方落子后红方。
// 只返回展示白名单。合成身份按绝对席号排列，与执棋颜色分离。
export function x1Frames(): XView[] {
  const initial = xiangqi.init(
    { gameId, ruleVersion: "X1", clock: "standard" },
    {
      now: 0,
      random(maxExclusive) {
        if (maxExclusive !== 2) throw new Error("象棋分色范围变化");
        return red;
      },
    },
  ).state;

  const moved = advance(initial, red, { type: "move", from: "h2", to: "e2" }, 8000);
  const request = advance(moved, red, { type: "requestUndo" }, 9000);
  const restored = xiangqi.restore(JSON.parse(JSON.stringify(xiangqi.snapshot(request))));
  const answeredByMove = advance(restored, black, { type: "move", from: "h9", to: "g7" }, 11000);

  const frame = (s: State, seat: Seat | null, now: number): XView => ({
    ...toXView(xiangqi.project(s, seat), now),
    seats: [{ name: "甲席" }, { name: "乙席" }],
  });

  return [
    frame(initial, red, 0),
    frame(request, black, 10000),
    frame(restored, black, 10000),
    frame(restored, null, 10000),
    frame(answeredByMove, red, 12000),
  ];
}

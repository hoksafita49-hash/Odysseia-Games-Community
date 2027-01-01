import type {
  ChessAction,
  ChessView,
  DAction,
  DView,
  MAction,
  MahjongView,
} from "./table-views.js";

type ChessControl = "resign" | "offerDraw" | "requestUndo";
type Projection =
  | { game: "d1"; view: DView }
  | { game: "x1"; view: ChessView; allowed?: readonly ChessControl[] }
  | { game: "m1"; view: MahjongView & { variant: "大众麻将" } }
  | { game: "m2"; view: MahjongView & { variant: "四川麻将" } };

// 由宿主按已认证订阅分配代次。切身份、换席或重订阅时递增，旧帧不得重新打标。
// seat 为 null 表示观战。偏好命名空间只从当前宿主取得，不能沿用投影里的旧值。
export interface TableAudience {
  readonly epoch: number;
  readonly game: Projection["game"];
  readonly gameId: string;
  readonly seat: number | null;
  readonly preferenceKey?: string;
}

export type TableFrame = {
  readonly epoch: number;
  // 同一逻辑毫秒轴上的采样与主窗截止。version 是公开窗口版本。
  readonly clock?: { now: number; deadline: number | null; version: number };
} & Projection;
type Play<A> = { gameId: string; expectedVersion: number; action: A };
export type TableIntent =
  | ({ game: "d1" } & Play<DAction>)
  | ({ game: "m1" | "m2" } & Play<MAction>)
  | { game: "x1"; gameId: string; action: ChessAction };

// 只认当前公开批次中的胜席。离席没有公开证明，必须由宿主换代后另订观战。
export function frozenWinner(f: TableFrame) {
  if (f.game !== "m2" || f.view.viewerSeat === undefined) return false;
  const seat = f.view.viewerSeat;
  return f.view.batches?.some((batch) => batch.wins.some((win) => win.seat === seat)) === true;
}

export function underReview(f: TableFrame) {
  return (
    (f.game === "d1" && f.view.phase === "review") ||
    (f.game === "x1" && f.view.ruling?.type === "review")
  );
}

export function tableKey(a: TableAudience, f: TableFrame | null): string | null {
  if (
    !f ||
    !Number.isSafeInteger(a.epoch) ||
    a.epoch < 0 ||
    f.epoch !== a.epoch ||
    f.game !== a.game ||
    !a.gameId.trim() ||
    f.view.gameId !== a.gameId ||
    f.view.viewerSeat !== (f.game === "d1" && underReview(f) ? undefined : (a.seat ?? undefined))
  )
    return null;

  const seat = a.seat;
  const size = a.game === "d1" ? 3 : a.game === "x1" ? 2 : 4;
  if (seat !== null && (!Number.isInteger(seat) || seat < 0 || seat >= size)) return null;
  switch (f.game) {
    case "d1":
      if (underReview(f)) {
        if (f.view.self !== null || f.view.seconds !== null) return null;
      } else if (seat === null ? f.view.self !== null : f.view.self?.seat !== seat) return null;
      break;
    case "x1":
      if (!Array.isArray(f.view.board) || f.view.board.length !== 90) return null;
      if (f.view.seat !== (seat ?? undefined)) return null;
      if (seat === null && (f.view.legal || f.view.pending || f.allowed?.length)) return null;
      break;
    case "m1":
    case "m2":
      if (f.view.variant !== (f.game === "m1" ? "大众麻将" : "四川麻将")) return null;
      if (seat === null || frozenWinner(f)) {
        if (f.view.mine !== null) return null;
      } else if (!f.view.mine) return null;
      break;
    default:
      return null;
  }
  // 同一受众的后续版本复用实例，保留子组件的版号保护和未决提交。
  return JSON.stringify([
    a.epoch,
    a.game,
    a.gameId,
    seat,
    a.preferenceKey,
    frozenWinner(f),
    underReview(f),
  ]);
}

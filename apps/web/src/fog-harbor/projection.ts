import type { Action, Seat } from "@odysseia/game-sdk";

export type { Seat };
export type Theme = "sun" | "moon" | "star";
export type Face = Theme | "wild";
export type Wire = 0 | 1 | 2;
export const wires = [0, 1, 2] as const;
export const colors = ["红", "黄", "蓝"] as const;
export const faces = { sun: "太阳", moon: "月亮", star: "星星", wild: "魔术师" } as const;

export interface Audience {
  readonly epoch: number;
  readonly roomId: string;
  readonly gameId: string;
  readonly seat: Seat | null;
}

export type Player = {
  readonly seat: Seat;
  readonly displayName: string;
  readonly active: boolean;
  readonly online: boolean | null;
  readonly count: number;
} & (
  | { readonly cut: readonly Wire[]; readonly remainingFuses?: never }
  | { readonly remainingFuses: number; readonly cut?: never }
);

// 单受众协议只公开根数，位置是当前按钮序号，不还原物理引线。
export function available(p: Player, w: Wire) {
  return p.cut ? !p.cut.includes(w) : w < p.remainingFuses;
}

interface PrivateView {
  readonly seat: Seat;
  readonly hand: readonly { readonly id: string; readonly rank: Face }[];
  readonly legal: readonly ("play" | "challenge")[];
  readonly choices: readonly Wire[];
}

export interface PublicReveal {
  readonly seat: Seat;
  readonly challenger: Seat;
  readonly target: Theme;
  readonly cards: readonly Face[];
  readonly penalized: Seat;
}

export interface Reveal extends PublicReveal {
  readonly id: string;
  readonly round?: number;
  readonly outcome: { readonly wire: Wire | null; readonly eliminated: boolean } | null;
}

export interface FogFrame {
  readonly epoch: number;
  readonly roomId: string;
  readonly gameId: string;
  readonly viewerSeat: Seat | null;
  readonly stateVersion: number;
  readonly round: number;
  readonly phase: "play" | "reveal" | "cut" | "wait" | "finished";
  readonly actor: Seat | null;
  readonly target: Theme;
  readonly players: readonly Player[];
  readonly last: { readonly seat: Seat; readonly count: number } | null;
  readonly reveal: Reveal | null;
  readonly mine: PrivateView | null;
  readonly winner: Seat | null;
  // 未给计时规则时不造秒数。暂停、待定裁决由宿主投影为 wait。
  readonly clock: { readonly now: number; readonly deadline: number } | null;
}

export type FogAction = Action | { type: "cut"; wire: Wire };
export type FogIntent = {
  roomId: string;
  gameId: string;
  epoch: number;
  expectedVersion: number;
  action: FogAction;
};

function integer(n: number) {
  return Number.isSafeInteger(n) && n >= 0;
}

function seat(n: number) {
  return integer(n) && n < 4;
}

function theme(value: string) {
  return value === "sun" || value === "moon" || value === "star";
}

function face(value: string) {
  return value === "wild" || theme(value);
}

export function validReveal(r: PublicReveal) {
  return (
    theme(r.target) &&
    seat(r.seat) &&
    seat(r.challenger) &&
    r.seat !== r.challenger &&
    (r.penalized === r.seat || r.penalized === r.challenger) &&
    Array.isArray(r.cards) &&
    r.cards.length >= 1 &&
    r.cards.length <= 3 &&
    r.cards.every(face)
  );
}

function unique<T>(values: readonly T[]) {
  return new Set(values).size === values.length;
}

function valid(f: FogFrame) {
  const { players, mine, last, reveal, clock } = f;
  if (
    !integer(f.stateVersion) ||
    !integer(f.round) ||
    !theme(f.target) ||
    !["play", "reveal", "cut", "wait", "finished"].includes(f.phase) ||
    !(f.actor === null || seat(f.actor)) ||
    !(f.winner === null || seat(f.winner)) ||
    (f.winner !== null && f.phase !== "finished") ||
    (clock !== null && (!integer(clock.now) || !integer(clock.deadline))) ||
    !Array.isArray(players) ||
    players.length !== 4 ||
    !unique(players.map((p) => p.seat))
  )
    return false;
  for (const p of players) {
    if (
      !seat(p.seat) ||
      typeof p.displayName !== "string" ||
      (p.online !== null && typeof p.online !== "boolean") ||
      typeof p.active !== "boolean" ||
      !integer(p.count) ||
      p.count > 5 ||
      (p.remainingFuses !== undefined
        ? p.cut !== undefined || !integer(p.remainingFuses) || p.remainingFuses > 3
        : !Array.isArray(p.cut) || !unique(p.cut) || !p.cut.every((n: Wire) => wires.includes(n)))
    )
      return false;
  }
  if (
    last !== null &&
    (!seat(last.seat) || !integer(last.count) || last.count < 1 || last.count > 3)
  )
    return false;
  if (
    reveal !== null &&
    (!reveal.id ||
      !validReveal(reveal) ||
      (reveal.outcome !== null &&
        ((reveal.outcome.wire !== null && !wires.includes(reveal.outcome.wire)) ||
          typeof reveal.outcome.eliminated !== "boolean")))
  )
    return false;
  if (mine === null) return true;
  const me = players.find((p) => p.seat === f.viewerSeat);
  return (
    !!me?.active &&
    mine.seat === f.viewerSeat &&
    Array.isArray(mine.hand) &&
    mine.hand.length === me.count &&
    unique(mine.hand.map((c) => c.id)) &&
    mine.hand.every((c) => typeof c.id === "string" && !!c.id && face(c.rank)) &&
    Array.isArray(mine.legal) &&
    mine.legal.every((k) => k === "play" || k === "challenge") &&
    Array.isArray(mine.choices) &&
    unique(mine.choices) &&
    mine.choices.every((w) => wires.includes(w))
  );
}

// 只记当前订阅的公有版与截止，不缓存上一位的投影、暗牌或动作。
export function receiver() {
  let epoch = -1;
  let identity = "";
  let version = -1;
  let end: number | null = null;
  let clockKey = "";
  let extended = false;
  return (a: Audience, f: FogFrame | null, at: number) => {
    if (
      !integer(a.epoch) ||
      a.epoch < epoch ||
      !a.roomId ||
      !a.gameId ||
      (a.seat !== null && !seat(a.seat))
    )
      return null;
    const key = JSON.stringify([a.roomId, a.gameId, a.seat]);
    if (a.epoch !== epoch) {
      epoch = a.epoch;
      identity = key;
      version = -1;
      end = null;
      clockKey = "";
    }
    if (
      !f ||
      key !== identity ||
      f.epoch !== epoch ||
      f.gameId !== a.gameId ||
      f.roomId !== a.roomId ||
      f.viewerSeat !== a.seat ||
      f.stateVersion < version ||
      !Number.isFinite(at)
    )
      return null;
    try {
      if (!valid(f)) return null;
    } catch {
      return null;
    }
    const next = f.clock ? at + Math.max(0, f.clock.deadline - f.clock.now) : null;
    // 旁席变化也可能推进公有版，同一行动窗不得因重发而续时。
    const windowId = JSON.stringify([f.round, f.phase, f.actor, f.clock?.deadline]);
    const sameWindow = clockKey === windowId;
    if (version !== f.stateVersion) extended = false;
    else if (!sameWindow) {
      // 同版只接纳原行动者本窗的首次掉线宽限。时限由服务端下发。
      if (
        extended ||
        !f.clock ||
        clockKey !== JSON.stringify([f.round, f.phase, f.actor, f.clock.deadline - 60_000])
      )
        return null;
      extended = true;
    }
    end = next !== null && end !== null && sameWindow ? Math.min(end, next) : next;
    version = f.stateVersion;
    clockKey = windowId;
    return { frame: f, end, sameWindow, key: JSON.stringify([epoch, key, version]) };
  };
}

export type Received = NonNullable<ReturnType<ReturnType<typeof receiver>>>;

export function permits(frame: FogFrame, kind: FogAction["type"]) {
  const { actor, mine, phase, players } = frame;
  const player = players.find((p) => p.seat === actor);
  if (
    !mine ||
    actor !== mine.seat ||
    actor !== frame.viewerSeat ||
    !player?.active ||
    !player.online
  )
    return false;
  if (kind === "cut") {
    const r = frame.reveal;
    return (
      phase === "cut" &&
      (!r || (r.penalized === actor && r.outcome === null)) &&
      mine.choices.some((w) => available(player, w))
    );
  }
  return (
    phase === "play" &&
    mine.legal.includes(kind) &&
    (kind === "challenge" ? !!frame.last && frame.last.seat !== actor : mine.hand.length > 0)
  );
}

// 沿用 Y 牌桌的逐张切换、撤选和三张上限；隐蔽出牌不因花色不符被前端拦截。
export function toggle(selected: string[], id: string) {
  if (selected.includes(id)) return selected.filter((v) => v !== id);
  return selected.length < 3 ? [...selected, id] : selected;
}

export function intent(
  current: Received | null,
  key: string,
  action: FogAction,
  at: number,
): FogIntent | null {
  if (
    !current ||
    current.key !== key ||
    !Number.isFinite(at) ||
    (current.end !== null && at >= current.end)
  )
    return null;
  const { frame: f } = current;
  if (!f.mine || !permits(f, action.type)) return null;
  let payload: FogAction;
  if (action.type === "play") {
    const ids = action.cardIds;
    if (
      !ids.length ||
      ids.length > 3 ||
      !unique(ids) ||
      ids.some((id) => !f.mine?.hand.some((c) => c.id === id))
    )
      return null;
    payload = { type: "play", cardIds: [...ids] };
  } else if (action.type === "cut") {
    if (
      !f.mine.choices.includes(action.wire) ||
      !f.players.some((p) => p.seat === f.actor && available(p, action.wire))
    )
      return null;
    payload = { type: "cut", wire: action.wire };
  } else if (action.type === "challenge") payload = { type: "challenge" };
  else return null;
  return {
    epoch: f.epoch,
    roomId: f.roomId,
    gameId: f.gameId,
    expectedVersion: f.stateVersion,
    action: payload,
  };
}

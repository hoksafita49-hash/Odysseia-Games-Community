import type { Color } from "./board.js";
import type { Action, Seat, State } from "./index.js";

export function validSeat(seat: unknown): seat is Seat {
  return seat === 0 || seat === 1;
}
export function validTime(n: number) {
  return Number.isSafeInteger(n) && n >= 0 && n <= Number.MAX_SAFE_INTEGER / 2;
}
export function color(s: State, seat: Seat): Color {
  return s.red === seat ? "red" : "black";
}
export function latest(s: State) {
  return s.line.at(-1)?.ruling ?? null;
}
export function deadline(s: State) {
  return s.opened + s.clocks[s.turn];
}
export function blocked(s: State) {
  return !!s.outcome || latest(s)?.type === "review";
}

export function completedRounds(s: State) {
  return Math.floor(s.line.length / 2);
}

type Control = Exclude<Action["type"], "move" | "reply">;

// 仅供包内按认证席位和服务端逻辑时间读取。申请到期可先于定时事件送达，
// 不能凭快照残留的 pending 开放答复，也不能因试算而推进版本或重开棋钟。
export function requestOptions(s: State, seat: Seat | null, now: number) {
  const allowed: Control[] = [];
  const options: { allowed: Control[]; replyId: number | null } = { allowed, replyId: null };
  const event = s.log.at(-1);
  if (
    !validSeat(seat) ||
    !validTime(now) ||
    !event ||
    now < event.at ||
    blocked(s) ||
    now >= deadline(s)
  )
    return options;

  allowed.push("resign");
  const last = s.line.at(-1);
  if (!last) return options;
  const who = color(s, seat);
  const request = s.pending;
  if (request && now < request.expires) {
    if (request.by !== who && request.target === last.seq) options.replyId = request.id;
    return options;
  }
  if (last.side === who && !s.undoUsed[who]) allowed.push("requestUndo");
  const round = completedRounds(s);
  if (s.turn === who && round >= 25 && s.drawAt[who] !== round) allowed.push("offerDraw");
  return options;
}

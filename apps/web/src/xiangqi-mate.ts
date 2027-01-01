import type { FreeRoom } from "./free-room.js";
import { squares } from "./table-views.js";

type Room = FreeRoom | null | undefined;
const positions = new Map(squares(false).map((s) => [s.label, s.index]));

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function sameChessSeat(a: Room, b: Room) {
  return (
    a?.game === "x1" &&
    b?.game === "x1" &&
    a.roomId === b.roomId &&
    a.epoch === b.epoch &&
    a.gameId === b.gameId &&
    a.self === b.self
  );
}

// 只接收已认证的相邻房间投影。终局首帧、重连补帧和点播没有上一手，不能触发。
export function readXiangqiMate(previous: Room, current: Room) {
  if (
    previous?.phase !== "playing" ||
    previous.frame.game !== "x1" ||
    current?.phase !== "finished" ||
    !sameChessSeat(previous, current) ||
    current.version !== previous.version + 1 ||
    previous.frame.epoch !== previous.epoch ||
    !previous.members.some((m) => m.seat === previous.self && m.online) ||
    !current.members.some((m) => m.seat === current.self && m.online) ||
    !("xiangqiResult" in current)
  )
    return null;

  const { view } = previous.frame;
  const result = current.xiangqiResult;
  if (
    view.gameId !== current.gameId ||
    view.seat !== current.self ||
    view.viewerSeat !== current.self ||
    view.busy ||
    view.result !== null ||
    view.ruling?.type === "review" ||
    (view.red !== 0 && view.red !== 1) ||
    !object(result) ||
    result.reason !== "checkmate" ||
    result.winner !== (view.turn === "red" ? view.red : 1 - view.red) ||
    !object(result.mate)
  )
    return null;
  const { kind, from, to, king, ply } = result.mate;
  if (
    typeof from !== "string" ||
    typeof to !== "string" ||
    typeof king !== "string" ||
    typeof ply !== "number" ||
    ply !== view.line.length + 1
  )
    return null;

  // 仅校验示意图与上一版可见棋子相符，走法合法性和将死均由引擎判定。
  const piece = (label: string) => view.board[positions.get(label) ?? -1];
  const moved = piece(from);
  const target = piece(king);
  if (
    !positions.has(to) ||
    moved?.color !== view.turn ||
    target?.kind !== "K" ||
    target.color === view.turn ||
    piece(to)?.color === view.turn ||
    (current.self === result.winner &&
      !view.legal?.some((move) => move.from === from && move.to === to))
  )
    return null;

  const cue = { from, to, king, ply, side: view.turn, won: current.self === result.winner };
  if ((kind === "x.stable" || kind === "x.corner") && moved.kind === "H") {
    const { rook, exit } = result.mate;
    if (typeof rook !== "string" || typeof exit !== "string") return null;
    const helper = piece(rook);
    const center = positions.get(exit);
    const horse = positions.get(to);
    const chariot = positions.get(rook);
    if (
      king !== (view.turn === "red" ? "e9" : "e0") ||
      exit !== (view.turn === "red" ? "e8" : "e1") ||
      center === undefined ||
      horse === undefined ||
      chariot === undefined ||
      helper?.kind !== "R" ||
      helper.color !== view.turn ||
      rook[1] !== exit[1]
    )
      return null;
    const step = view.turn === "red" ? 9 : -9;
    const offset = horse - center;
    const wing = kind === "x.stable" ? offset / 2 : offset + step;
    if (Math.abs(wing) !== 1 || wing * (chariot - center) >= 0) return null;

    // 末着马有可能从两线交点跳开，核对车线和照面线时要扣除原位。
    const start = kind === "x.corner" ? positions.get(from) : undefined;
    const blocked = (i: number) => i !== start && view.board[i] !== null;
    for (let i = chariot + wing; i !== center + 2 * wing; i += wing) {
      if (blocked(i)) return null;
    }
    if (kind === "x.stable") return { ...cue, rook, exit };

    const { general, gate } = result.mate;
    if (typeof general !== "string" || typeof gate !== "string") return null;
    const door = center + step - wing;
    const leader = door - 9 * step;
    const advisor = `${to[0]}${king[1]}`;
    const commander = piece(general);
    const guard = piece(advisor);
    if (
      positions.get(gate) !== door ||
      positions.get(general) !== leader ||
      commander?.kind !== "K" ||
      commander.color !== view.turn ||
      guard?.kind !== "A" ||
      guard.color !== target.color
    )
      return null;
    for (let i = door; i !== leader; i -= step) if (blocked(i)) return null;
    return { ...cue, rook, exit, general, gate, advisor };
  }

  if (kind === "x.horses" && moved.kind === "H") {
    const { guard, exit } = result.mate;
    if (typeof guard !== "string" || typeof exit !== "string") return null;
    const helper = piece(guard);
    if (
      guard === from ||
      helper?.kind !== "H" ||
      helper.color !== view.turn ||
      guard[1] !== to[1] ||
      piece(exit) !== null ||
      exit[0] !== king[0] ||
      Number(king[1]) - Number(exit[1]) !== (view.turn === "red" ? 1 : -1)
    )
      return null;
    return { ...cue, guard, exit };
  }

  const { screen } = result.mate;
  if (moved.kind !== "C" || typeof screen !== "string") return null;
  if (kind === "x.smother") {
    const { center, blocker } = result.mate;
    const index = positions.get(king);
    const cannon = positions.get(to);
    if (
      typeof center !== "string" ||
      typeof blocker !== "string" ||
      index === undefined ||
      cannon === undefined ||
      king !== (view.turn === "red" ? "e9" : "e0") ||
      center !== (view.turn === "red" ? "e8" : "e1") ||
      from[0] !== to[0] ||
      to[1] !== king[1] ||
      Math.abs(cannon - index) < 2
    )
      return null;
    const direction = Math.sign(cannon - index);
    const defender = (at: string, kind: "A" | "R") => {
      const man = piece(at);
      return man?.color === target.color && man.kind === kind;
    };
    if (
      positions.get(screen) !== index + direction ||
      positions.get(blocker) !== index - direction ||
      !defender(screen, "A") ||
      !defender(center, "A") ||
      !defender(blocker, "R")
    )
      return null;
    for (let i = index + 2 * direction; i !== cannon; i += direction) {
      if (view.board[i] !== null) return null;
    }
    return { ...cue, screen, center, blocker };
  }
  const front = piece(screen);
  if (
    front?.color !== view.turn ||
    from === screen ||
    to[0] !== screen[0] ||
    screen[0] !== king[0] ||
    !(view.turn === "red" ? to < screen && screen < king : to > screen && screen > king)
  )
    return null;
  if (kind === "x.double_cannon" && front.kind === "C") return { ...cue, screen };

  const { gates } = result.mate;
  const index = positions.get(king);
  if (
    kind !== "x.horse_screen" ||
    front.kind !== "H" ||
    index === undefined ||
    king !== (view.turn === "red" ? "e9" : "e0") ||
    Math.abs(Number(screen[1]) - Number(king[1])) !== 2 ||
    !Array.isArray(gates) ||
    gates.length !== 2
  )
    return null;
  const [left, right] = gates;
  if (
    typeof left !== "string" ||
    typeof right !== "string" ||
    positions.get(left) !== index - 1 ||
    positions.get(right) !== index + 1 ||
    piece(left) !== null ||
    piece(right) !== null
  )
    return null;
  return { ...cue, screen, gates: [left, right] as const };
}

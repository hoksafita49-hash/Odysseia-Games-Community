import type { FogFrame } from "../fog-harbor/projection.js";
import type { FuseView } from "../fuse-view.js";

// 只认同一订阅内相邻的已公开动作，不把校时、换端、出入席当作出牌。
export function fogCue(before: FogFrame, after: FogFrame) {
  if (
    before.roomId !== after.roomId ||
    before.gameId !== after.gameId ||
    before.epoch !== after.epoch ||
    before.viewerSeat !== after.viewerSeat ||
    before.players.some((p) => p.seat === before.viewerSeat && p.online === false) ||
    after.players.some((p) => p.seat === after.viewerSeat && p.online === false) ||
    after.stateVersion !== before.stateVersion + 1
  )
    return null;
  const last = after.last;
  if (
    before.phase === "play" &&
    after.phase === "play" &&
    before.round === after.round &&
    last &&
    last.seat === before.actor &&
    last.seat !== before.last?.seat
  )
    return { effect: "fh-deal", tone: 370 };
  const reveal = after.reveal;
  if (!reveal) return null;
  if (
    before.phase === "play" &&
    after.phase === "cut" &&
    before.last?.seat === reveal.seat &&
    before.actor === reveal.challenger &&
    !reveal.outcome
  )
    return { effect: "fh-turnover", tone: 622 };
  if (before.phase !== "cut" || before.reveal?.id !== reveal.id || !reveal.outcome) return null;

  // 离席或超时也可能结清待剪状态。只有引线数确实减少才播剪线反馈。
  const left = (f: FogFrame) => {
    const p = f.players.find((p) => p.seat === reveal.penalized);
    return p ? (p.remainingFuses ?? 3 - p.cut.length) : 0;
  };
  if (left(before) - left(after) !== 1) return null;
  return reveal.outcome.eliminated
    ? { effect: "fh-splashed", tone: 247 }
    : { effect: "", tone: 784 };
}

// 不读取牌面和操作内容。首次收到本人操作权、公开爆炸及本人已使用功能牌各给一次短音。
export function fuseTone(before: FuseView, after: FuseView, self: number) {
  if (
    before.gameId !== after.gameId ||
    before.baseVersion === null ||
    after.baseVersion !== before.baseVersion + 1 ||
    !before.self ||
    before.self.seat !== self ||
    before.players[self]?.offline ||
    after.players[self]?.offline
  )
    return;
  if (after.players.some((p, i) => p.out === "blast" && before.players[i]?.out === null))
    return 247;
  if (after.actor !== self || after.self?.seat !== self || !after.self.actions.length) return;
  if (before.actor !== self || before.stage !== after.stage) return 590;
  if (before.self.hand.length > after.self.hand.length) return 698;
  return undefined;
}

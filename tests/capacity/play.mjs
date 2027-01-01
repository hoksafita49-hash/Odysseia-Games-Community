// 只消费一人的公开和本人回执。私锁和响应截止由服务器推进，不取牌堆、日志或他席手牌。
export function pickSeat({ game, self, frame: { view: v } }, mahjong) {
  if (game === "x1") {
    const move = v.legal[0];
    return move && { type: "move", from: move.from, to: move.to };
  }
  if (game === "d1") {
    if (v.phase === "double" && v.self?.choice === null) return { type: "double", yes: false };
    if (v.actor !== self) return;
    if (v.phase === "call" || v.phase === "rob") return { type: v.phase, yes: v.phase === "call" };
    if (v.phase === "play")
      return v.table ? { type: "pass" } : { type: "play", cards: [v.self.hand[0]] };
    return;
  }
  if (game === "fuse") {
    if (v.actor !== self) return;
    const options = v.self?.actions;
    return options?.find((a) => a.type === "draw") ?? options?.[0];
  }
  if (game === "fog") {
    const { actor, legal, hand } = v.game;
    if (actor !== self) return;
    if (legal.includes("cut")) return { type: "cut", slot: 1 };
    if (legal.includes("play")) return { type: "play", cardIds: [hand[0].id] };
    if (legal.includes("challenge")) return { type: "challenge" };
    return;
  }
  const m = v.mine;
  if (!m || m.locked != null) return;
  if (v.stage === "turn") return m.actions.find((a) => a.kind === "discard");
  if (game === "m1") return m.actions.find((a) => a.choice?.kind === "pass");
  if (game !== "m2") return;
  if (v.stage === "exchange")
    return { kind: "swap", tiles: mahjong.sichuanRules.defaultSwap(m.hand.concealed) };
  if (v.stage === "declare")
    return { kind: "missing", suit: mahjong.sichuanRules.defaultMissing(m.hand.concealed) };
  if (v.stage === "response") {
    const choice = m.responses.find((a) => a.kind === "pass");
    if (choice) return { kind: "respond", choice };
  }
}

const ended = "本局结束";

// 只消费免费房 finish() 已裁定的本人结果。固定座序，观战或无依据时不猜胜负。
export function freeSummary(game, result, seat) {
  if (result?.mode !== "free" || !Number.isInteger(seat) || seat < 0) return ended;

  if (game === "d1" && result.ruleVersion === "D1-R0.3") {
    if (result.reason !== "empty" && result.reason !== "leave") return ended;
    const me = own(result.outcomes, seat, 3);
    if (typeof me?.protected !== "boolean" || typeof me.left !== "boolean") return ended;
    if (me.gamesDelta === 0 && me.winsDelta === 0)
      return me.protected ? "队友保护，本局无胜负" : "本局无胜负";
    if (me.gamesDelta !== 1) return ended;
    if (me.winsDelta === 1) return "本局获胜";
    if (me.winsDelta === 0) return me.left ? "弃权落败" : "本局落败";
    return ended;
  }

  if (game === "m1" && result.ruleVersion === "M1-R0.3") {
    const me = own(result.stats, seat, 4);
    if (!me) return ended;
    if (result.reason === "win") return mahjong(me.won, me.forfeited, false);
    if ((result.reason === "draw" || result.reason === "abandoned") && me.won === false)
      return mahjong(false, me.forfeited, true);
  }

  if (game === "m2" && result.ruleVersion === "M2-R0.3") {
    const me = own(result.players, seat, 4);
    if (!me) return ended;
    if (result.reason === "normal") return mahjong(me.won, me.forfeit, false);
    // 已胡者即使后续流局或理论净额为负，也保留胡牌胜场。
    if (result.reason === "dry" || result.reason === "abandoned")
      return mahjong(me.won, me.forfeit, true);
    if (result.reason === "beforeMissing" && me.won === false && me.forfeit === true)
      return "弃权落败（定缺前结束）";
  }
  return ended;
}

function own(rows, seat, count) {
  if (!Array.isArray(rows) || rows.length !== count || seat >= count) return null;
  return rows[seat]?.seat === seat ? rows[seat] : null;
}

function mahjong(won, forfeited, draw) {
  if (won === true && forfeited === false) return draw ? "已胡牌获胜（其余席流局）" : "胡牌获胜";
  if (won === false && forfeited === true) return draw ? "弃权落败（流局）" : "弃权落败";
  if (won === false && forfeited === false) return draw ? "本局流局" : "未胡牌，本局落败";
  return ended;
}

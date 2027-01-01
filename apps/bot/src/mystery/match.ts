import { randomInt } from "node:crypto";
import { startDevil, stepDevil } from "./match-devil.js";
import { startPressure, stepPressure } from "./match-pressure.js";
import { button, finish, type Gesture, type Match, type Random, stats } from "./match-state.js";
import { defaultParameters, isParameters, type Parameters } from "./parameters.js";

export type { Match } from "./match-state.js";

const hands = { rock: "石头", scissors: "剪刀", paper: "布" };
const beats = { rock: "scissors", scissors: "paper", paper: "rock" };

function drawDuel(m: Match, now: number, previous = "") {
  const round = (stats(m, m.players[0] ?? "").rounds ?? 0) + 1;
  m.text = `${previous}第 ${round} 轮 · 先得两分获胜，请秘密出拳。`;
  m.deadline = now + 1000 * (m.parameters ?? defaultParameters).duelTurn;
  m.buttons = [];
  for (const [id, name] of Object.entries(hands)) button(m, id, name);
}

function stepDuel(m: Match, actor: string, action: string, now: number) {
  const d = m.duel;
  const [a, b] = m.players;
  if (!d || !a || !b) return false;
  if (actor) {
    if (d.picks[actor] || !Object.hasOwn(hands, action)) return false;
    d.picks[actor] = action as Gesture;
    if (Object.keys(d.picks).length === 1) return "出拳已锁定，等待本轮揭晓。";
  }
  const left = d.picks[a],
    right = d.picks[b];
  if (!left && !right) {
    m.cancelled = true;
    finish(m, "双方均未出拳，死斗已取消。");
    return true;
  }
  const winner = left === right ? undefined : !right || (left && beats[left] === right) ? a : b;
  d.ties = winner ? 0 : d.ties + 1;
  const display = m.players
    .map((id) => {
      const s = stats(m, id);
      const hand = d.picks[id];
      if (hand) {
        s[hand] = (s[hand] ?? 0) + 1;
        if (id === winner) {
          const key = `${hand}Points` as const;
          s[key] = (s[key] ?? 0) + 1;
        }
      } else s.timeouts = (s.timeouts ?? 0) + 1;
      if (!winner) s.ties = (s.ties ?? 0) + 1;
      s.points = (s.points ?? 0) + (id === winner ? 1 : 0);
      s.rounds = (s.rounds ?? 0) + 1;
      s.maxTies = Math.max(d.ties, s.maxTies ?? 0);
      return `<@${id}> ${!hand ? "超时" : left && right ? hands[hand] : "已出拳"}（${s.points} 分）`;
    })
    .join("　");
  d.picks = {};
  const scoreA = stats(m, a).points ?? 0,
    scoreB = stats(m, b).points ?? 0;
  if (scoreA + scoreB === 1) d.behind = scoreA ? b : a;
  if (winner && stats(m, winner).points === 2) {
    stats(m, winner).comeback = d.behind === winner;
    finish(m, d.behind === winner ? `${display}\n逆转获胜！` : display, winner);
  } else if (stats(m, a).rounds === 7) {
    m.cancelled = true;
    finish(m, `${display}\n七轮后无人达到两分，本局取消，不计战绩。`);
  } else drawDuel(m, now, `${display}${winner ? "" : " · 平拳"}\n`);
  return true;
}

export function startMatch(
  game: Match["game"],
  players: string[],
  now: number,
  redeemers: Record<string, number> = {},
  random: Random = randomInt,
  parameters: Parameters = defaultParameters,
): Match {
  if (!isParameters(parameters)) throw new Error("无效的多人游戏参数");
  if (
    (game === "pressure" ? players.length < 3 || players.length > 6 : players.length !== 2) ||
    new Set(players).size !== players.length ||
    players.some((id) => !id || Object.hasOwn(Object.prototype, id)) ||
    !Number.isSafeInteger(now)
  )
    throw new Error("无效的参赛名单或开局时间");
  const m: Match = {
    game,
    players: [...players],
    parameters: { ...parameters },
    deadline: now,
    done: false,
    text: "",
    buttons: [],
    stats: Object.fromEntries(players.map((id) => [id, {}])),
  };
  if (game === "duel") {
    m.duel = { picks: {}, ties: 0 };
    drawDuel(m, now);
  } else if (game === "devil") startDevil(m, now, random);
  else if (game === "pressure") startPressure(m, now, redeemers, random);
  else throw new Error("不支持的游戏");
  return m;
}

export type MatchResult = { ok: boolean; state: Match; private?: string };
// 到点后只接受宿主调度的超时事件。拒绝、读取私有情报均不改变原状态。
export function stepMatch(
  state: Match,
  actor: string,
  action: string,
  now: number,
  random: Random = randomInt,
): MatchResult {
  const reject = { ok: false, state };
  if (state.done || !Number.isSafeInteger(now)) return reject;
  if (now >= state.deadline) {
    if (actor !== "" || action !== "timeout") return reject;
  } else if (!state.players.includes(actor) || !state.buttons.some((b) => b.id === action))
    return reject;
  const next = structuredClone(state);
  delete next.effects;
  const result =
    next.game === "duel"
      ? stepDuel(next, actor, action, now)
      : next.game === "devil"
        ? stepDevil(next, actor, action, now, random)
        : stepPressure(next, actor, action, now, random);
  if (result === false) return reject;
  const updated = action === "intel" || action === "itemguide" ? state : next;
  return typeof result === "string"
    ? { ok: true, state: updated, private: result }
    : { ok: true, state: updated };
}

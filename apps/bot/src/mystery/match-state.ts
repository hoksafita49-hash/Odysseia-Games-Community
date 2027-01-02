import type { Devil } from "./match-devil.js";
import type { Pressure } from "./match-pressure.js";
import type { Parameters } from "./parameters.js";
import type { PlayerStats } from "./records.js";
import type { TurnDisplay } from "./turn-display.js";

export type Random = (limit: number) => number;
export type Gesture = "rock" | "paper" | "scissors";
export interface Match {
  game: "duel" | "devil" | "pressure";
  players: string[];
  parameters?: Parameters;
  deadline: number;
  done: boolean;
  text: string;
  buttons: { id: string; label: string }[];
  winner?: string;
  loser?: string;
  cancelled?: boolean;
  surrendered?: boolean;
  effects?: { user: string; kind: "mute" | "clown"; seconds: number }[];
  stats: Record<string, PlayerStats>;
  // 仅存已揭晓的展示信息，旧存档可缺省。其余状态按视角投影，禁止整对象外发。
  display?: TurnDisplay;
  duel?: { picks: Record<string, Gesture>; ties: number; behind?: string };
  devil?: Devil;
  pressure?: Pressure;
}
export function shuffled<T>(list: T[], random: Random): T[] {
  for (let i = list.length - 1; i > 0; i--) {
    const j = random(i + 1);
    const saved = list[i] as T;
    list[i] = list[j] as T;
    list[j] = saved;
  }
  return list;
}
export function rival(m: Match, user: string): string {
  const next = m.players.find((p) => p !== user);
  if (!next) throw new Error("缺少另一名参赛者");
  return next;
}
export function stats(m: Match, id: string): PlayerStats {
  const record = m.stats[id];
  if (!record) throw new Error("参赛者记录缺失");
  return record;
}
export function finish(m: Match, summary: string, winner?: string) {
  m.done = true;
  m.buttons = [];
  m.text = summary;
  if (winner) {
    m.winner = winner;
    if (m.game !== "pressure") m.loser = rival(m, winner);
    m.text += `\n获胜者 <@${winner}>`;
  }
}
export function button(m: Match, id: string, label: string) {
  m.buttons.push({ id, label });
}

import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { emptyAccess, type GameAccess, isGameAccess } from "./access.js";
import type { LineMemory } from "./flavor.js";
import type { Match } from "./match.js";
import { isParameters, type Parameters } from "./parameters.js";
import { emptyRecords, type Records } from "./records.js";

export interface Room {
  id: string;
  parentId?: string;
  channelType: number;
  game: Match["game"];
  players: string[];
  target?: string;
  until: number;
  revision: number;
  messages: string[];
  match?: Match;
  result?: string;
  info: string;
  lineMemory?: LineMemory;
  openCharge?: number;
  pendingMutes?: { user: string; id: string; seconds: number; segment: number }[];
  dirty?: boolean;
  opening?: boolean;
  renaming?: boolean;
  announced?: boolean;
  failures?: number;
  retry?: number;
}
export type Lock = {
  pending?: {
    prior: Lock | null;
    receipt?: { id: string; game: Match["game"]; actor: string; seconds: number };
  };
  original: string | null;
  nick: string;
  until: number;
  clown: boolean;
  retry?: number;
};
export interface Muted {
  pending?: string;
  id: string;
  game: Match["game"];
  actor?: string;
  auto: boolean;
  segment: number;
  through: number;
  until: number;
  check: number;
}
export interface State {
  parameters?: Parameters;
  mutes: Record<string, Muted>;
  app: string;
  guild: string;
  version: 1;
  rooms: Record<string, Room>;
  locks: Record<string, Lock>;
  book: Records;
  names: string[];
  garbage: Record<string, string[]>;
  audit: string[];
  recent: string[];
  nextCheck: number;
}

function read(path: string, init: () => unknown) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return init();
    throw e;
  }
}
function save(path: string, data: unknown) {
  const tmp = path + ".pending";
  writeFileSync(tmp, JSON.stringify(data), { mode: 0o600, flush: true });
  renameSync(tmp, path);
}
export function openStore(directory: string, app: string, guild: string) {
  const path = join(directory, "mystery.json"),
    policy = join(directory, "game-access.json");
  const initial = (): State => ({
    version: 1,
    app,
    guild,
    mutes: {},
    rooms: {},
    locks: {},
    book: emptyRecords(),
    names: ["迟到的云朵", "打盹的灯塔", "第七颗糖", "迷路的星星", "薄荷味月亮", "今天也没抽中"],
    garbage: {},
    audit: [],
    recent: [],
    nextCheck: 0,
  });
  const state: State = read(path, initial);
  if (state.parameters !== undefined && !isParameters(state.parameters))
    throw Error("多人小游戏参数存档无效");
  state.mutes ??= {};
  const access: GameAccess = read(policy, emptyAccess);
  if (!isGameAccess(access) || state.version !== 1 || state.app !== app || state.guild !== guild)
    throw Error("游戏归属或存档格式不匹配");
  return { state, access, flush: () => save(path, state), policy: () => save(policy, access) };
}
export type Store = ReturnType<typeof openStore>;

import type { RoomCommand } from "@odysseia/core/room";
import type { GameContext, GameEngine } from "@odysseia/game-sdk";
import { type Response, type Seat, seats, validateTiles } from "../core/index.js";
import type { SichuanSpec } from "./index.js";
import type { Action, Input, State } from "./model.js";
import { suits } from "./rules.js";

type Act = Extract<RoomCommand<Action>, { type: "act" }>;
type Timing = Exclude<Input["timing"], "control4">;
type View = SichuanSpec["view"];

function record(x: unknown): x is Record<string, unknown> {
  if (!x || typeof x !== "object" || Array.isArray(x)) return false;
  const proto = Object.getPrototypeOf(x);
  return proto === null || proto === Object.prototype;
}

function exact(x: Record<string, unknown>, ...keys: string[]) {
  return Object.keys(x).length === keys.length && keys.every((key) => Object.hasOwn(x, key));
}

function tiles(value: unknown, count: number) {
  if (!Array.isArray(value) || value.length !== count) return false;
  try {
    validateTiles(value, 108);
    return true;
  } catch {
    return false;
  }
}

function response(x: unknown): x is Response {
  if (!record(x)) return false;
  if (x.kind === "win" || x.kind === "pass") return exact(x, "kind");
  return (
    (x.kind === "pong" || x.kind === "openKong") &&
    exact(x, "kind", "tiles") &&
    tiles(x.tiles, x.kind === "pong" ? 2 : 3)
  );
}

// 仅校验线上数据形状。归属、定缺限制、过胡、响应资格等仍由引擎裁决。
export function isSichuanAction(x: unknown): x is Action {
  if (!record(x)) return false;
  switch (x.kind) {
    case "swap":
      return exact(x, "kind", "tiles") && tiles(x.tiles, 3);
    case "missing":
      return exact(x, "kind", "suit") && suits.some((s) => s === x.suit);
    case "discard":
    case "concealedKong":
    case "addedKong":
      return exact(x, "kind", "tile") && tiles([x.tile], 1);
    case "self":
      return exact(x, "kind");
    case "respond":
      return exact(x, "kind", "choice") && response(x.choice);
    default:
      return false;
  }
}

function validAct(x: unknown, roomId: string): x is Act {
  return (
    record(x) &&
    exact(x, "type", "roomId", "gameId", "actionId", "expectedVersion", "action") &&
    x.type === "act" &&
    x.roomId === roomId &&
    !!roomId.trim() &&
    typeof x.gameId === "string" &&
    typeof x.actionId === "string" &&
    !!x.actionId.trim() &&
    Number.isSafeInteger(x.expectedVersion) &&
    isSichuanAction(x.action)
  );
}

function choice(c: Response): Response {
  return "tiles" in c ? { kind: c.kind, tiles: [...c.tiles] } : { kind: c.kind };
}

function move(a: Action): Exclude<Action, { kind: "swap" | "missing" }> {
  switch (a.kind) {
    case "self":
      return { kind: a.kind };
    case "discard":
    case "concealedKong":
    case "addedKong":
      return { kind: a.kind, tile: a.tile };
    case "respond":
      return { kind: a.kind, choice: choice(a.choice) };
    default:
      throw Error("摸打投影包含其他阶段的动作");
  }
}

function privateView(m: View["mine"]) {
  if (!m) return null;
  const basic = {
    hand: { concealed: [...m.hand.concealed] },
    passed: m.passed,
    ...(m.sent && { sent: [...m.sent] }),
    ...(m.received && { received: [...m.received] }),
  };
  if ("actions" in m) return { ...basic, drawn: m.drawn, actions: m.actions.map(move) };
  if ("responses" in m)
    return { ...basic, responses: m.responses.map(choice), locked: m.locked && choice(m.locked) };
  if ("suits" in m) return { ...basic, suits: [...m.suits], locked: m.locked };
  return { ...basic, locked: m.locked && [...m.locked] };
}

function tableView(p: View, seat: Seat | null, now: number) {
  return {
    gameId: p.gameId,
    variant: "四川麻将" as const,
    version: p.version,
    stage: p.phase,
    seconds: p.deadline === null ? null : Math.max(0, Math.ceil((p.deadline - now) / 1000)),
    busy: false,
    dealer: p.dealer,
    actor: p.actor,
    remaining: p.remaining,
    ...(seat === null ? {} : { viewerSeat: seat }),
    counts: p.hands.map((h) => h.count),
    river: p.river.map(({ seat, face, taken }) => ({ seat, face, taken })),
    melds: p.hands.map((h) =>
      h.melds.map((m) =>
        m.kind === "concealedKong" ? { kind: m.kind } : { kind: m.kind, faces: [...m.faces] },
      ),
    ),
    missing: p.missing && [...p.missing],
    direction: p.direction,
    batches: p.batches.map(({ kind, wins }) => ({
      kind,
      wins: wins.map(({ seat }) => ({ seat })),
    })),
    offer: p.offer && { kind: p.offer.kind, source: p.offer.source, face: p.offer.face },
    mine: seat === null ? null : privateView(p.mine),
  };
}

function checkFree(input: Input) {
  if (input.mode !== "free" || (input.timing !== "standard" && input.timing !== "relaxed"))
    throw Error("四川免费房仅支持标准或宽松计时");
}

// 房间先校验会话、代次、房间归属和请求标识，再传入可信席位与逻辑时钟。
// 仅 project 返回值可装入桌面帧。事件、快照及理论结果留在权威端。
export function freeRoom(engine: GameEngine<State, SichuanSpec>) {
  return {
    game: "m2" as const,
    size: seats.length,
    init(gameId: string, timing: Timing, ctx: GameContext<Seat>) {
      const input = { gameId, timing, mode: "free", ruleVersion: "M2-R0.3" } as const;
      checkFree(input);
      return engine.init(input, ctx);
    },
    act(state: State, roomId: string, seat: Seat | null, request: unknown, ctx: GameContext<Seat>) {
      checkFree(state.input);
      if (seat === null || !seats.includes(seat) || !validAct(request, roomId)) return null;
      const { gameId, actionId, expectedVersion, action } = request;
      return engine.reduce(state, { gameId, actionId, expectedVersion, seat, action }, ctx);
    },
    project(state: State, seat: Seat | null, now: number) {
      checkFree(state.input);
      if (!Number.isSafeInteger(now) || now < state.now) throw Error("无效投影时间");
      return tableView(engine.project(state, seat), seat, now);
    },
    restore(snapshot: SichuanSpec["snapshot"]) {
      checkFree(snapshot.data.input);
      return engine.restore(snapshot);
    },
  };
}

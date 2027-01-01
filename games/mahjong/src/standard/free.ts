import type { RoomCommand } from "@odysseia/core/room";
import type { GameContext } from "@odysseia/game-sdk";
import { type Seat, seats } from "../core/index.js";
import { standardEngine as engine, type StandardSpec, type StandardState } from "./engine.js";
import type { StandardAction } from "./options.js";
import { type StandardInput, standardVersion } from "./table.js";

function free(input: StandardInput) {
  if (input.mode !== "free" || (input.timing !== "standard" && input.timing !== "relaxed")) {
    throw new Error("大众麻将免费房仅支持标准或宽松计时");
  }
}

function fields(value: unknown, ...keys: string[]): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

function tile(id: unknown) {
  return typeof id === "number" && Number.isInteger(id) && id >= 0 && id < 136;
}

// 只校验输入形状。持牌、响应资格、锁定、优先级和截止由正式引擎裁决。
function action(value: unknown): value is StandardAction {
  if (fields(value, "kind")) return value.kind === "self";
  if (fields(value, "kind", "tile")) {
    return (
      (value.kind === "discard" || value.kind === "addedKong" || value.kind === "concealedKong") &&
      tile(value.tile)
    );
  }
  if (!fields(value, "kind", "choice") || value.kind !== "respond") return false;
  const c = value.choice;
  if (fields(c, "kind")) return c.kind === "pass" || c.kind === "win";
  if (!fields(c, "kind", "tiles")) return false;
  if (c.kind !== "chi" && c.kind !== "pong" && c.kind !== "openKong") return false;
  const ids = c.tiles;
  return (
    Array.isArray(ids) &&
    ids.length === (c.kind === "openKong" ? 3 : 2) &&
    [...ids].every(tile) &&
    new Set(ids).size === ids.length
  );
}

function isAct(input: unknown): input is Extract<RoomCommand<StandardAction>, { type: "act" }> {
  return (
    fields(input, "type", "roomId", "gameId", "actionId", "expectedVersion", "action") &&
    input.type === "act" &&
    typeof input.roomId === "string" &&
    !!input.roomId.trim() &&
    typeof input.gameId === "string" &&
    typeof input.actionId === "string" &&
    Number.isSafeInteger(input.expectedVersion) &&
    action(input.action)
  );
}

// 房间按已认证订阅传入 seat 和 roomId，并负责动作回执去重。页面不能指定席号或时钟。
function reduce(
  state: StandardState,
  seat: Seat | null,
  roomId: string,
  input: unknown,
  ctx: GameContext<Seat>,
) {
  free(state.table.input);
  if (seat === null || !seats.includes(seat) || !isAct(input) || input.roomId !== roomId)
    return null;
  // 不使用内部快照序号替换公开窗号。同窗他席私锁不会使本席命令过期。
  const { gameId, expectedVersion, actionId, action } = input;
  return engine.reduce(state, { gameId, expectedVersion, seat, actionId, action }, ctx);
}

// 仅按本次受众投影。房间另行绑定订阅代次和脱敏座位信息，不能广播事件或快照。
function project(state: StandardState, seat: Seat | null, now: number) {
  free(state.table.input);
  if (!Number.isSafeInteger(now) || now < state.now) throw new Error("大众麻将投影时钟无效");
  const p = engine.project(state, seat);
  const { phase, deadline } = p;
  const mine = seat === null ? null : p.mine;
  return {
    game: "m1" as const,
    view: {
      gameId: p.gameId,
      variant: "大众麻将" as const,
      version: p.version,
      stage: phase.kind === "turn" || phase.kind === "end" ? phase.kind : ("response" as const),
      actor: phase.kind === "turn" ? phase.seat : null,
      dealer: p.dealer,
      seconds: deadline === null ? null : Math.max(0, Math.ceil((deadline - now) / 1000)),
      busy: false,
      remaining: p.wallCount,
      counts: p.players.map((player) => player.count),
      ...(seat !== null && mine ? { viewerSeat: seat } : {}),
      river: p.river.map(({ seat, face, takenBy }) => ({ seat, face, takenBy })),
      melds: p.players.map((player) =>
        player.melds.map((meld) =>
          meld.kind === "concealedKong"
            ? { kind: meld.kind }
            : { kind: meld.kind, faces: meld.faces },
        ),
      ),
      offer:
        phase.kind === "discard" || phase.kind === "rob"
          ? { kind: phase.kind, source: phase.seat, face: phase.face }
          : null,
      result: p.result ? { winners: p.result.winners } : null,
      mine: mine
        ? {
            hand: { concealed: [...mine.hand.concealed] },
            drawn: mine.drawn,
            locked: mine.locked,
            actions: mine.actions,
          }
        : null,
    },
  };
}

// 定时器、离席、服务端快照与终局沿用 standardEngine，均不进入页面。
export const m1Free = {
  init(gameId: string, ctx: GameContext<Seat>, timing: "standard" | "relaxed" = "standard") {
    const input = { gameId, ruleVersion: standardVersion, mode: "free", timing } as const;
    free(input);
    return engine.init(input, ctx);
  },
  restore(snapshot: StandardSpec["snapshot"]) {
    free(snapshot.data.seed.input);
    return engine.restore(snapshot);
  },
  reduce,
  project,
};

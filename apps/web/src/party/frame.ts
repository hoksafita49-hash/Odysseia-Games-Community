import { type PublicReveal, type Seat, validReveal } from "../fog-harbor/projection.js";
import { type FogAct, type FogDelivery, fogTable } from "../fog-harbor/table.js";
import { type FuseAction, type FuseKind, type FuseView, fuseCards } from "../fuse-view.js";

export type PartyFrame = {
  readonly epoch: number;
  readonly clock: { now: number; deadline: number | null; version: number };
  readonly seats: readonly { name: string; offline: boolean; avatar?: string }[];
} & ({ game: "fuse"; view: FuseView } | { game: "fog"; view: FogDelivery["room"] });

export type PartyIntent = {
  gameId: string;
  expectedVersion: number;
  action: FuseAction | FogAct["action"];
};

export type PartyResult = { winner: number | null; paint: number | null; reveal?: PublicReveal };

function exact(value: object, ...keys: string[]) {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((k) => Object.hasOwn(value, k))
  );
}
function count(n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
}
function kind(k: unknown): k is FuseKind {
  return typeof k === "string" && Object.hasOwn(fuseCards, k);
}

export function validPartyResult(result: PartyResult, game: "fog" | "fuse", size: number) {
  const { winner, paint, reveal } = result;
  const seat = (n: number | null) => count(n) && n < size;
  return (
    (winner === null || seat(winner)) &&
    (paint === null || (game === "fog" && seat(paint) && paint !== winner)) &&
    (reveal === undefined
      ? exact(result, "winner", "paint")
      : game === "fog" &&
        paint === null &&
        exact(result, "winner", "paint", "reveal") &&
        exact(reveal, "target", "seat", "challenger", "cards", "penalized") &&
        validReveal(reveal))
  );
}

// 只核对投影中授权动作对应的步骤和实体，不从牌面补算可用动作。
function validAction(a: FuseAction, v: FuseView, me: NonNullable<FuseView["self"]>) {
  if (a.type === "draw") return exact(a, "type") && v.stage === "turn";
  if (a.type === "reinsert")
    return (
      exact(a, "type", "position") &&
      v.stage === "reinsert" &&
      count(a.position) &&
      a.position > 0 &&
      a.position <= v.remaining + 1
    );
  if (!("id" in a)) return false;
  const card = me.hand.find((c) => c.id === a.id);
  if (!card) return false;
  if ("target" in a)
    return (
      exact(a, "type", "id", "target") &&
      a.type === v.stage &&
      a.type === `${card.kind}-target` &&
      count(a.target) &&
      a.target !== me.seat &&
      v.players[a.target]?.out === null
    );
  if (!exact(a, "type", "id")) return false;
  if (a.type === "give") return v.stage === "give";
  return a.type === card.kind && (a.type === "defuse" ? v.stage === "defuse" : v.stage === "turn");
}

function validWorkshop(v: FuseView, self: number | null, size: number, clock: PartyFrame["clock"]) {
  const { players, actor, turn, stage, self: me } = v;
  if (
    !exact(
      v,
      "gameId",
      "ruleVersion",
      "baseVersion",
      "phase",
      "stage",
      "actor",
      "deadline",
      "direction",
      "remaining",
      "bombs",
      "players",
      "self",
      ...(turn ? ["turn"] : []),
      ...(kind(v.discard) ? ["discard"] : []),
    ) ||
    v.ruleVersion !== "fuse-round-1" ||
    (v.direction !== 1 && v.direction !== -1) ||
    !count(v.remaining) ||
    !count(v.bombs) ||
    v.bombs > v.remaining ||
    !Array.isArray(players) ||
    players.length !== size ||
    !players.every(
      (p, i) =>
        exact(p, "seat", "count", "out", "offline") &&
        p.seat === i &&
        count(p.count) &&
        typeof p.offline === "boolean" &&
        (p.out === null || (p.count === 0 && ["blast", "exit", "timeout"].includes(p.out))),
    )
  )
    return false;
  const alive = players.filter((p) => p.out === null).length;
  if (v.phase === "end")
    return (
      stage === "end" &&
      !turn &&
      alive <= 1 &&
      actor === null &&
      v.baseVersion === null &&
      me === null &&
      v.deadline === null &&
      clock.deadline === null
    );
  if (
    v.phase !== "act" ||
    alive < 2 ||
    v.baseVersion !== clock.version ||
    !count(v.deadline) ||
    (clock.deadline !== null && clock.deadline !== v.deadline) ||
    !stage ||
    ![
      "turn",
      "delegate-target",
      "request-target",
      "swap-target",
      "give",
      "defuse",
      "reinsert",
    ].includes(stage) ||
    !count(actor) ||
    players[actor]?.out !== null ||
    !turn ||
    !exact(turn, "seat", "kind", "extraBySeat") ||
    !count(turn.seat) ||
    players[turn.seat]?.out !== null ||
    (turn.kind !== "normal" && turn.kind !== "extra") ||
    !Array.isArray(turn.extraBySeat) ||
    turn.extraBySeat.length !== size ||
    !turn.extraBySeat.every(count) ||
    (stage !== "give" && actor !== turn.seat)
  )
    return false;
  // 旁观与出局席只接收公开阶段，选人和给牌沿用上一个公开窗口。
  if (self === null || players[self]?.out !== null)
    return me === null && (stage === "turn" || stage === "defuse" || stage === "reinsert");
  if (
    !me ||
    !exact(
      me,
      "seat",
      "hand",
      "actions",
      "peek",
      "prediction",
      ...(stage === "give" ? ["request"] : []),
    ) ||
    me.seat !== self ||
    !Array.isArray(me.hand) ||
    me.hand.length !== players[self]?.count ||
    !me.hand.every(
      (c) => exact(c, "id", "kind") && count(c.id) && kind(c.kind) && c.kind !== "bomb",
    ) ||
    new Set(me.hand.map((c) => c.id)).size !== me.hand.length ||
    !Array.isArray(me.actions) ||
    (actor !== self && me.actions.length !== 0)
  )
    return false;
  if (stage === "give") {
    const r = me.request;
    if (
      !r ||
      !exact(r, "from", "target") ||
      r.from !== turn.seat ||
      r.target !== actor ||
      r.from === r.target ||
      (self !== r.from && self !== r.target)
    )
      return false;
  } else if (stage.endsWith("-target") && self !== actor) return false;
  if (turn.seat !== self && (me.peek !== null || me.prediction !== null)) return false;
  const p = me.prediction;
  return (
    (me.peek === null || (Array.isArray(me.peek) && me.peek.length <= 3 && me.peek.every(kind))) &&
    (p === null || (exact(p, "depth") && (p.depth === null || (count(p.depth) && p.depth > 0)))) &&
    me.actions.every((a) => validAction(a, v, me))
  );
}

export function validPartyFrame(
  raw: unknown,
  roomId: string,
  gameId: string,
  self: number | null,
  epoch: number,
  stateVersion: number,
): raw is PartyFrame {
  if (!raw || typeof raw !== "object") return false;
  try {
    const f = raw as PartyFrame;
    const { clock, seats } = f;
    if (
      !exact(f, "game", "epoch", "clock", "view", "seats") ||
      !roomId.trim() ||
      !gameId.trim() ||
      !count(epoch) ||
      f.epoch !== epoch ||
      !count(stateVersion) ||
      !exact(clock, "now", "deadline", "version") ||
      !count(clock.now) ||
      clock.version !== stateVersion ||
      !(clock.deadline === null || count(clock.deadline)) ||
      !Array.isArray(seats) ||
      seats.length < 2 ||
      seats.length > 5 ||
      (self !== null && (!count(self) || self >= seats.length)) ||
      !seats.every(
        (p) =>
          exact(p, "name", "offline", ...(typeof p.avatar === "string" ? ["avatar"] : [])) &&
          typeof p.name === "string" &&
          typeof p.offline === "boolean",
      ) ||
      f.view.gameId !== gameId
    )
      return false;
    if (f.game === "fuse") return validWorkshop(f.view, self, seats.length, clock);
    if (f.game !== "fog" || seats.length !== 4) return false;
    const room = f.view;
    if (
      room.ruleVersion !== "fog-harbor-draft-2" ||
      room.stateVersion !== stateVersion ||
      (room.clock !== null && (!room.clock || !exact(room.clock, "now", "deadline"))) ||
      (clock.deadline !== null && room.clock?.deadline !== clock.deadline)
    )
      return false;
    return (
      fogTable().sync({ roomId, gameId, seat: self as Seat | null, epoch }, { epoch, room }) !==
      null
    );
  } catch {
    return false;
  }
}

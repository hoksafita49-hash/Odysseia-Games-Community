import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";

const seat = (n) => Number.isInteger(n) && n >= 0 && n < 4;
const rank = (n) => [7, 8, 9, "wild"].includes(n);
function fields(value, names) {
  assert.ok(value && typeof value === "object" && !Array.isArray(value));
  assert.ok(
    isDeepStrictEqual(Object.keys(value).sort(), names.split(" ").sort()),
    "投影字段不符合公开契约",
  );
}
function number(value) {
  assert.ok(Number.isSafeInteger(value) && value >= 0);
}
function text(value) {
  assert.ok(typeof value === "string" && value.length > 0);
}
export function gameView(view, self, finished = false) {
  fields(view, "round target actor players last reveal hand legal");
  number(view.round);
  assert.ok([7, 8, 9].includes(view.target) && (seat(view.actor) || view.actor === null));
  assert.ok(Array.isArray(view.players) && view.players.length === 4);
  const seats = new Set();
  for (const player of view.players) {
    fields(player, "seat count risk active");
    assert.ok(seat(player.seat) && !seats.has(player.seat));
    seats.add(player.seat);
    number(player.count);
    assert.ok(
      player.count <= 5 && typeof player.active === "boolean" && Number.isFinite(player.risk),
    );
  }
  if (view.last !== null) {
    fields(view.last, "seat count");
    assert.ok(seat(view.last.seat) && [1, 2, 3].includes(view.last.count));
  }
  if (view.reveal !== null) {
    const r = view.reveal;
    fields(r, "seat cards challenger penalized roll eliminated");
    assert.ok([r.seat, r.challenger, r.penalized].every(seat) && r.seat !== r.challenger);
    assert.ok([r.seat, r.challenger].includes(r.penalized) && typeof r.eliminated === "boolean");
    assert.ok(Array.isArray(r.cards) && [1, 2, 3].includes(r.cards.length) && r.cards.every(rank));
    assert.ok(Number.isInteger(r.roll) && r.roll >= 1 && r.roll <= 100);
  }
  const mine = view.players.find((p) => p.seat === self);
  assert.ok(
    Array.isArray(view.hand) && view.hand.length === (mine?.active && !finished ? mine.count : 0),
    "手牌数量或受众错误",
  );
  const ids = new Set();
  for (const card of view.hand) {
    fields(card, "id rank");
    text(card.id);
    assert.ok(rank(card.rank) && !ids.has(card.id));
    ids.add(card.id);
  }
  assert.ok(
    Array.isArray(view.legal) &&
      view.legal.every((action) => action === "challenge" || action === "play"),
  );
  if (finished || !mine?.active || self !== view.actor) assert.equal(view.legal.length, 0);
}
export function roomView(room, self) {
  if (room === null) return;
  fields(
    room,
    "roomId version readyEpoch phase host self members locator turnMs serverTime deadline gameId stateVersion eventSeq game result",
  );
  assert.ok(seat(room.self) && seat(room.host) && room.self === self);
  text(room.roomId);
  assert.ok(Number.isSafeInteger(room.readyEpoch) && room.readyEpoch > 0);
  assert.ok(["waiting", "playing", "finished"].includes(room.phase));
  assert.ok([20000, 40000].includes(room.turnMs));
  for (const n of [room.version, room.serverTime, room.stateVersion, room.eventSeq]) number(n);
  if (room.deadline !== null) number(room.deadline);
  if (room.phase === "waiting" && self === room.host) text(room.locator);
  else assert.ok(room.locator === null, "非房主或已开局仍收到邀请定位");
  assert.ok(Array.isArray(room.members) && room.members.length <= 4);
  const seen = new Set();
  for (const m of room.members) {
    fields(m, "seat displayName ready online reconnectUntil");
    assert.ok(seat(m.seat) && !seen.has(m.seat));
    seen.add(m.seat);
    text(m.displayName);
    assert.ok(typeof m.ready === "boolean" && typeof m.online === "boolean");
    if (m.reconnectUntil !== null) number(m.reconnectUntil);
  }
  if (room.phase === "waiting") assert.ok(room.game === null && room.gameId === null);
  else {
    text(room.gameId);
    gameView(room.game, self, room.phase === "finished");
  }
  if (room.phase === "finished") {
    const r = room.result;
    fields(r, "winner placements reason denominator netNumerators");
    assert.ok(seat(r.winner) || r.winner === null);
    assert.ok(["last", "all-left"].includes(r.reason));
    assert.ok(
      Array.isArray(r.placements) &&
        r.placements.every((group) => Array.isArray(group) && group.every(seat)),
    );
    assert.ok(typeof r.denominator === "string" && /^[1-9]\d*$/.test(r.denominator));
    assert.ok(
      Array.isArray(r.netNumerators) &&
        r.netNumerators.length === 4 &&
        r.netNumerators.every((n) => typeof n === "string" && /^-?\d+$/.test(n)),
    );
    assert.equal(
      r.netNumerators.reduce((sum, n) => sum + BigInt(n), 0n),
      0n,
    );
  } else assert.ok(room.result === null);
}
export function replyView(reply, self) {
  if (reply?.ok === true) {
    fields(reply, "ok room");
    roomView(reply.room, self);
  } else {
    fields(reply, "ok code");
    assert.ok(
      reply.ok === false &&
        [
          "ROOM_UNAVAILABLE",
          "BAD_COMMAND",
          "STALE",
          "UNAUTHORIZED",
          "UNAVAILABLE",
          "RATE_LIMITED",
        ].includes(reply.code),
    );
  }
}
// 比较同一版本的四份投影。每张实体只能出现一次，公开内容逐字段一致。
export function compareTable(views, finished = false) {
  assert.equal(views.length, 4);
  const ids = new Set(),
    ranks = new Map();
  let shared;
  views.forEach((view, i) => {
    gameView(view, i, finished);
    const { hand, legal, ...visible } = view;
    if (shared) assert.ok(isDeepStrictEqual(shared, visible), "四席公开视图不一致");
    shared = visible;
    for (const card of hand) {
      assert.ok(!ids.has(card.id), "实体跨席重复");
      ids.add(card.id);
      const n = (ranks.get(card.rank) ?? 0) + 1;
      assert.ok(n <= (card.rank === "wild" ? 2 : 8), "牌面数量超出牌组");
      ranks.set(card.rank, n);
    }
  });
}

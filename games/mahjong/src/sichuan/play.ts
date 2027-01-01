import {
  draw,
  faceOf,
  four,
  lockChoice,
  nextSeat,
  openWindow,
  randomIndex,
  resolveWindow,
  type Seat,
  seats,
  type Tile,
  validateTiles,
} from "../core/index.js";
import {
  type Action,
  abandoned,
  active,
  options,
  type Phase,
  swap,
  type Table,
  turns,
  win,
} from "./model.js";
import {
  autoDiscard,
  classify,
  defaultMissing,
  defaultSwap,
  required,
  suit,
  suits,
} from "./rules.js";
import type { Dry } from "./settlement.js";

export function open(t: Table, phase: Phase) {
  t.phase = phase;
  t.generation++;
  const seconds = phase.kind === "exchange" ? 20 : phase.kind === "declare" ? 10 : 15;
  t.deadline =
    phase.kind === "end"
      ? t.now
      : phase.kind === "response"
        ? phase.window.deadline
        : t.now + seconds * (t.input.timing === "relaxed" ? 2000 : 1000);
  if (!Number.isSafeInteger(t.deadline)) throw Error("截止时间越界");
}
function remove(t: Table, s: Seat, tiles: readonly Tile[]) {
  const h = t.hands[s];
  const concealed = h.concealed.filter((x) => !tiles.includes(x));
  if (h.concealed.length - concealed.length !== tiles.length) throw Error("实体归属异常");
  t.hands[s] = { ...h, concealed };
}
function take(t: Table, s: Seat, kong: boolean) {
  const { tile, remaining } = draw(t.wall, kong ? "tail" : "head");
  t.wall = remaining;
  t.passed[s] = false;
  const h = t.hands[s];
  t.hands[s] = { ...h, concealed: [...h.concealed, tile] };
  open(t, { kind: "turn", seat: s, drawn: tile, afterKong: kong });
}
function endDry(t: Table) {
  const classes: Partial<Record<Seat, Dry>> = {};
  for (const s of active(t)) classes[s] = classify(t.hands[s], required(t.missing?.[s]));
  open(t, { kind: "end", reason: t.wall.length ? "abandoned" : "dry", classes });
}
function next(t: Table, from: Seat, leaving: readonly Seat[]) {
  const playing = active(t);
  if (playing.length <= 1) return open(t, { kind: "end", reason: "normal", classes: {} });
  if (!t.wall.length) return endDry(t);
  // 完成整批裁决后再应用同刻离席，余席全退则不得继续摸牌。
  for (const s of leaving) if (playing.includes(s)) t.left[s] = true;
  if (abandoned(t)) return endDry(t);
  let s = nextSeat(from);
  while (!playing.includes(s)) s = nextSeat(s);
  take(t, s, false);
}
function batch(t: Table, winners: Seat[], leaving: readonly Seat[]) {
  const p = t.phase;
  if (p.kind !== "turn" && p.kind !== "response") throw Error("错误胡牌时机");
  const source = p.kind === "turn" ? p.seat : p.window.source;
  const kind = p.kind === "turn" ? "self" : p.window.kind;
  const tile = p.kind === "turn" ? required(p.drawn ?? undefined) : p.window.tile;
  const wins = winners.map((seat) => {
    const result = win(t, seat);
    if (!result) throw Error("锁定胡无法复核");
    return { seat, score: result };
  });
  t.facts.push({
    kind,
    seat: source,
    wins: wins.map((w) => ({ seat: w.seat, weight: w.score.weight })),
  });
  t.batches.push({ active: active(t), source, kind, tile, wins, event: t.facts.length });
  next(t, winners.length === 1 ? required(winners[0]) : source, leaving);
}

function offer(t: Table, s: Seat, tile: Tile, rob: boolean, afterKong: boolean) {
  remove(t, s, [tile]);
  if (!rob) t.river.push({ seat: s, tile, taken: false });
  const window = openWindow(
    rob ? "rob" : "discard",
    s,
    tile,
    t.now,
    t.input.timing === "relaxed" ? 12000 : t.input.timing === "control4" ? 4000 : 6000,
  );
  open(t, { kind: "response", window, afterKong });
}

function resolve(t: Table, leaving: readonly Seat[]) {
  const p = t.phase;
  if (p.kind !== "response") throw Error("缺少响应窗");
  const w = p.window;
  const verdict = resolveWindow(w, t.now);
  if (!verdict) throw Error("响应窗尚未截止");
  for (const s of active(t)) {
    if (w.choices[s]?.kind !== "win" && win(t, s)) t.passed[s] = true;
  }
  if (verdict.kind === "wins") return batch(t, verdict.winners, leaving);
  const { source, tile } = w;
  if (w.kind === "rob") {
    const hand = t.hands[source];
    const pong = hand.melds.find(
      (m) => m.kind === "pong" && m.tiles.every((x) => faceOf(x) === faceOf(tile)),
    );
    if (!pong) throw Error("补杠缺少原碰");
    t.hands[source] = {
      ...hand,
      melds: hand.melds.map((m) =>
        m === pong ? { kind: "addedKong", tiles: [...m.tiles, tile] } : m,
      ),
    };
    t.facts.push({ kind: "added", seat: source });
    return take(t, source, true);
  }
  if (verdict.kind === "pass") return next(t, source, leaving);
  const { seat, choice } = verdict;
  if (choice.kind === "chi") throw Error("四川麻将禁止吃牌");
  remove(t, seat, choice.tiles);
  required(t.river.at(-1)).taken = true;
  const h = t.hands[seat];
  t.hands[seat] = {
    ...h,
    melds: [...h.melds, { kind: choice.kind, tiles: [...choice.tiles, tile] }],
  };
  if (choice.kind === "pong") return open(t, { kind: "turn", seat, drawn: null, afterKong: false });
  t.facts.push({ kind: "open", seat, payer: source });
  take(t, seat, true);
}

export function act(t: Table, s: Seat, a: Action, leaving: readonly Seat[]): boolean {
  if (!a || typeof a !== "object" || t.left[s] || !active(t).includes(s)) return false;
  const p = t.phase,
    h = t.hands[s];
  if (p.kind === "exchange") {
    if (a.kind !== "swap" || p.choices[s] || !Array.isArray(a.tiles) || a.tiles.length !== 3)
      return false;
    const sent = h.concealed.filter((tile) => a.tiles.includes(tile));
    if (sent.length !== 3 || new Set(sent.map(suit)).size !== 1) return false;
    p.choices[s] = sent;
  } else if (p.kind === "declare") {
    if (a.kind !== "missing" || p.choices[s] !== undefined || !suits.includes(a.suit)) return false;
    p.choices[s] = a.suit;
  } else if (p.kind === "response") {
    if (a.kind !== "respond" || !a.choice || typeof a.choice !== "object") return false;
    const locked = lockChoice(p.window, s, t.now, a.choice, options(t, s));
    if (!locked) return false;
    p.window = locked;
  } else if (p.kind === "turn") {
    if (
      !turns(t, s).some(
        (move) =>
          move.kind === a.kind && (!("tile" in move) || ("tile" in a && move.tile === a.tile)),
      )
    )
      return false;
    if (a.kind === "self") batch(t, [s], leaving);
    else if (a.kind === "concealedKong") {
      const tiles = h.concealed.filter((x) => faceOf(x) === faceOf(a.tile));
      remove(t, s, tiles);
      t.hands[s] = { ...t.hands[s], melds: [...h.melds, { kind: "concealedKong", tiles }] };
      t.facts.push({ kind: "concealed", seat: s });
      take(t, s, true);
    } else if (a.kind === "discard" || a.kind === "addedKong")
      offer(t, s, a.tile, a.kind === "addedKong", p.afterKong);
    else return false;
  } else return false;
  return true;
}

// 余席全退后，仅完成已欠的一次弃牌，不再开新窗或摸下一张。
export function closeAbandoned(t: Table) {
  const p = t.phase;
  if (p.kind !== "turn" || !abandoned(t)) return;
  const tile = autoDiscard(t.hands[p.seat].concealed, required(t.missing?.[p.seat]), p.drawn);
  remove(t, p.seat, [tile]);
  t.river.push({ seat: p.seat, tile, taken: false });
  endDry(t);
}

export function expire(t: Table, random: (limit: number) => number, leaving: readonly Seat[]) {
  const p = t.phase;
  if ((p.kind === "exchange" || p.kind === "declare") && abandoned(t))
    return open(t, { kind: "end", reason: "beforeMissing", classes: {} });
  if (p.kind === "exchange") {
    for (const s of seats) p.choices[s] ??= defaultSwap(t.hands[s].concealed);
    const direction = required(([1, 3, 2] as const)[randomIndex(random, 3)]);
    swap(t, p.choices, direction);
    open(t, { kind: "declare", choices: {} });
  } else if (p.kind === "declare") {
    t.missing = four((s) => p.choices[s] ?? defaultMissing(t.hands[s].concealed));
    open(t, { kind: "turn", seat: t.dealer, drawn: t.firstDraw, afterKong: false });
  } else if (p.kind === "turn") {
    const tile = autoDiscard(t.hands[p.seat].concealed, required(t.missing?.[p.seat]), p.drawn);
    offer(t, p.seat, tile, false, p.afterKong);
  } else if (p.kind === "response") {
    resolve(t, leaving);
  }
}
export function checkTable(t: Table) {
  const p = t.phase;
  const all = [...t.wall, ...t.river.filter((r) => !r.taken).map((r) => r.tile)];
  // 自摸胡张保留在胡家手中，点炮牌保留在牌河，抢杠实体单独保存。
  for (const b of t.batches) if (b.kind === "rob") all.push(b.tile);
  if (p.kind === "response" && p.window.kind === "rob") all.push(p.window.tile);
  for (const s of seats) {
    const hand = t.hands[s];
    all.push(...hand.concealed, ...hand.melds.flatMap((m) => m.tiles));
    const drawn =
      (p.kind === "turn" && p.seat === s) ||
      (t.missing === null && s === t.dealer) ||
      t.batches.some((b) => b.kind === "self" && b.source === s);
    if (hand.concealed.length !== 13 - 3 * hand.melds.length + Number(drawn))
      throw Error("暗手数量不守恒");
  }
  if (all.length !== 108) throw Error("全桌实体总数错误");
  validateTiles(all, 108);
}

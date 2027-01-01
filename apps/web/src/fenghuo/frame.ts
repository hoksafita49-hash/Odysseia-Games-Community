import type {
  FenghuoAction,
  FenghuoOption,
  FenghuoResult,
  FenghuoView,
} from "@odysseia/fenghuo-sanguo/protocol";

// 这层与四、六款共用。按公开协议的字面量类型锁版，不加载图鉴、美术或规则引擎。
export const fenghuoVersion: FenghuoView["ruleVersion"] = "fenghuo-FH-160-A1";
export type FenghuoGame = "fh5" | "fh8";
export type FenghuoFrame = {
  game: FenghuoGame;
  epoch: number;
  view: FenghuoView;
  seats: readonly { name: string; offline: boolean }[];
  clock: { now: number; deadline: number; version: number };
};
export type FenghuoIntent = {
  game: FenghuoGame;
  gameId: string;
  expectedVersion: number;
  action: FenghuoAction;
};

// 反制窗对全桌等长。仅放弃时本席静候服务端收窗，不代答，不据手牌猜测资格。
export function playerActions(view: FenghuoView) {
  const actions = view.self?.actions ?? [];
  return view.stage === "counter" && actions.length === 1 && actions[0]?.type === "pass"
    ? []
    : actions;
}

function exact(item: object, fields: string, extra = "") {
  const keys = fields.split(" ");
  return (
    !!item &&
    typeof item === "object" &&
    !Array.isArray(item) &&
    keys.every((k) => Object.hasOwn(item, k)) &&
    Object.keys(item).every(
      (k) => keys.includes(k) || (extra !== "" && extra.split(" ").includes(k)),
    )
  );
}
function count(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
}
function seat(v: unknown, size: number) {
  return count(v) && v < size;
}
function list<T>(items: T[], valid: (item: T, i: number) => boolean) {
  return Array.isArray(items) && items.every(valid);
}
function text(v: unknown): v is string {
  return typeof v === "string";
}
const role = (v: unknown) => text(v) && /^R0[1-4]$/.test(v);
const hero = (v: unknown) => text(v) && /^H(0[1-9]|[1-3]\d|4[0-8])$/.test(v);
const face = (v: unknown) => text(v) && /^C(0[1-9]|[1-3]\d|4[0-3])$/.test(v);
function cards(items: FenghuoView["table"]) {
  return list(
    items,
    (c) =>
      exact(c, "id artId suit rank") &&
      text(c.id) &&
      !!c.id &&
      face(c.artId) &&
      ["spade", "heart", "club", "diamond"].includes(c.suit) &&
      count(c.rank) &&
      c.rank >= 1 &&
      c.rank <= 13,
  );
}

export function validFenghuoResult(r: FenghuoResult, size: number, gameId: string) {
  return (
    exact(r, "gameId ruleVersion seats winner reason players") &&
    r.gameId === gameId &&
    r.ruleVersion === fenghuoVersion &&
    r.seats === size &&
    (r.winner === null || ["lord", "rebel", "spy"].includes(r.winner)) &&
    text(r.reason) &&
    list(
      r.players,
      (p, i) =>
        exact(p, "seat role hero dead left won") &&
        i === p.seat &&
        role(p.role) &&
        (p.hero === null || hero(p.hero)) &&
        typeof p.dead === "boolean" &&
        typeof p.left === "boolean" &&
        (r.winner === null ? p.won === null : typeof p.won === "boolean"),
    ) &&
    r.players.length === size
  );
}

function validOption(o: FenghuoOption, size: number) {
  return (
    exact(
      o,
      "type key label ids minCards maxCards targets minTargets maxTargets",
      "hero face skill pairs",
    ) &&
    ["choose", "play", "skill", "respond", "pass", "end", "discard", "recast", "order"].includes(
      o.type,
    ) &&
    text(o.key) &&
    !!o.key &&
    text(o.label) &&
    (o.hero === undefined || hero(o.hero)) &&
    (o.face === undefined || face(o.face)) &&
    (o.skill === undefined || text(o.skill)) &&
    list(o.ids, text) &&
    list(o.targets, (n) => seat(n, size)) &&
    count(o.minCards) &&
    count(o.maxCards) &&
    o.minCards <= o.maxCards &&
    count(o.minTargets) &&
    count(o.maxTargets) &&
    o.minTargets <= o.maxTargets &&
    (o.pairs === undefined ||
      list(
        o.pairs,
        (pair) =>
          Array.isArray(pair) && pair.length === 2 && pair.every((n) => o.targets.includes(n)),
      ))
  );
}

function validView(v: FenghuoView, size: number, me: number) {
  if (
    !exact(
      v,
      "gameId ruleVersion seats scene lord round turn stage phase actor deadline baseVersion players prompt source target face table remaining discardCount logs self result",
    ) ||
    v.ruleVersion !== fenghuoVersion ||
    v.seats !== size ||
    v.result !== null ||
    !text(v.scene) ||
    !/^S0[1-5]$/.test(v.scene) ||
    !seat(v.lord, size) ||
    !count(v.round) ||
    !count(v.remaining) ||
    !count(v.discardCount) ||
    !["lord", "choose", "play", "respond", "counter", "rescue", "discard", "skill"].includes(
      v.stage,
    ) ||
    !(
      v.phase === null ||
      ["prepare", "judge", "draw", "play", "discard", "finish"].includes(v.phase)
    ) ||
    ![v.turn, v.actor, v.source, v.target].every((n) => n === null || seat(n, size)) ||
    !(v.face === null || face(v.face)) ||
    !text(v.prompt) ||
    !cards(v.table) ||
    !list(v.logs, text)
  )
    return false;

  if (
    !list(
      v.players,
      (p, i) =>
        exact(
          p,
          "seat role hero hp maxHp count dead left offline chained flipped dying range distance equipment judgments marks",
        ) &&
        p.seat === i &&
        (p.hero === null || hero(p.hero)) &&
        (v.stage !== "choose" || i === v.lord || p.hero === null) &&
        (i === v.lord ? p.role === "R01" : p.dead || i === me ? role(p.role) : p.role === null) &&
        Number.isSafeInteger(p.hp) &&
        count(p.maxHp) &&
        count(p.count) &&
        count(p.range) &&
        (p.distance === null || count(p.distance)) &&
        [p.dead, p.left, p.offline, p.chained, p.flipped, p.dying].every(
          (b) => typeof b === "boolean",
        ) &&
        cards(p.equipment) &&
        cards(p.judgments) &&
        list(p.marks, text),
    ) ||
    v.players.length !== size
  )
    return false;
  const self = v.self;
  const player = v.players[me];
  if (!player || player.left) return false;
  // 阵亡者保留房内原席，但不再下发手牌、候选、私有选择或动作。
  if (player.dead) return self === null;
  return (
    !!self &&
    exact(self, "seat role hand candidates selected privateCards actions") &&
    self.seat === me &&
    self.role === player.role &&
    cards(self.hand) &&
    self.hand.length === player.count &&
    list(self.candidates, hero) &&
    (self.selected === null || self.candidates.includes(self.selected)) &&
    cards(self.privateCards) &&
    list(self.actions, (o) => validOption(o, size)) &&
    new Set(self.actions.map((o) => o.key)).size === self.actions.length
  );
}

export function validFenghuoFrame(
  f: FenghuoFrame,
  gameId: string,
  me: number,
  epoch: number,
  version: number,
) {
  const size = f.game === "fh5" ? 5 : 8;
  return (
    exact(f, "game epoch view seats clock") &&
    f.epoch === epoch &&
    !!gameId.trim() &&
    seat(me, size) &&
    validView(f.view, size, me) &&
    f.view.gameId === gameId &&
    exact(f.clock, "now deadline version") &&
    count(f.clock.now) &&
    count(f.clock.deadline) &&
    f.view.deadline === f.clock.deadline &&
    count(version) &&
    f.view.baseVersion === version &&
    f.clock.version === version &&
    Array.isArray(f.seats) &&
    f.seats.length === size &&
    f.seats.every((p) => exact(p, "name offline") && text(p.name) && typeof p.offline === "boolean")
  );
}

export function includesAll<T>(allowed: T[], selected: T[]) {
  return new Set(selected).size === selected.length && selected.every((x) => allowed.includes(x));
}

export function complete(o: FenghuoOption, cards: string[], targets: number[], split: number) {
  if (!includesAll(o.ids, cards) || !includesAll(o.targets, targets)) return false;
  if (
    cards.length < o.minCards ||
    cards.length > o.maxCards ||
    targets.length < o.minTargets ||
    targets.length > o.maxTargets
  )
    return false;
  if (o.pairs && !o.pairs.some(([a, b]) => a === targets[0] && b === targets[1])) return false;
  return o.type !== "order" || (Number.isInteger(split) && split >= 0 && split <= cards.length);
}

export function allowedAction(f: FenghuoFrame, a: FenghuoAction) {
  const self = f.view.self;
  if (!self || f.seats[self.seat]?.offline || f.clock.now >= f.clock.deadline || !a) return false;
  const option = playerActions(f.view).find((o) => o.key === a.key && o.type === a.type);
  return (
    !!option &&
    exact(a, a.type === "order" ? "type key cards targets split" : "type key cards targets") &&
    Array.isArray(a.cards) &&
    Array.isArray(a.targets) &&
    complete(option, a.cards, a.targets, a.split ?? -1)
  );
}

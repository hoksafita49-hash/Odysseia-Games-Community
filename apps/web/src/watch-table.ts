import type { FenghuoView } from "@odysseia/fenghuo-sanguo/protocol";
import { type FenghuoGame, fenghuoVersion, validFenghuoResult } from "./fenghuo/frame.js";
import type { FogDelivery } from "./fog-harbor/table.js";
import type { FuseView } from "./fuse-view.js";
import { type PartyFrame, validPartyFrame } from "./party/frame.js";
import type { TableAudience, TableFrame } from "./table-frame.js";
import type { ChessView, DView, MahjongView } from "./table-views.js";

type Clock = { now: number; deadline: number | null };
type PublicBattle = Omit<FenghuoView, "gameId" | "baseVersion" | "self" | "result"> & {
  self: null;
  result: Omit<NonNullable<FenghuoView["result"]>, "gameId"> | null;
};
type Fog = FogDelivery["room"];
type Mahjong = Required<
  Pick<
    MahjongView,
    "stage" | "actor" | "dealer" | "seconds" | "remaining" | "counts" | "river" | "melds" | "offer"
  >
> & { mine: null };
type Views = {
  fh5: PublicBattle;
  fh8: PublicBattle;
  x1: Required<
    Pick<ChessView, "red" | "turn" | "check" | "clocks" | "seconds" | "board" | "line" | "ruling">
  > & {
    result: { winner: number | null; reason: string; mate?: Record<string, unknown> } | null;
  };
  d1: Pick<
    DView,
    | "phase"
    | "actor"
    | "landlord"
    | "seconds"
    | "bottom"
    | "counts"
    | "table"
    | "multipliers"
    | "played"
    | "seatActions"
  > & { self: null };
  m1: Mahjong & { variant: "大众麻将" } & Required<Pick<MahjongView, "result">>;
  m2: Mahjong & { variant: "四川麻将" } & Required<
      Pick<MahjongView, "missing" | "direction" | "batches">
    >;
  fuse: Omit<FuseView, "gameId" | "baseVersion" | "self" | "phase" | "stage"> & {
    self: null;
    phase: "act" | "end";
    stage: "turn" | "defuse" | "reinsert" | "end";
    deadline: number | null;
    bombs: number;
  };
  fog: Pick<Fog, "clock" | "ruleVersion" | "result"> & {
    self: null;
    game: Omit<Fog["game"], "hand" | "legal" | "ownFuses">;
  };
};

// 观战协议不含订阅、席位绑定和命令版本。只接收服务端公开投影的字段。
export type WatchPacket = {
  [G in keyof Views]: {
    game: G;
    self: null;
    phase: "playing" | "finished";
    frame: { game: G; view: Views[G]; clock: Clock };
  };
}[keyof Views];

type Display =
  | {
      kind: "fenghuo";
      frame: { game: FenghuoGame; epoch: number; view: FenghuoView; clock: Clock };
    }
  | { kind: "table"; frame: TableFrame; audience: TableAudience }
  | { kind: "party"; frame: PartyFrame; roomId: string; gameId: string };

function count(value: unknown, max = Number.MAX_SAFE_INTEGER): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= max;
}

// 只接受普通数据。空洞、数组附加属性、原型字段和不可枚举值不能绕过逐层字段检查。
function data(value: unknown, depth = 0): boolean {
  if (value === null || typeof value !== "object")
    return (
      typeof value === "string" ||
      typeof value === "boolean" ||
      value === null ||
      count(value) ||
      value === -1
    );
  if (depth > 10) return false;
  const array = Array.isArray(value);
  if (Object.getPrototypeOf(value) !== (array ? Array.prototype : Object.prototype)) return false;
  const keys = Object.keys(value);
  return (
    (!array || value.length === keys.length) &&
    Reflect.ownKeys(value).length === keys.length + Number(array) &&
    keys.every((key, index) => {
      const item = Object.getOwnPropertyDescriptor(value, key);
      return (
        (!array || key === String(index)) &&
        !!item &&
        "value" in item &&
        // 濒死时体力可能低于 −1。其他数值仍走原有检查。
        ((key === "hp" && Number.isSafeInteger(item.value)) || data(item.value, depth + 1))
      );
    })
  );
}

function exact(value: object, fields: string) {
  const keys = fields.split(" ");
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

function square(point: unknown) {
  return typeof point === "string" && /^[a-i][0-9]$/.test(point);
}

// 将死时可能附有公开的杀法标记，逐种检查附带坐标，不转交任意扩展字段。
const matePoints = {
  "x.stable": "rook exit",
  "x.corner": "rook exit general gate",
  "x.horses": "guard exit",
  "x.smother": "screen center blocker",
  "x.double_cannon": "screen",
  "x.horse_screen": "screen gates",
};
function validMate(m: Record<string, unknown>, v: Views["x1"]) {
  if (typeof m.kind !== "string" || !Object.hasOwn(matePoints, m.kind)) return false;
  const points = `from to king ${matePoints[m.kind as keyof typeof matePoints]}`;
  const last = v.line.at(-1);
  return (
    exact(m, `kind ply ${points}`) &&
    m.ply === v.line.length &&
    m.from === last?.from &&
    m.to === last?.to &&
    points
      .split(" ")
      .every((key) =>
        key === "gates"
          ? Array.isArray(m.gates) && m.gates.length === 2 && m.gates.every(square)
          : square(m[key]),
      )
  );
}

function chess(v: Views["x1"], end: boolean) {
  const { ruling, result } = v;
  return (
    exact(v, "red turn check clocks seconds board line ruling result") &&
    count(v.red, 1) &&
    (v.turn === "red" || v.turn === "black") &&
    typeof v.check === "boolean" &&
    exact(v.clocks, "red black") &&
    count(v.clocks.red) &&
    count(v.clocks.black) &&
    Array.isArray(v.board) &&
    v.board.length === 90 &&
    v.board.every(
      (p) =>
        p === null ||
        (exact(p, "kind color") &&
          ["K", "A", "E", "H", "R", "C", "P"].includes(p.kind) &&
          (p.color === "red" || p.color === "black")),
    ) &&
    Array.isArray(v.line) &&
    v.line.every((p) => exact(p, "from to") && square(p.from) && square(p.to)) &&
    (ruling === null || (exact(ruling, "type") && ["review", "change"].includes(ruling.type))) &&
    (v.seconds === null) === (end || ruling?.type === "review") &&
    (end
      ? !!result &&
        exact(result, result.mate ? "winner reason mate" : "winner reason") &&
        (result.winner === null || count(result.winner, 1)) &&
        [
          "checkmate",
          "stalemate",
          "insufficient",
          "resign",
          "timeout",
          "agreement",
          "perpetual",
          "unchanged",
          "limit",
          "void",
        ].includes(result.reason) &&
        (!result.mate || (result.reason === "checkmate" && validMate(result.mate, v)))
      : result === null)
  );
}

function cards(values: readonly number[], min: number, max: number) {
  return (
    Array.isArray(values) &&
    values.length >= min &&
    values.length <= max &&
    new Set(values).size === values.length &&
    values.every((id) => count(id, 53))
  );
}
function poker(v: Views["d1"], end: boolean) {
  const { phase, actor, landlord, table, multipliers, played, seatActions } = v;
  const bidding = phase === "call" || phase === "rob";
  const active = bidding || phase === "play";
  const exposed = phase === "play" || end;
  if (
    !Array.isArray(v.counts) ||
    v.counts.length !== 3 ||
    !v.counts.every((n, i) => count(n, i === landlord ? 20 : 17))
  )
    return false;
  // 只校对本副已经公开的张数和最后一手，未提供累计时不补历史。
  const shown = (landlord === null ? 51 : 54) - v.counts.reduce((sum, n) => sum + n, 0);
  return (
    exact(
      v,
      "phase actor landlord seconds bottom counts table multipliers self" +
        (played === undefined ? "" : " played") +
        (seatActions === undefined ? "" : " seatActions"),
    ) &&
    v.self === null &&
    (active || phase === "double" || phase === "review" || phase === "finished") &&
    end === (phase === "finished") &&
    (v.seconds === null) === (end || phase === "review") &&
    (active ? count(actor, 2) : actor === null) &&
    ((exposed && landlord !== null) || shown === 0) &&
    Array.isArray(multipliers) &&
    (landlord === null
      ? (bidding || end) && v.bottom === null && !multipliers.length
      : !bidding &&
        count(landlord, 2) &&
        !!v.bottom &&
        cards(v.bottom, 3, 3) &&
        multipliers.length === 2 &&
        new Set(multipliers.map((m) => m.farmer)).size === 2 &&
        multipliers.every(
          (m) =>
            exact(m, "farmer raw capped") &&
            count(m.farmer, 2) &&
            m.farmer !== landlord &&
            count(m.raw) &&
            count(m.capped, m.raw) &&
            m.capped > 0,
        )) &&
    (seatActions === undefined ||
      (Array.isArray(seatActions) &&
        seatActions.length === 3 &&
        !end &&
        seatActions.every((action, seat) => {
          if (action === null) return true;
          if (action === "pass") return phase === "play" && table !== null && table.seat !== seat;
          if (action === "double" || action === "noDouble") return phase === "play";
          return phase !== "play" && ["call", "noCall", "rob", "noRob"].includes(action);
        }))) &&
    (played === undefined || cards(played, shown, shown)) &&
    (table === null ||
      (exposed &&
        landlord !== null &&
        exact(table, "seat cards") &&
        count(table.seat, 2) &&
        cards(table.cards, 1, Math.min(shown, 20)) &&
        (!played ||
          table.cards.every((card, i) => played[shown - table.cards.length + i] === card))))
  );
}

function mahjong(v: Views["m1"] | Views["m2"], standard: boolean, end: boolean) {
  const { stage, actor, offer } = v;
  const face = (n: unknown) => count(n, standard ? 33 : 26);
  const seat = (n: unknown) => count(n, 3);
  const common = "variant stage actor dealer seconds remaining counts river melds offer mine ";
  if (
    !exact(v, common + (standard ? "result" : "missing direction batches")) ||
    v.mine !== null ||
    v.variant !== (standard ? "大众麻将" : "四川麻将") ||
    (stage !== "turn" &&
      stage !== "response" &&
      stage !== "end" &&
      (standard || (stage !== "exchange" && stage !== "declare"))) ||
    end !== (stage === "end") ||
    end !== (v.seconds === null) ||
    !seat(v.dealer) ||
    (stage === "turn" ? !seat(actor) : actor !== null) ||
    !count(v.remaining, standard ? 136 : 108) ||
    !Array.isArray(v.counts) ||
    v.counts.length !== 4 ||
    !v.counts.every((n) => count(n, 14)) ||
    !Array.isArray(v.river) ||
    !v.river.every(
      (r) =>
        seat(r.seat) &&
        face(r.face) &&
        (standard
          ? exact(r, "seat face takenBy") && (r.takenBy === null || seat(r.takenBy))
          : exact(r, "seat face taken") && typeof r.taken === "boolean"),
    ) ||
    !Array.isArray(v.melds) ||
    v.melds.length !== 4 ||
    !v.melds.every(
      (row) =>
        Array.isArray(row) &&
        row.length <= 4 &&
        row.every((m) =>
          m.kind === "concealedKong"
            ? exact(m, "kind")
            : exact(m, "kind faces") &&
              (["pong", "openKong", "addedKong"].includes(m.kind) ||
                (standard && m.kind === "chi")) &&
              Array.isArray(m.faces) &&
              m.faces.length === (m.kind === "chi" || m.kind === "pong" ? 3 : 4) &&
              m.faces.every(face),
        ),
    ) ||
    (stage === "response"
      ? !offer ||
        !exact(offer, "kind source face") ||
        !["discard", "rob"].includes(offer.kind) ||
        !seat(offer.source) ||
        !face(offer.face)
      : offer !== null)
  )
    return false;
  if (v.variant === "大众麻将") {
    const r = v.result;
    return end
      ? !!r &&
          exact(r, "winners") &&
          Array.isArray(r.winners) &&
          r.winners.length <= 3 &&
          r.winners.every(seat) &&
          new Set(r.winners).size === r.winners.length
      : r === null;
  }
  const { direction, missing, batches } = v;
  const early = stage === "exchange" || stage === "declare";
  return (
    (direction === null
      ? stage === "exchange" || end
      : stage !== "exchange" && [1, 2, 3].includes(direction)) &&
    (missing === null
      ? early || end
      : !early &&
        direction !== null &&
        Array.isArray(missing) &&
        missing.length === 4 &&
        missing.every((n) => count(n, 2))) &&
    Array.isArray(batches) &&
    (missing !== null ||
      (!batches.length && !v.river.length && v.melds.every((row) => !row.length))) &&
    batches.every(
      (batch) =>
        exact(batch, "kind wins") &&
        (batch.kind === "discard" || batch.kind === "self" || batch.kind === "rob") &&
        Array.isArray(batch.wins) &&
        batch.wins.length > 0 &&
        batch.wins.length <= 3 &&
        batch.wins.every((w: { seat: number }) => exact(w, "seat") && seat(w.seat)),
    )
  );
}

// 显示键只在组件内有效，不是房间定位符。雾港要求正序号，首个公开帧可从 0 开始。
function publicFace(id: unknown) {
  return typeof id === "string" && /^C(?:0[1-9]|[1-3]\d|4[0-3])$/.test(id);
}

function publicCards(cards: PublicBattle["table"]) {
  return (
    Array.isArray(cards) &&
    cards.every(
      (c) =>
        exact(c, "id artId suit rank") &&
        typeof c.id === "string" &&
        /^F\d{3}$/.test(c.id) &&
        publicFace(c.artId) &&
        ["spade", "heart", "club", "diamond"].includes(c.suit) &&
        count(c.rank, 13) &&
        c.rank > 0,
    )
  );
}

function lines(values: string[]) {
  return Array.isArray(values) && values.every((line) => typeof line === "string");
}

function publicBattle(v: PublicBattle, n: 5 | 8, end: boolean, clock: Clock) {
  const drafting = v.stage === "lord" || v.stage === "choose";
  if (
    !exact(
      v,
      "ruleVersion seats scene lord round turn stage phase actor deadline prompt source target face remaining discardCount players table logs self result",
    ) ||
    v.self !== null ||
    v.ruleVersion !== fenghuoVersion ||
    v.seats !== n ||
    typeof v.scene !== "string" ||
    !/^S0[1-5]$/.test(v.scene) ||
    !count(v.lord, n - 1) ||
    !count(v.round) ||
    ![v.actor, v.turn, v.source, v.target].every((s) => s === null || count(s, n - 1)) ||
    !["lord", "choose", "play", "respond", "counter", "rescue", "discard", "skill", "end"].includes(
      v.stage,
    ) ||
    end !== (v.stage === "end") ||
    end !== (v.result !== null) ||
    v.deadline !== clock.deadline ||
    end !== (v.deadline === null) ||
    (drafting || end
      ? v.phase !== null || v.turn !== null
      : v.turn === null ||
        !v.phase ||
        !["prepare", "judge", "draw", "play", "discard", "finish"].includes(v.phase)) ||
    (v.stage === "lord" && v.actor !== v.lord) ||
    ((v.stage === "choose" || v.stage === "counter" || end) && v.actor !== null) ||
    typeof v.prompt !== "string" ||
    !(v.face === null || publicFace(v.face)) ||
    !count(v.remaining) ||
    !count(v.discardCount) ||
    !publicCards(v.table) ||
    !lines(v.logs) ||
    !Array.isArray(v.players) ||
    v.players.length !== n
  )
    return false;

  // 选将过程不能带出旁席选择。活人身份仅主公公开，距离不能带入某席的视角。
  if (
    !v.players.every(
      (p, i) =>
        exact(
          p,
          "seat hero hp maxHp count dead left offline chained flipped dying range distance role equipment judgments marks",
        ) &&
        p.seat === i &&
        p.distance === null &&
        [p.dead, p.left, p.offline, p.chained, p.flipped, p.dying].every(
          (flag) => typeof flag === "boolean",
        ) &&
        (i === v.lord
          ? p.role === "R01"
          : end || p.dead
            ? p.role !== null && ["R02", "R03", "R04"].includes(p.role)
            : p.role === null) &&
        (p.hero === null ||
          (typeof p.hero === "string" && /^H(?:0[1-9]|[1-3]\d|4[0-8])$/.test(p.hero))) &&
        (!(v.stage === "lord" || (drafting && i !== v.lord)) || p.hero === null) &&
        Number.isSafeInteger(p.hp) &&
        count(p.maxHp) &&
        count(p.count) &&
        count(p.range) &&
        publicCards(p.equipment) &&
        publicCards(p.judgments) &&
        lines(p.marks),
    )
  )
    return false;

  const r = v.result;
  return (
    r === null ||
    (!Object.hasOwn(r, "gameId") &&
      validFenghuoResult({ ...r, gameId: "" }, n, "") &&
      r.players.every((p, i) => {
        const shown = v.players[i];
        return (
          !!shown &&
          p.role === shown.role &&
          p.hero === shown.hero &&
          p.dead === shown.dead &&
          p.left === shown.left
        );
      }))
  );
}

function display(packet: WatchPacket, epoch: number, version: number): Display | null {
  const f = packet.frame;
  const end = packet.phase === "finished";
  const gameId = `watch/${epoch}/${f.game}`;
  const clock = { ...f.clock, version: version + 1 };
  const base = { epoch, clock };
  if (f.game === "fog" || f.game === "fuse") {
    const roomId = `watch/${epoch}`;
    let frame: PartyFrame;
    if (f.game === "fog") {
      const v = f.view;
      if (
        !exact(v, "self ruleVersion clock game result") ||
        !exact(v.game, "phase round target actor players last reveal") ||
        v.self !== null ||
        end !== (v.game.phase === "finished") ||
        !count(v.game.round) ||
        (v.game.last !== null && v.game.phase !== "play") ||
        (v.clock === null
          ? !end
          : v.clock.now !== clock.now || v.clock.deadline !== clock.deadline) ||
        !Array.isArray(v.game.players) ||
        v.game.players.length !== 4 ||
        !v.game.players.every((p, i) => p.seat === i)
      )
        return null;
      const seats = v.game.players.map(() => ({ name: "", offline: false }));
      const game = { ...v.game, hand: [], legal: [] };
      frame = {
        ...base,
        game: f.game,
        seats,
        view: { ...v, roomId, gameId, game, stateVersion: clock.version },
      };
    } else {
      const v = f.view;
      if (
        !exact(
          v,
          "ruleVersion phase stage actor deadline direction remaining bombs players self" +
            (v.turn ? " turn" : "") +
            (v.discard ? " discard" : ""),
        ) ||
        v.self !== null ||
        end !== (v.phase === "end") ||
        v.deadline !== clock.deadline ||
        !Array.isArray(v.players) ||
        v.players.length < 2 ||
        v.players.length > 5
      )
        return null;
      const seats = v.players.map((p) => ({ name: "", offline: p.offline === true }));
      frame = {
        ...base,
        game: f.game,
        seats,
        view: { ...v, gameId, baseVersion: end ? null : clock.version },
      };
    }
    return validPartyFrame(frame, roomId, gameId, null, epoch, clock.version)
      ? { kind: "party", frame, roomId, gameId }
      : null;
  }
  const seconds =
    clock.deadline === null ? null : Math.max(0, Math.ceil((clock.deadline - clock.now) / 1000));
  if (f.game === "fh5" || f.game === "fh8") {
    const v = f.view;
    if (!publicBattle(v, f.game === "fh5" ? 5 : 8, end, f.clock)) return null;
    const view = {
      ...v,
      gameId: "",
      baseVersion: null,
      result: v.result ? { ...v.result, gameId: "" } : null,
    };
    return { kind: "fenghuo", frame: { game: f.game, epoch, clock: f.clock, view } };
  }
  if (f.view.seconds !== seconds) return null;
  const audience = { epoch, game: f.game, gameId, seat: null };
  const common = { gameId, busy: true, version: clock.version };
  let frame: TableFrame;
  if (f.game === "x1" && chess(f.view, end))
    frame = { ...base, game: f.game, view: { ...f.view, gameId, busy: true } };
  else if (f.game === "d1" && poker(f.view, end))
    frame = { ...base, game: f.game, view: { ...f.view, ...common } };
  else if (f.game === "m1" && mahjong(f.view, true, end))
    frame = { ...base, game: f.game, view: { ...f.view, ...common } };
  else if (f.game === "m2" && mahjong(f.view, false, end))
    frame = { ...base, game: f.game, view: { ...f.view, ...common } };
  else return null;
  return { kind: "table", audience, frame };
}

export function watchTable(input: unknown, epoch: number, version: number): Display | null {
  try {
    const p = input as WatchPacket;
    if (
      !count(epoch) ||
      !count(version, Number.MAX_SAFE_INTEGER - 1) ||
      !data(p) ||
      !exact(p, "game self phase frame") ||
      p.self !== null ||
      (p.phase !== "playing" && p.phase !== "finished") ||
      !exact(p.frame, "game view clock") ||
      p.game !== p.frame.game ||
      !exact(p.frame.clock, "now deadline") ||
      !count(p.frame.clock.now) ||
      !(p.frame.clock.deadline === null || count(p.frame.clock.deadline))
    )
      return null;
    return display(p, epoch, version);
  } catch {
    return null;
  }
}

export function isWatchPacket(input: unknown): input is WatchPacket {
  return watchTable(input, 0, 0) !== null;
}

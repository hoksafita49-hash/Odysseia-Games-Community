import type { ChessView, DView, MahjongView } from "../src/table-views.js";

// 仅测试入口导入这些脱敏快照。无账户数据、无远端图片请求，常态用座位文字回退。
export function snapshotSeats(count: number, names: string | null) {
  return Array.from({ length: count }, (_, i) => ({
    name:
      names === "same"
        ? "同名样例"
        : names === "long"
          ? i % 2
            ? "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
            : "超长中文展示名称用于验证头像边界与完整资料"
          : (["甲席", "乙席", "丙席", "丁席"][i] ?? ""),
    offline: names === "offline" && i === 1,
    ...(names === "broken" ? { avatar: "https://cdn.discordapp.com/embed/avatars/99999.png" } : {}),
  }));
}

// 标准初盘的红方投影。只展开固定清单，不在网页生成合法走法。
export const opening: NonNullable<ChessView["legal"]> = [
  "a0 a1 a2",
  "b0 a2 c2",
  "c0 a2 e2",
  "d0 e1",
  "e0 e1",
  "f0 e1",
  "g0 e2 i2",
  "h0 g2 i2",
  "i0 i1 i2",
  "b2 a2 c2 d2 e2 f2 g2 b1 b3 b4 b5 b6 b9",
  "h2 c2 d2 e2 f2 g2 i2 h1 h3 h4 h5 h6 h9",
  "a3 a4",
  "c3 c4",
  "e3 e4",
  "g3 g4",
  "i3 i4",
].flatMap((row) => {
  const [from = "", ...targets] = row.split(" ");
  return targets.map((to) => ({ from, to }));
});

// 手工固定一副开局，底牌 53、52、50 归 0 号。每次只展示一个本人的一段相邻投影。
const examples = {
  出牌回放: { cards: [0], multiple: 1 },
  炸弹回放: { cards: [3, 2, 1, 0], multiple: 2, effect: "bomb" },
  飞机回放: { cards: [6, 5, 4, 2, 1, 0], multiple: 1, effect: "plane" },
  火箭回放: { cards: [53, 52], multiple: 2, effect: "rocket" },
} as const;
export function advanceD(base: DView, title: string, next: boolean): DView {
  if (!base.self) return base;
  const version = base.version + Number(next);
  if (title === "发牌回放") {
    return {
      ...base,
      phase: "call",
      counts: [17, 17, 17],
      version,
      seconds: 8,
      duration: 8,
      bottom: null,
      landlord: null,
      multipliers: [],
      self: {
        ...base.self,
        hand: next
          ? [51, 47, 44, 39, 36, 34, 30, 28, 24, 18, 15, 13, 12, 9, 7, 3, 2]
          : base.self.hand.slice(3),
      },
      actor: next ? 1 : 0,
      ...(next ? { effect: "deal" as const } : {}),
    };
  }
  if (title === "春天回放") {
    const before = base.self.hand.filter((id) => id !== 0);
    const start = {
      ...base,
      version: 62,
      played: before,
      counts: [1, 17, 17],
      self: { ...base.self, hand: [0] },
    };
    if (!next) return start;
    return {
      ...start,
      version: 63,
      actor: null,
      seconds: null,
      phase: "finished",
      effect: "spring",
      played: [...before, 0],
      table: { seat: 0, cards: [0] },
      counts: [0, 17, 17],
      self: null,
      multipliers: base.multipliers.map(({ farmer, raw }) => ({
        farmer,
        raw: 2 * raw,
        capped: 2 * raw,
      })),
    };
  }
  if (!Object.hasOwn(examples, title)) return base;
  const option = examples[title as keyof typeof examples];
  const hand = [53, 52, 50, 49, 44, 41, 40, 37, 32, 31, 25, 22, 16, 6, 5, 4, 3, 2, 1, 0];
  const played: number[] = next ? [...option.cards] : [];
  const left = hand.filter((id) => !played.includes(id));
  return {
    ...base,
    version,
    actor: next ? 1 : 0,
    self: { ...base.self, hand: left },
    counts: [left.length, 17, 17],
    table: next ? { seat: 0, cards: played } : null,
    played,
    multipliers: base.multipliers.map(({ farmer, raw }) => {
      const value = next ? raw * option.multiple : raw;
      return { farmer, raw: value, capped: value };
    }),
    ...(next && "effect" in option ? { effect: option.effect } : {}),
  };
}

export function exchangePair(
  base: Pick<MahjongView, "preferenceKey" | "seats" | "melds" | "dealer">,
  next: boolean,
  busy: boolean,
): MahjongView {
  const keep = [0, 1, 2, 4, 5, 6, 8, 9, 10, 12, 13];
  const sent = [36, 37, 38],
    received = [16, 17, 18];
  return {
    ...base,
    gameId: "exchange",
    variant: "四川麻将",
    viewerSeat: 0,
    counts: [14, 13, 13, 13],
    remaining: 55,
    busy,
    offer: null,
    river: [],
    actor: null,
    version: next ? 2 : 1,
    stage: next ? "declare" : "exchange",
    seconds: next ? 10 : 20,
    duration: next ? 10 : 20,
    direction: next ? 1 : null,
    mine: next
      ? {
          hand: { concealed: [...keep, ...received] },
          sent,
          received,
          suits: [0, 1, 2],
          locked: null,
        }
      : { hand: { concealed: [...keep, ...sent] }, locked: sent },
  };
}

// 对照 games/xiangqi/test 的 rulings 与 engine 棋例，仅展开已知棋谱，不求解局面。
export function chessFrame(
  title: string,
  initial: ChessView["board"],
  seats: { name: string }[],
  busy: boolean,
): ChessView | undefined {
  if (!["将军", "将死", "协议和"].includes(title)) return;
  const common = { gameId: title, seats, busy, red: 0, duration: 600 };
  if (title === "将军") {
    const board: ChessView["board"][number][] = Array(90).fill(null);
    board[3] = { color: "red", kind: "K" };
    board[76] = { color: "red", kind: "R" };
    board[85] = { color: "black", kind: "K" };
    return {
      ...common,
      board,
      clocks: { red: 604000, black: 600000 },
      seconds: 600,
      seat: 1,
      turn: "black",
      line: [{ from: "f8", to: "e8" }],
      result: null,
      check: true,
      legal: [
        { from: "e9", to: "f9" },
        { from: "e9", to: "e8" },
      ],
    };
  }
  const mate = title === "将死";
  const cycle =
    "a0a1 a9a8 a1a2 a8a7 a2a1 a7a8 a1a0 a8a9 i0i1 i9i8 i1i2 i8i7 i2i1 i7i8 i1i0 i8i9 b0c2 b9c7 c2b0 c7b9 h0g2 h9g7 g2h0 g7h9";
  const record = mate
    ? "g3g4 c6c5 h0g2 c5c4 g2f4 a9a8 f4d5 a8a9 d5f6 a9a8 b0c2 a8a9 c2e1 a9a8 e1d3 a8a9 d3c5 g6g5 c5d7"
    : [cycle, "a3a4 a6a5", cycle].join(" ");
  const board = [...initial];
  const index = (square: string) => square.charCodeAt(0) - 97 + 9 * Number(square[1]);
  const line = record.split(" ").map((pair) => {
    const from = pair.slice(0, 2),
      to = pair.slice(2);
    board[index(to)] = board[index(from)] ?? null;
    board[index(from)] = null;
    return { from, to };
  });
  return {
    ...common,
    board,
    seconds: null,
    turn: mate ? "black" : "red",
    line,
    check: mate,
    clocks: mate ? { red: 640000, black: 636000 } : { red: 699998, black: 700000 },
    ...(mate ? { seat: 0, legal: [] } : {}),
    result: mate ? { reason: "checkmate", winner: 0 } : { reason: "agreement", winner: null },
  };
}

import {
  createWall,
  standardEngine as engine,
  faceOf,
  type Seat,
  type StandardAction,
  type StandardInput,
  type StandardState,
  standardVersion,
} from "@odysseia/mahjong";

// 仅给发牌位置指定牌面。先独立排好完整实体，再倒推可重现这副牌的洗牌输入。
export function fixture(
  hands: number[][] = [],
  fixed: Record<number, number> = {},
  extra: Partial<StandardInput> = {},
) {
  const wall: number[] = Array(136).fill(-1);
  const pool = createWall(136);
  function place(index: number, face: number) {
    const i = pool.findIndex((tile) => faceOf(tile) === face);
    if (i < 0 || wall[index] !== -1) throw new Error("夹具重复或超出四张");
    wall[index] = pool.splice(i, 1)[0] as number;
  }
  hands.forEach((hand, s) => {
    hand.forEach((face, i) => {
      place(i < 12 ? Math.floor(i / 4) * 16 + s * 4 + (i % 4) : i === 12 ? 48 + s : 52, face);
    });
  });
  for (const [key, f] of Object.entries(fixed)) place(Number(key), f);
  const order = wall.map((t) => (t < 0 ? (pool.shift() as number) : t));
  const raw = createWall(136);
  const tape = [0];
  for (let i = 135; i > 0; i--) {
    const j = raw.indexOf(order[i] as number);
    if (j < 0 || j > i) throw new Error("无效洗牌");
    tape.push(j);
    raw[j] = raw[i] as number;
  }
  const step = engine.init(
    { gameId: "试桌", mode: "coins", timing: "standard", ruleVersion: standardVersion, ...extra },
    { now: 0, random: () => tape.shift() as number },
  );
  expectWall(step.state, order);
  return step.state;
}
function expectWall(s: StandardState, order: number[]) {
  if (s.log.seed.wall.some((v, i) => v !== order[i])) throw new Error("排列不一致");
}
export function clock(now: number, leaving: Seat[] = []) {
  return {
    now,
    leaving,
    random: (): number => {
      throw new Error("重抽");
    },
  };
}
export function send(
  s: StandardState,
  seat: Seat,
  action: StandardAction,
  now = s.now + 1,
  leaving: Seat[] = [],
) {
  return engine.reduce(
    s,
    {
      gameId: s.table.input.gameId,
      seat,
      action,
      actionId: String(s.version),
      expectedVersion: s.table.generation,
    },
    clock(now, leaving),
  );
}
export function play(
  s: StandardState,
  seat: Seat,
  action: StandardAction,
  now = s.now + 1,
  leaving: Seat[] = [],
) {
  const next = send(s, seat, action, now, leaving);
  if (!next) throw new Error("合法操作被拒绝");
  return next.state;
}
export function tick(s: StandardState, leaving: Seat[] = []) {
  const timer = engine.timer(s);
  if (!timer) throw new Error("缺少计时器");
  const step = engine.timeout(s, timer, clock(timer.deadline, leaving));
  if (!step) throw new Error("计时失败");
  return step.state;
}
export function respond(
  s: StandardState,
  seat: Seat,
  kind: "win" | "pass" | "pong" | "chi" | "openKong",
  now = s.now + 1,
  leaving: Seat[] = [],
) {
  const choice = engine
    .project(s, seat)
    .mine?.actions.find((a) => a.kind === "respond" && a.choice.kind === kind);
  if (!choice) throw new Error(`缺少选项 ${kind}`);
  return play(s, seat, choice, now, leaving);
}
export function discard(s: StandardState, seat: Seat, face: number) {
  const tile = s.table.hands[seat].concealed.find((t) => faceOf(t) === face);
  if (tile === undefined) throw new Error("缺少弃牌");
  return play(s, seat, { kind: "discard", tile });
}
export function restore(s: StandardState) {
  return engine.restore(JSON.parse(JSON.stringify(engine.snapshot(s))));
}
export const B = [3, 4, 9, 10, 11, 12, 13, 14, 23, 24, 25, 26, 26];
export const C = [0, 0, 1, 1, 1, 3, 4, 4, 5, 6, 6, 7, 8];
export function double(mode: "coins" | "free" = "coins") {
  return discard(fixture([[2], B, C, [2, 2]], {}, { mode }), 0, 2);
}

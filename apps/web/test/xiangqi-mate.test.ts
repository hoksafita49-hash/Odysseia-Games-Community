import {
  projectXiangqiFrame,
  reduceXiangqiAct,
  type Seat,
  type State,
  xiangqi,
} from "@odysseia/xiangqi";
import { expect, it } from "vitest";
import type { FreeRoom } from "../src/free-room.js";
import { readXiangqiMate } from "../src/xiangqi-mate.js";

const gameId = "初盘实走";
const roomId = "免费双席";
const epoch = 2;
const red = 1;
const black = 0;
const redLine = "b2e2 a9a8 e2e6 a8a9 e6e7 a9a8 h2h5 a8a9 h5e5";
const blackLine = "a0a1 b7e7 i0i1 e7e3 i1i0 e3e2 i0i1 h7h4 i1i0 h4e4";
// 黑方先把士调到 f7，同样的后炮入线，黑将仍能从 d9 逃出。
const escapes = "b2e2 d9e8 h2h5 e8f7 e2e6 a9a8 e6e7 a8a9 h5e5";
const context = (now: number) => ({ now, random: () => red });

function replay(moves: string, start?: State) {
  let state =
    start ?? xiangqi.init({ gameId, clock: "standard", ruleVersion: "X1" }, context(0)).state;
  let before = state;
  for (const move of moves.split(" ")) {
    before = state;
    const seat = state.turn === "red" ? red : black;
    const step = reduceXiangqiAct(
      state,
      { mode: "free", game: "x1", roomId, seat },
      {
        type: "act",
        roomId,
        gameId,
        expectedVersion: state.version,
        actionId: String(state.version),
        action: { type: "move", from: move.slice(0, 2), to: move.slice(2) },
      },
      context(state.version * 1000),
    );
    if (!step) throw new Error("初盘棋谱存在未受理的着法");
    state = step.state;
  }
  return { before, state };
}

function project(s: State, seat: Seat | null) {
  const f = projectXiangqiFrame(s, { game: "x1", gameId, seat, epoch }, s.opened);
  if (!f) throw new Error("缺少合法投影");
  return f;
}

// 仅补测试房间外壳。终局信息来自公开引擎投影，不能用内部结算对象代替。
function pair(before: State, state: State, self: Seat) {
  const common = {
    epoch,
    mode: "free",
    game: "x1",
    roomId,
    gameId,
    host: 0,
    self,
    timing: "标准",
    members: ([black, red] as const).map((seat) => ({
      seat,
      displayName: "合成棋手",
      online: true,
      ready: false,
      reconnectUntil: null,
    })),
  } as const;
  const playing = {
    ...common,
    version: 20,
    readyEpoch: 3,
    phase: "playing",
    stateVersion: before.version,
    frame: project(before, self),
  } satisfies FreeRoom;
  const xiangqiResult = project(state, null).view.result;
  const finished = {
    ...common,
    version: 21,
    readyEpoch: 4,
    phase: "finished" as const,
    summary: xiangqiResult?.winner === self ? "本局获胜" : "本局落败",
    xiangqiResult,
  };
  return { playing, finished };
}

it("红黑从初盘实走重炮杀，终局层只用公开证据，双席视角和恢复一致", () => {
  for (const [line, winner, from, to, screen, king, ply] of [
    [redLine, red, "h5", "e5", "e7", "e9", 9],
    [blackLine, black, "h4", "e4", "e2", "e0", 10],
  ] as const) {
    const { before, state } = replay(line);
    const result = {
      winner,
      reason: "checkmate",
      mate: { kind: "x.double_cannon", from, to, screen, king, ply },
    };
    expect(xiangqi.finish(state)).toMatchObject({ winner, reason: "checkmate", plies: ply });
    expect(project(state, null).view.result).toStrictEqual(result);
    const restored = xiangqi.restore(xiangqi.snapshot(state));
    for (const seat of [red, black] as const) {
      expect(project(restored, seat).view.result).toStrictEqual(result);
      const { playing, finished } = pair(before, state, seat);
      expect(readXiangqiMate(playing, finished)).toStrictEqual({
        from,
        to,
        screen,
        king,
        ply,
        side: winner === red ? "red" : "black",
        won: winner === seat,
      });
      expect(readXiangqiMate(undefined, finished)).toBeNull();
      expect(readXiangqiMate(finished, finished)).toBeNull();
    }
  }
});

it("同形重炮只将军时有应手，普通将军、离席认输和其他将死不冒报", () => {
  const { before, state } = replay(escapes);
  const check = project(state, black).view;
  expect(check.check).toBe(true);
  expect(check.legal).toStrictEqual([{ from: "e9", to: "d9" }]);
  expect(check.result).toBeNull();
  const { playing } = pair(before, state, black);
  expect(
    readXiangqiMate(playing, { ...playing, version: 21, frame: project(state, black) }),
  ).toBeNull();
  const resigned = xiangqi.leave(state, [black], context(10000));
  if (!resigned) throw new Error("离席未受理");
  expect(
    projectXiangqiFrame(resigned.state, { game: "x1", gameId, seat: null, epoch }, 10000)?.view
      .result,
  ).toStrictEqual({ reason: "resign", winner: red });
  const other = replay(
    "g3g4 c6c5 h0g2 c5c4 g2f4 a9a8 f4d5 a8a9 d5f6 a9a8 b0c2 a8a9 c2e1 a9a8 e1d3 a8a9 d3c5 g6g5 c5d7",
  );
  expect(project(other.state, null).view.result).toStrictEqual({
    reason: "checkmate",
    winner: red,
  });
});

it("旧帧、缺证据、矛盾受众、错误终因和待核都不触发", () => {
  const { before, state } = replay(redLine);
  const { playing, finished } = pair(before, state, red);
  const result = finished.xiangqiResult;
  if (!result?.mate) throw new Error("重炮证据缺失");
  const { mate } = result;
  for (const change of [
    { version: playing.version + 2 },
    { epoch: epoch + 1 },
    { self: black as Seat },
    { gameId: "下一局" },
    { roomId: "另一桌" },
    { xiangqiResult: null },
    { xiangqiResult: { reason: "checkmate", winner: red } },
    { xiangqiResult: { ...result, reason: "timeout" } },
    { xiangqiResult: { ...result, reason: "stalemate" } },
    { xiangqiResult: { ...result, winner: black } },
    ...[{ kind: "x.mate" }, { ply: 10 }, { screen: "e6" }, { to: "e8" }, { king: "e0" }].map(
      (diff) => ({ xiangqiResult: { ...result, mate: { ...mate, ...diff } } }),
    ),
  ])
    expect(readXiangqiMate(playing, { ...finished, ...change })).toBeNull();
  const frame = playing.frame;
  const noMove = { ...frame, view: { ...frame.view, legal: [] } };
  expect(readXiangqiMate({ ...playing, frame: noMove }, finished)).toBeNull();
  const view = { ...frame.view, ruling: { type: "review" as const } };
  expect(readXiangqiMate({ ...playing, frame: { ...frame, view } }, finished)).toBeNull();
});

// 由初盘分别走到宫角，末着跳马将军，另一马封住进宫的一步。
const horses = [
  {
    line: "g3g4 d9e8 h0g2 e9d9 g2f4 e6e5 f4e6 g6g5 e6g5 e5e4 g5f7 e4e3 b0c2 e3d3 c2e3 e8d7 e3d5 b9a7 d5c7",
    winner: red,
    from: "d5",
    to: "c7",
    guard: "f7",
    exit: "d8",
    king: "d9",
    ply: 19,
    reply: { from: "b9", to: "c7" },
    wait: "b9a7",
    instead: "i6i5",
  },
  {
    line: "i3i4 c6c5 f0e1 b9c7 e0f0 c7d5 e3e4 d5e3 c3c4 e3c4 e4e5 c4d2 e5e6 h9g7 e6f6 g7e6 e1f2 e6f4 h0i2 f4g2",
    winner: black,
    from: "f4",
    to: "g2",
    guard: "d2",
    exit: "f1",
    king: "f0",
    ply: 20,
    reply: { from: "h0", to: "g2" },
    wait: "h0i2",
    instead: "a3a4",
  },
] as const;

it("双马饮泉只投影将军马、封路马和宫门，恢复后双席证据一致", () => {
  for (const { line, winner, from, to, guard, exit, king, ply } of horses) {
    const { before, state } = replay(line);
    const mate = { kind: "x.horses", from, to, guard, exit, king, ply };
    const result = { reason: "checkmate", winner, mate };
    expect(project(state, null).view.result).toStrictEqual(result);
    const restored = xiangqi.restore(xiangqi.snapshot(state));
    for (const seat of [red, black] as const) {
      expect(project(restored, seat).view.result).toStrictEqual(result);
      const { playing, finished } = pair(before, state, seat);
      expect(readXiangqiMate(playing, finished)).toStrictEqual({
        from,
        to,
        guard,
        exit,
        king,
        ply,
        side: winner === red ? "red" : "black",
        won: seat === winner,
      });
      for (const diff of [
        { guard: from },
        { exit: king },
        { guard: exit },
        { kind: "x.double_cannon" },
      ]) {
        const xiangqiResult = { ...result, mate: { ...mate, ...diff } };
        const invalid = { ...finished, xiangqiResult };
        expect(readXiangqiMate(playing, invalid)).toBeNull();
      }
      expect(readXiangqiMate(null, finished)).toBeNull();
      expect(readXiangqiMate(finished, finished)).toBeNull();
    }
  }
});

it("保留守方原位马，同一末着和封路阵形仍可回吃，普通将军不播", () => {
  for (const { line, winner, wait, instead, reply } of horses) {
    const { before, state } = replay(line.replace(wait, instead));
    const defender = winner === red ? black : red;
    expect(project(state, defender).view).toMatchObject({
      check: true,
      result: null,
      legal: [reply],
    });
    expect(xiangqi.finish(state)).toBeNull();
    const { playing } = pair(before, state, defender);
    const next = { ...playing, version: playing.version + 1, frame: project(state, defender) };
    expect(readXiangqiMate(playing, next)).toBeNull();
  }
});

it("同样双马将死但仕挡中路，缺少将帅遥控证据时保留普通终局", () => {
  const { state } = replay(horses[0].line.replace("b9a7 d5c7", "b9a7 d0e1 i6i5 d5c7"));
  expect(project(state, null).view.result).toStrictEqual({ winner: red, reason: "checkmate" });
});

// 同一末着，守方上一步出车即可保留垫车解将。坐标均为红方在下的绝对位置。
const redScreen =
  "b2b9 e6e5 b9d9 e5e4 h2h9 e4e3 h9f9 a6a5 d9d5 i6i5 g3g4 a5a4 h0g2 i5i4 g2f4 a4a3 f4g6 i4i3 g6e7 c6c5 f9f5 c5c4 f5e5";
const blackScreen =
  "a0a2 h7h0 e3e4 h0f0 e4e5 b7b0 e5e6 b0d0 i3i4 f0f4 a3a4 c6c5 i4i5 b9c7 a4a5 c7d5 i5i6 d5c3 a5a6 c3e2 g3g4 d0d4 g4g5 d4e4";

it("双方实走马后炮，末着炮、唯一马架和两侧空门只在将死投影公开", () => {
  for (const [line, winner, from, to, screen, king, gates, ply] of [
    [redScreen, red, "f5", "e5", "e7", "e9", ["d9", "f9"], 23],
    [blackScreen, black, "d4", "e4", "e2", "e0", ["d0", "f0"], 24],
  ] as const) {
    const { before, state } = replay(line);
    const mate = { kind: "x.horse_screen", from, to, screen, king, gates, ply };
    const result = { reason: "checkmate", winner, mate };
    expect(project(before, null).view.result).toBeNull();
    expect(project(state, null).view.result).toStrictEqual(result);
    const restored = xiangqi.restore(xiangqi.snapshot(state));
    for (const seat of [red, black] as const) {
      expect(project(restored, seat).view.result).toStrictEqual(result);
      const { playing, finished } = pair(before, state, seat);
      expect(readXiangqiMate(playing, finished)).toStrictEqual({
        from,
        to,
        screen,
        king,
        gates,
        ply,
        side: winner === red ? "red" : "black",
        won: seat === winner,
      });
      for (const diff of [
        { kind: "x.double_cannon" },
        { screen: to },
        { gates: [gates[0]] },
        { gates: [gates[0], gates[0]] },
        { gates: [king, gates[1]] },
      ]) {
        const invalid = { ...finished, xiangqiResult: { ...result, mate: { ...mate, ...diff } } };
        expect(readXiangqiMate(playing, invalid)).toBeNull();
      }
      expect(readXiangqiMate(null, finished)).toBeNull();
      expect(readXiangqiMate(finished, finished)).toBeNull();
    }
  }
});

it("炮借马将军仍能垫车，双方均不报马后炮", () => {
  for (const [line, defender, from, to] of [
    [redScreen.replace("c5c4", "a9a8"), black, "a8", "e8"],
    [blackScreen.replace("g4g5", "i0i1"), red, "i1", "e1"],
  ] as const) {
    const { before, state } = replay(line);
    expect(project(state, defender).view).toMatchObject({
      check: true,
      result: null,
      legal: [{ from, to }],
    });
    expect(xiangqi.finish(state)).toBeNull();
    for (const seat of [red, black] as const) {
      const { playing } = pair(before, state, seat);
      const next = { ...playing, version: playing.version + 1, frame: project(state, seat) };
      expect(readXiangqiMate(playing, next)).toBeNull();
    }
  }
});

it("另炮借 d7 黑炮封住 d9，双门不再全靠马控制，将死保留原结果", () => {
  const { state } = replay(redScreen.replace("c5c4", "b7d7"));
  expect(project(state, null).view.result).toStrictEqual({ winner: red, reason: "checkmate" });
});

// 先使车横封宫心，再从另一翼进马。两份棋谱的马、车都按绝对坐标记录。
const redStable =
  "c3c4 h7h5 b0c2 a6a5 c2d4 a5a4 d4f5 i6i5 f5h6 i5i4 b2b3 c6c5 a0a2 c5c4 a2d2 e6e5 d2d8 e5e4 d8a8 g6g5 h6g8";
const blackStable =
  "h2h3 g6g5 b2b4 h9g7 i3i4 g7f5 i4i5 f5d4 a3a4 d4b3 a4a5 h7h6 g3g4 i9i7 g4g5 i7f7 e3e4 f7f1 e4e5 f1i1 c3c4 b3c1";

it("红黑实走卧槽马，双方及公开终局只带末着、将帅、封路车和宫心", () => {
  for (const [line, winner, from, to, king, rook, exit, ply] of [
    [redStable, red, "h6", "g8", "e9", "a8", "e8", 21],
    [blackStable, black, "b3", "c1", "e0", "i1", "e1", 22],
  ] as const) {
    const { before, state } = replay(line);
    const mate = { kind: "x.stable", from, to, king, rook, exit, ply };
    const result = { reason: "checkmate", winner, mate };
    expect(project(before, null).view.result).toBeNull();
    expect(project(state, null).view.result).toStrictEqual(result);
    const restored = xiangqi.restore(xiangqi.snapshot(state));
    for (const seat of [red, black] as const) {
      expect(project(restored, seat).view.result).toStrictEqual(result);
      const { playing, finished } = pair(before, state, seat);
      expect(readXiangqiMate(playing, finished)).toStrictEqual({
        from,
        to,
        king,
        rook,
        exit,
        ply,
        side: winner === red ? "red" : "black",
        won: winner === seat,
      });
      for (const diff of [
        { kind: "x.horses" },
        { rook: undefined },
        { rook: from },
        { rook: winner === red ? "i0" : "a9" },
        { exit: to },
        { exit: king },
      ]) {
        const invalid = { ...finished, xiangqiResult: { ...result, mate: { ...mate, ...diff } } };
        expect(readXiangqiMate(playing, invalid)).toBeNull();
      }
      expect(readXiangqiMate(null, finished)).toBeNull();
      expect(readXiangqiMate(finished, finished)).toBeNull();
    }
  }
});

it("同一末着马将军，车移开后宫心是唯一应着，不播卧槽马", () => {
  for (const [line, defender, from, to] of [
    [redStable.replace("d8a8", "d8d7"), black, "e9", "e8"],
    [blackStable.replace("f1i1", "f1f2"), red, "e0", "e1"],
  ] as const) {
    const { before, state } = replay(line);
    const view = project(state, defender).view;
    expect(view.check).toBe(true);
    expect(view.legal).toStrictEqual([{ from, to }]);
    expect(view.result).toBeNull();
    expect(xiangqi.finish(state)).toBeNull();
    for (const seat of [red, black] as const) {
      const { playing } = pair(before, state, seat);
      const next = { ...playing, version: playing.version + 1, frame: project(state, seat) };
      expect(readXiangqiMate(playing, next)).toBeNull();
    }
  }
});

it("兵卒也能独立封住宫心，车马同形将死仍保留普通终局", () => {
  for (const [line, winner] of [
    [redStable.replace("h6g8", "e3e4 g5g4 e4e5 g4g3 e5e6 g3g2 e6e7 g2g1 h6g8"), red],
    [blackStable.replace("b3c1", "e6e5 c4c5 e5e4 c5c6 e4e3 c6c7 e3e2 c7c8 b3c1"), black],
  ] as const) {
    const { before, state } = replay(line);
    expect(project(state, null).view.result).toStrictEqual({ winner, reason: "checkmate" });
    for (const seat of [red, black] as const) {
      const { playing, finished } = pair(before, state, seat);
      expect(readXiangqiMate(playing, finished)).toBeNull();
    }
  }
});

// 底线侧士作炮架，宫心士堵住撤架路线，另一侧由守方自己的车占住。
const redSmother = "a3a4 c9e7 a4a5 e7c5 i3i4 g9i7 i4i5 h9g7 b2b6 f9e8 h0g2 i9f9 g3g4 a9a8 b6b9";
const blackSmother =
  "e3e4 i6i5 g0e2 i5i4 e2g4 a6a5 c0a2 a5a4 b0c2 h7h3 d0e1 b9c7 a0d0 c6c5 i0i1 h3h0";

it("红黑实走闷宫杀，终局仅投影末着、将帅和守方三枚堵门子", () => {
  for (const [line, winner, from, to, king, screen, center, blocker, ply] of [
    [redSmother, red, "b6", "b9", "e9", "d9", "e8", "f9", 15],
    [blackSmother, black, "h3", "h0", "e0", "f0", "e1", "d0", 16],
  ] as const) {
    const { before, state } = replay(line);
    const mate = { kind: "x.smother", from, to, king, screen, center, blocker, ply };
    const result = { winner, reason: "checkmate", mate };
    expect(project(before, null).view.result).toBeNull();
    expect(project(state, null).view.result).toStrictEqual(result);
    const restored = xiangqi.restore(xiangqi.snapshot(state));
    for (const seat of [red, black] as const) {
      expect(project(restored, seat).view.result).toStrictEqual(result);
      const { playing, finished } = pair(before, state, seat);
      expect(readXiangqiMate(playing, finished)).toStrictEqual({
        from,
        to,
        king,
        screen,
        center,
        blocker,
        ply,
        side: winner === red ? "red" : "black",
        won: winner === seat,
      });
      for (const diff of [
        { kind: "x.double_cannon" },
        { screen: center, center: screen },
        { center: undefined },
        { blocker: screen },
        { blocker: winner === red ? "a8" : "i1" },
        { to: winner === red ? "b8" : "h1" },
      ]) {
        const invalid = { ...finished, xiangqiResult: { ...result, mate: { ...mate, ...diff } } };
        expect(readXiangqiMate(playing, invalid)).toBeNull();
      }
      expect(readXiangqiMate(null, finished)).toBeNull();
      expect(readXiangqiMate(finished, finished)).toBeNull();
    }
  }
});

it("闷宫同形但能吃炮或垫象，双方只报普通将军且唯一应着可走", () => {
  for (const [line, defender, from, to] of [
    [redSmother.replace("a9a8", "e6e5"), black, "a9", "b9"],
    [blackSmother.replace("i0i1", "e4e5"), red, "i0", "h0"],
    [redSmother.replace("e7c5", "h7h5"), black, "e7", "c9"],
    [blackSmother.replace("e2g4", "b2b4"), red, "e2", "g0"],
  ] as const) {
    const { before, state } = replay(line);
    const view = project(state, defender).view;
    expect(view.check).toBe(true);
    expect(view.legal).toStrictEqual([{ from, to }]);
    expect(view.result).toBeNull();
    expect(xiangqi.finish(state)).toBeNull();
    for (const seat of [red, black] as const) {
      const { playing } = pair(before, state, seat);
      const next = { ...playing, version: playing.version + 1, frame: project(state, seat) };
      expect(readXiangqiMate(playing, next)).toBeNull();
    }
    const reply = replay(`${line} ${from}${to}`).state;
    expect(project(reply, null).view).toMatchObject({ check: false, result: null });
  }
});

it("闷宫缺少侧车或另有攻车封住宫心，已将死也不命名", () => {
  for (const [line, winner] of [
    [redSmother.replace("i9f9", "e6e5"), red],
    [blackSmother.replace("a0d0", "e4e5"), black],
    [redSmother.replace("b6b9", "a0a2 e6e5 a2d2 e5e4 d2d8 g6g5 b6b9"), red],
    [blackSmother.replace("h3h0", "i9i7 e4e5 i7f7 e5e6 f7f1 c3c4 h3h0"), black],
  ] as const) {
    const { before, state } = replay(line);
    expect(project(state, null).view.result).toStrictEqual({ winner, reason: "checkmate" });
    for (const seat of [red, black] as const) {
      const { playing, finished } = pair(before, state, seat);
      expect(readXiangqiMate(playing, finished)).toBeNull();
    }
  }
});

// 红方在下的绝对坐标。两局先用炮除去侧士，再移将帅到该路、横车封宫心。
const redCorner =
  "b2b9 g6g5 b9d9 g5g4 d9d5 i6i5 d5h5 i5i4 d0e1 a6a5 e0d0 a5a4 c3c4 c6c5 b0c2 c5c4 c2d4 e6e5 d4f3 a4a3 f3g5 i4i3 a0a2 c4c3 a2d2 e5e4 d2d8 e4e3 d8b8 i3i2 g5f7";
const blackCorner =
  "b2b3 h7h0 c3c4 h0f0 c4c5 f0f4 a3a4 f4b4 a4a5 f9e8 i3i4 e9f9 i4i5 g6g5 g3g4 h9g7 g4g5 g7f5 e3e4 f5d6 i5i6 d6c4 a5a6 i9i7 g5g6 i7f7 e4e5 f7f1 e5e6 f1h1 a6a7 c4d2";

const revealCorner = redCorner.replace("g5f7", "g5e6 i2i1 e6d8 i1i0 d8f7");

// 三份独立棋谱分别从初盘实走、复核双席及恢复，单例沿用默认时限。
for (const [line, winner, from, to, king, rook, exit, general, gate, ply] of [
  [redCorner, red, "g5", "f7", "e9", "b8", "e8", "d0", "d9", 31],
  [blackCorner, black, "c4", "d2", "e0", "h1", "e1", "f9", "f0", 32],
  [revealCorner, red, "d8", "f7", "e9", "b8", "e8", "d0", "d9", 35],
] as const) {
  it(`挂角马实走将死，第 ${ply} 手 ${from} 至 ${to}，从上帧复核车线和照面线`, () => {
    const { before, state } = replay(line);
    const points = { from, to, king, rook, exit, general, gate, ply };
    const mate = { kind: "x.corner", ...points };
    const result = { winner, reason: "checkmate", mate };
    expect(project(before, null).view.result).toBeNull();
    expect(project(state, null).view.result).toStrictEqual(result);
    const restored = xiangqi.restore(xiangqi.snapshot(state));
    for (const seat of [red, black] as const) {
      expect(project(restored, seat).view.result).toStrictEqual(result);
      const { playing, finished } = pair(before, state, seat);
      expect(readXiangqiMate(playing, finished)).toStrictEqual({
        ...points,
        advisor: winner === red ? "f9" : "d0",
        side: winner === red ? "red" : "black",
        won: winner === seat,
      });
      for (const diff of [
        { kind: "x.stable" },
        { kind: "x.horses" },
        { rook: from },
        { general: undefined },
        { general: king },
        { gate: exit },
        { gate: winner === red ? "f9" : "d0" },
      ]) {
        const invalid = { ...finished, xiangqiResult: { ...result, mate: { ...mate, ...diff } } };
        expect(readXiangqiMate(playing, invalid)).toBeNull();
      }
      expect(readXiangqiMate(null, finished)).toBeNull();
      expect(readXiangqiMate(finished, finished)).toBeNull();
    }
  });
}

it("挂角马将军后宫心或侧门能走，仅有的一着确能解将，双席不播", () => {
  for (const [line, defender, from, to] of [
    [redCorner.replace("d8b8", "d8d6"), black, "e9", "e8"],
    [blackCorner.replace("f1h1", "f1f3"), red, "e0", "e1"],
    [redCorner.replace("i3i2", "b7d7"), black, "e9", "d9"],
    [blackCorner.replace("a6a7", "h2f2"), red, "e0", "f0"],
  ] as const) {
    const { before, state } = replay(line);
    const view = project(state, defender).view;
    expect(view.check).toBe(true);
    expect(view.legal).toStrictEqual([{ from, to }]);
    expect(xiangqi.finish(state)).toBeNull();
    for (const seat of [red, black] as const) {
      const { playing } = pair(before, state, seat);
      const next = { ...playing, version: playing.version + 1, frame: project(state, seat) };
      expect(readXiangqiMate(playing, next)).toBeNull();
    }
    const reply = replay(from + to, state).state;
    expect(project(reply, null).view).toMatchObject({ check: false, result: null });
  }
});

it("挂角马将死但车独封两门或另有马封侧门，保留普通终局", () => {
  for (const [line, winner] of [
    [redCorner.replace("d8b8", "h0g2"), red],
    [blackCorner.replace("f1h1", "b9c7"), black],
    // 车线与照面线均畅通，但 e7 另一匹马也能封 d9，不能归为单靠帅封侧门。
    [redCorner.replace("g5f7", "g3g4 b7b6 h0g2 a3a2 g2f4 a2a1 f4d5 a1a0 d5e7 i2i1 g5f7"), red],
  ] as const) {
    const { state } = replay(line);
    expect(project(state, null).view.result).toStrictEqual({ winner, reason: "checkmate" });
  }
});

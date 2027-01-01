// 同一份免费房间实现，内存存储。用正常落子验证双席实际收到的终局字段。
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import * as engine from "@odysseia/xiangqi";
import { freePlan } from "../free-v2-01/free-private.mjs";
import { harness } from "../free-v2-15/check-support.mjs";

const redHorses =
  "g3g4 d9e8 h0g2 e9d9 g2f4 e6e5 f4e6 g6g5 e6g5 e5e4 g5f7 e4e3 b0c2 e3d3 c2e3 e8d7 e3d5 b9a7 d5c7";
const blackHorses =
  "i3i4 c6c5 f0e1 b9c7 e0f0 c7d5 e3e4 d5e3 c3c4 e3c4 e4e5 c4d2 e5e6 h9g7 e6f6 g7e6 e1f2 e6f4 h0i2 f4g2";

const redScreen =
  "b2b9 e6e5 b9d9 e5e4 h2h9 e4e3 h9f9 a6a5 d9d5 i6i5 g3g4 a5a4 h0g2 i5i4 g2f4 a4a3 f4g6 i4i3 g6e7 c6c5 f9f5 c5c4 f5e5";
const blackScreen =
  "a0a2 h7h0 e3e4 h0f0 e4e5 b7b0 e5e6 b0d0 i3i4 f0f4 a3a4 c6c5 i4i5 b9c7 a4a5 c7d5 i5i6 d5c3 a5a6 c3e2 g3g4 d0d4 g4g5 d4e4";

const redStable =
  "c3c4 h7h5 b0c2 a6a5 c2d4 a5a4 d4f5 i6i5 f5h6 i5i4 b2b3 c6c5 a0a2 c5c4 a2d2 e6e5 d2d8 e5e4 d8a8 g6g5 h6g8";
const blackStable =
  "h2h3 g6g5 b2b4 h9g7 i3i4 g7f5 i4i5 f5d4 a3a4 d4b3 a4a5 h7h6 g3g4 i9i7 g4g5 i7f7 e3e4 f7f1 e4e5 f1i1 c3c4 b3c1";

const redSmother = "a3a4 c9e7 a4a5 e7c5 i3i4 g9i7 i4i5 h9g7 b2b6 f9e8 h0g2 i9f9 g3g4 a9a8 b6b9";
const blackSmother =
  "e3e4 i6i5 g0e2 i5i4 e2g4 a6a5 c0a2 a5a4 b0c2 h7h3 d0e1 b9c7 a0d0 c6c5 i0i1 h3h0";

const redCorner =
  "b2b9 g6g5 b9d9 g5g4 d9d5 i6i5 d5h5 i5i4 d0e1 a6a5 e0d0 a5a4 c3c4 c6c5 b0c2 c5c4 c2d4 e6e5 d4f3 a4a3 f3g5 i4i3 a0a2 c4c3 a2d2 e5e4 d2d8 e4e3 d8b8 i3i2 g5f7";
const blackCorner =
  "b2b3 h7h0 c3c4 h0f0 c4c5 f0f4 a3a4 f4b4 a4a5 f9e8 i3i4 e9f9 i4i5 g6g5 g3g4 h9g7 g4g5 g7f5 e3e4 f5d6 i5i6 d6c4 a5a6 i9i7 g5g6 i7f7 e4e5 f7f1 e5e6 f1h1 a6a7 c4d2";

for (const [label, line, winner, mate, reply] of [
  [
    "红方挂角马",
    redCorner,
    0,
    {
      kind: "x.corner",
      from: "g5",
      to: "f7",
      king: "e9",
      rook: "b8",
      exit: "e8",
      general: "d0",
      gate: "d9",
    },
  ],
  [
    "黑方挂角马",
    blackCorner,
    1,
    {
      kind: "x.corner",
      from: "c4",
      to: "d2",
      king: "e0",
      rook: "h1",
      exit: "e1",
      general: "f9",
      gate: "f0",
    },
  ],
  [
    "红方挂角马将军，黑将可进宫心",
    redCorner.replace("d8b8", "d8d6"),
    null,
    null,
    { from: "e9", to: "e8" },
  ],
  [
    "黑方挂角马将军，红帅可进宫心",
    blackCorner.replace("f1h1", "f1f3"),
    null,
    null,
    { from: "e0", to: "e1" },
  ],
  [
    "黑炮挡住照面线，挂角马将军可走侧门",
    redCorner.replace("i3i2", "b7d7"),
    null,
    null,
    { from: "e9", to: "d9" },
  ],
  [
    "红炮挡住照面线，挂角马将军可走侧门",
    blackCorner.replace("a6a7", "h2f2"),
    null,
    null,
    { from: "e0", to: "f0" },
  ],
  ["红车独封两门，将死不报挂角马", redCorner.replace("d8b8", "h0g2"), 0, null],
  ["黑车独封两门，将死不报挂角马", blackCorner.replace("f1h1", "b9c7"), 1, null],
  [
    "红方另一匹马也能封侧门，将死不报挂角马",
    redCorner.replace("g5f7", "g3g4 b7b6 h0g2 a3a2 g2f4 a2a1 f4d5 a1a0 d5e7 i2i1 g5f7"),
    0,
    null,
  ],
  [
    "红方闷宫杀",
    redSmother,
    0,
    {
      kind: "x.smother",
      from: "b6",
      to: "b9",
      king: "e9",
      screen: "d9",
      center: "e8",
      blocker: "f9",
    },
  ],
  [
    "黑方闷宫杀",
    blackSmother,
    1,
    {
      kind: "x.smother",
      from: "h3",
      to: "h0",
      king: "e0",
      screen: "f0",
      center: "e1",
      blocker: "d0",
    },
  ],
  [
    "黑车可吃炮，普通将军",
    redSmother.replace("a9a8", "e6e5"),
    null,
    null,
    { from: "a9", to: "b9" },
  ],
  [
    "红车可吃炮，普通将军",
    blackSmother.replace("i0i1", "e4e5"),
    null,
    null,
    { from: "i0", to: "h0" },
  ],
  ["黑象可垫，普通将军", redSmother.replace("e7c5", "h7h5"), null, null, { from: "e7", to: "c9" }],
  [
    "红相可垫，普通将军",
    blackSmother.replace("e2g4", "b2b4"),
    null,
    null,
    { from: "e2", to: "g0" },
  ],
  ["黑车未堵门，将死不报闷宫杀", redSmother.replace("i9f9", "e6e5"), 0, null],
  ["红车未堵门，将死不报闷宫杀", blackSmother.replace("a0d0", "e4e5"), 1, null],
  [
    "红车另封宫心，将死不报闷宫杀",
    redSmother.replace("b6b9", "a0a2 e6e5 a2d2 e5e4 d2d8 g6g5 b6b9"),
    0,
    null,
  ],
  [
    "黑车另封宫心，将死不报闷宫杀",
    blackSmother.replace("h3h0", "i9i7 e4e5 i7f7 e5e6 f7f1 c3c4 h3h0"),
    1,
    null,
  ],
  [
    "红方卧槽马",
    redStable,
    0,
    { kind: "x.stable", from: "h6", to: "g8", king: "e9", rook: "a8", exit: "e8" },
  ],
  [
    "黑方卧槽马",
    blackStable,
    1,
    { kind: "x.stable", from: "b3", to: "c1", king: "e0", rook: "i1", exit: "e1" },
  ],
  [
    "红车移开，黑将可进宫心",
    redStable.replace("d8a8", "d8d7"),
    null,
    null,
    { from: "e9", to: "e8" },
  ],
  [
    "黑车移开，红帅可进宫心",
    blackStable.replace("f1i1", "f1f2"),
    null,
    null,
    { from: "e0", to: "e1" },
  ],
  [
    "红兵可独立封门，将死不报卧槽马",
    redStable.replace("h6g8", "e3e4 g5g4 e4e5 g4g3 e5e6 g3g2 e6e7 g2g1 h6g8"),
    0,
    null,
  ],
  [
    "黑卒可独立封门，将死不报卧槽马",
    blackStable.replace("b3c1", "e6e5 c4c5 e5e4 c5c6 e4e3 c6c7 e3e2 c7c8 b3c1"),
    1,
    null,
  ],
  [
    "红方马后炮",
    redScreen,
    0,
    { kind: "x.horse_screen", from: "f5", to: "e5", screen: "e7", king: "e9", gates: ["d9", "f9"] },
  ],
  [
    "黑方马后炮",
    blackScreen,
    1,
    { kind: "x.horse_screen", from: "d4", to: "e4", screen: "e2", king: "e0", gates: ["d0", "f0"] },
  ],
  [
    "黑车可垫，双方仅见将军",
    redScreen.replace("c5c4", "a9a8"),
    null,
    null,
    { from: "a8", to: "e8" },
  ],
  [
    "红车可垫，双方仅见将军",
    blackScreen.replace("g4g5", "i0i1"),
    null,
    null,
    { from: "i1", to: "e1" },
  ],
  ["另有炮封门，终局不报马后炮", redScreen.replace("c5c4", "b7d7"), 0, null],
  [
    "红方重炮杀",
    "b2e2 a9a8 e2e6 a8a9 e6e7 a9a8 h2h5 a8a9 h5e5",
    0,
    { kind: "x.double_cannon", from: "h5", to: "e5", screen: "e7", king: "e9" },
  ],
  [
    "黑方重炮杀",
    "a0a1 b7e7 i0i1 e7e3 i1i0 e3e2 i0i1 h7h4 i1i0 h4e4",
    1,
    { kind: "x.double_cannon", from: "h4", to: "e4", screen: "e2", king: "e0" },
  ],
  [
    "红方双马饮泉",
    redHorses,
    0,
    { kind: "x.horses", from: "d5", to: "c7", guard: "f7", exit: "d8", king: "d9" },
  ],
  [
    "黑方双马饮泉",
    blackHorses,
    1,
    { kind: "x.horses", from: "f4", to: "g2", guard: "d2", exit: "f1", king: "f0" },
  ],
  [
    "黑将可逃，普通将军",
    "b2e2 d9e8 h2h5 e8f7 e2e6 a9a8 e6e7 a8a9 h5e5",
    null,
    null,
    { from: "e9", to: "d9" },
  ],
  ["黑马可回吃，普通将军", redHorses.replace("b9a7", "i6i5"), null, null, { from: "b9", to: "c7" }],
  [
    "红马可回吃，普通将军",
    blackHorses.replace("h0i2", "a3a4"),
    null,
    null,
    { from: "h0", to: "g2" },
  ],
  ["仕挡中路，将死不冠名", redHorses.replace("b9a7 d5c7", "b9a7 d0e1 i6i5 d5c7"), 0, null],
]) {
  test(label, async () => {
    const plan = freePlan("x1");
    const h = harness(plan, engine);
    const start = engine.xiangqi.init(plan.input(randomUUID()), { now: 0, random: () => 0 });
    const r = h.seed(start.state, 0);
    const rooms = await h.open();
    for (const m of r.members) await rooms.presence(m.id, true);
    const moves = line.split(" ");
    for (const [i, move] of moves.entries()) {
      h.set((i + 1) * 100);
      const actor = r.members[i % 2];
      const turn = rooms.view(actor.id);
      assert.equal(turn.phase, "playing");
      assert.equal("xiangqiResult" in turn, false);
      const command = {
        type: "act",
        actionId: randomUUID(),
        roomId: r.id,
        gameId: r.gameId,
        expectedVersion: turn.stateVersion,
        action: { type: "move", from: move.slice(0, 2), to: move.slice(2) },
      };
      const submit = () => rooms.command(actor, command, () => true);
      const reply = await submit();
      assert.ok(reply.ok);
      assert.equal(reply.room.version, turn.version + 1);
      if (i === moves.length - 1) assert.deepEqual(await submit(), reply);
    }
    if (winner !== null) {
      const state = engine.xiangqi.restore(h.rows.get(r.id).snapshot.snapshot);
      assert.equal(engine.xiangqi.finish(state).reason, "checkmate");
    }
    const check = (service) => {
      for (const m of r.members) {
        const room = service.view(m.id);
        if (winner === null) {
          assert.equal(room.phase, "playing");
          assert.equal(room.frame.view.check, true);
          assert.equal(room.frame.view.result, null);
          if (m.seat === moves.length % 2) assert.deepEqual(room.frame.view.legal, [reply]);
          assert.equal("xiangqiResult" in room, false);
          continue;
        }
        assert.equal(room.phase, "finished");
        assert.equal(room.summary, m.seat === winner ? "本局获胜" : "本局落败");
        assert.equal("frame" in room, false);
        assert.equal("mahjongWin" in room, false);
        if (!mate) {
          assert.equal("xiangqiResult" in room, false);
          continue;
        }
        assert.deepEqual(room.xiangqiResult, {
          reason: "checkmate",
          winner,
          mate: { ...mate, ply: moves.length },
        });
      }
    };
    check(rooms);
    await rooms.pause();
    const restored = await h.open();
    check(restored);
    await restored.pause();
  });
}

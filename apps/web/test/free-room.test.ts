import { describe, expect, it } from "vitest";
import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import Club from "../src/Club.vue";
import {
  available,
  createFree,
  type FreeRoom,
  matchesRoom,
  type Offer,
  playFree,
  tables,
} from "../src/free-room.js";
import { freeRoomKey } from "../src/free-rooms.js";

const chess: FreeRoom = {
  mode: "free",
  epoch: 4,
  roomId: "r",
  gameId: "g",
  game: "x1",
  phase: "playing",
  stateVersion: 31,
  version: 4,
  readyEpoch: 2,
  timing: "测试时限",
  host: 0,
  self: 1,
  members: ([0, 1] as const).map((seat) => ({
    seat,
    displayName: "席位" + seat,
    online: true,
    ready: true,
    reconnectUntil: null,
  })),
  frame: {
    game: "x1",
    epoch: 4,
    view: {
      gameId: "g",
      busy: false,
      seconds: 20,
      seat: 1,
      viewerSeat: 1,
      red: 1,
      turn: "red",
      board: Array.from({ length: 90 }, () => null),
      line: [],
      check: false,
      result: null,
      clocks: { red: 20000, black: 20000 },
    },
  },
};

describe("大厅的免费私房接线", () => {
  it("四川血战已胡原席保留公开桌面，拒绝本人字段和后续动作", () => {
    const view = {
      gameId: "g",
      variant: "四川麻将" as const,
      viewerSeat: 1,
      version: 7,
      stage: "turn" as const,
      remaining: 15,
      actor: 0,
      seconds: 10,
      busy: false,
      counts: [14, 13, 13, 13],
      river: [],
      mine: null,
      offer: null,
      batches: [{ wins: [{ seat: 1 }, { seat: 2 }] }],
    };
    const r = {
      ...chess,
      phase: "playing",
      gameId: "g",
      game: "m2",
      stateVersion: 7,
      frame: { epoch: 4, game: "m2", view },
    } as const satisfies FreeRoom;
    expect(matchesRoom(r, 4)).toBe(true);
    expect(matchesRoom({ ...r, stateVersion: 8 }, 4)).toBe(false);
    expect(
      playFree(r, 4, {
        game: "m2",
        gameId: "g",
        expectedVersion: 7,
        action: { kind: "self" },
      }),
    ).toBeNull();
    for (const change of [{ batches: [] }, { mine: { hand: { concealed: [1] } } }]) {
      expect(matchesRoom({ ...r, frame: { ...r.frame, view: { ...view, ...change } } }, 4)).toBe(
        false,
      );
    }
  });

  it("首发大厅复用四桌入口，保留邀请，不混入回看", async () => {
    const app = createSSRApp(() =>
      h(Club, {
        user: { displayName: "测试席", avatarUrl: null },
        scene: { kind: "lobby" },
        muted: true,
        pending: false,
        offline: false,
        error: "",
      }),
    );
    app.provide(freeRoomKey, { available: ["M2"], open: async () => "declined" as const });
    const html = await renderToString(app);
    for (const name of ["斗地主", "中国象棋", "大众麻将", "四川麻将"])
      expect(html).toContain(name + "创建房间");
    expect(html).not.toContain("骗子酒馆");
    expect(html).not.toContain("炸弹猫");
    expect(html).not.toContain("本地预览");
    expect(html).toContain("加入房间");
  });

  it("四桌只接受当前通道实际提供的免费预设", () => {
    const games = ["d1", "x1", "m1", "m2"] as const;
    expect(games.map((g) => tables[g].size)).toEqual([3, 2, 4, 4]);
    for (const game of games) {
      const offer: Offer = { game, mode: "free", preset: "test", label: "测试" };
      expect(createFree([offer], offer)).toEqual({
        type: "create",
        mode: "free",
        actionId: expect.any(String),
        game,
        preset: "test",
      });
      expect(createFree([], offer)).toBeNull();
      expect(createFree([{ ...offer }], offer)).toBeNull();
      expect(available([offer], "other")).toEqual([]);
    }
  });

  it("象棋动作取房间版本，不转发身份、席位或公开投影", () => {
    const intent = { game: "x1", gameId: "g", action: { type: "resign" } } as const;
    expect(playFree(chess, 4, intent)).toEqual({
      type: "act",
      roomId: "r",
      gameId: "g",
      actionId: expect.any(String),
      expectedVersion: 31,
      action: intent.action,
    });
    expect(playFree(chess, 5, intent)).toBeNull();
    expect(playFree(chess, 4, { ...intent, gameId: "other" })).toBeNull();
    expect(matchesRoom({ ...chess, self: 0 }, 4)).toBe(false);
    expect(matchesRoom({ ...chess, members: [...chess.members, ...chess.members] }, 4)).toBe(false);
  });
});

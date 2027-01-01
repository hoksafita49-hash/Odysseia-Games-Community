import {
  fenghuoEngine as engine,
  type FenghuoAction,
  type FenghuoView,
  fenghuoVersion,
} from "@odysseia/fenghuo-sanguo";
import { expect, it } from "vitest";
import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import FreeRoomEntries from "../src/FreeRoomEntries.vue";
import FreeTableRoom from "../src/FreeTableRoom.vue";
import { useChoices } from "../src/fenghuo/choices.js";
import FenghuoCatalog from "../src/fenghuo/FenghuoCatalog.vue";
import FenghuoResult from "../src/fenghuo/FenghuoResult.vue";
import FenghuoTable from "../src/fenghuo/FenghuoTable.vue";
import { playerActions } from "../src/fenghuo/frame.js";
import {
  changeFree,
  createFree,
  type FreeRoom,
  fenghuoCatalogKey,
  fenghuoCoverKey,
  fenghuoOutcomeKey,
  fenghuoTableKey,
  matchesRoom,
  minimumPlayers,
  type Offer,
  playFree,
} from "../src/free-room.js";
import { lobbyGames } from "../src/free-rooms.js";

const offers = (["d1", "x1", "m1", "m2", "fuse", "fog", "fh5", "fh8"] as const).map(
  (game): Offer => ({ game, mode: "free", preset: "standard", label: "标准" }),
);
const ids = ["D1", "X1", "M1", "M2", "FUSE", "FOG", "FH5", "FH8"] as const;
const seats = [0, 1, 2, 3, 4, 5, 6, 7] as const;
const ctx = () => ({ now: 0, random: (n: number) => n - 1 });
function need<T>(value: T | null | undefined): T {
  if (value == null) throw Error("缺少本人投影或操作");
  return value;
}
function base(size: 5 | 8) {
  return {
    roomId: "测试原房",
    game: size === 5 ? "fh5" : "fh8",
    mode: "free",
    epoch: 7,
    readyEpoch: 3,
    version: 11,
    timing: "标准",
    host: 0,
    self: 0,
    members: seats.slice(0, size).map((seat) => ({
      seat,
      displayName: `玩家${seat + 1}`,
      online: true,
      ready: false,
      reconnectUntil: null,
    })),
  } as const;
}
function playing(view: FenghuoView, now = 0, seat = need(view.self).seat) {
  const room = base(view.seats);
  const stateVersion = need(view.baseVersion);
  return {
    ...room,
    phase: "playing",
    gameId: view.gameId,
    stateVersion,
    self: need(seats[seat]),
    frame: {
      game: room.game,
      epoch: room.epoch,
      view,
      seats: room.members.map((p) => ({ name: p.displayName, offline: false })),
      clock: { now, deadline: need(view.deadline), version: stateVersion },
    },
  } satisfies FreeRoom;
}
async function render(room: FreeRoom) {
  const app = createSSRApp(() =>
    h(FreeTableRoom, {
      room,
      epoch: room.epoch,
      pending: false,
      error: "",
      originalOnly: false,
      offers,
    }),
  );
  app.provide(fenghuoTableKey, FenghuoTable);
  app.provide(fenghuoOutcomeKey, FenghuoResult);
  return renderToString(app);
}

it("同一张烽火三国封面选择两种人数，旧目录不露新入口，Discord 仅提供图鉴", async () => {
  const lobby = async (n: number, viaDiscord = false) => {
    const host = { available: ids.slice(0, n), open: async () => "declined" as const };
    const app = createSSRApp(() => h(FreeRoomEntries, { host, locked: false, viaDiscord }));
    app.provide(fenghuoCatalogKey, FenghuoCatalog);
    app.provide(fenghuoCoverKey, "战场封面.webp");
    return renderToString(app);
  };
  for (const n of [4, 6]) expect(await lobby(n)).not.toMatch(/战场封面|烽火三国/);
  const seven = await lobby(8);
  expect(seven.match(/<article/g)).toHaveLength(7);
  expect(seven.match(/烽火三国创建房间/g)).toHaveLength(1);
  expect(seven).toContain("5 / 8 人");
  const discord = await lobby(8, true);
  expect(discord).toContain("烽火三国规则与图鉴");
  expect(discord).not.toContain("创建房间");
  expect(lobbyGames(ids).identity.map((o) => o.seats)).toEqual([5, 8]);
  for (const offer of offers.slice(-2)) {
    expect(createFree(offers, offer)).toMatchObject({
      game: offer.game,
      mode: "free",
      preset: "standard",
    });
    expect(createFree(offers.slice(0, 6), offer)).toBeNull();
  }
});

it("等待房按原席次显示八人，满员换五人桌遭拒，减员后可在原房发起", async () => {
  const room = base(8);
  const waiting = { ...room, phase: "waiting", gameId: null, locator: null, self: 7 } as const;
  expect(matchesRoom(waiting, 7)).toBe(true);
  expect(minimumPlayers("fh5")).toBe(5);
  expect(minimumPlayers("fh8")).toBe(8);
  const entry = await render(waiting);
  expect(entry).toContain("玩家8");
  expect(entry).toContain("发牌后存活玩家可全桌聊天");
  expect(entry).toContain("救援期间暂停");
  expect(entry).not.toContain("局内不能发送自由文字");
  expect(matchesRoom({ ...waiting, game: "fh5" }, 7)).toBe(false);
  const result = {
    gameId: "本局",
    ruleVersion: fenghuoVersion,
    seats: 8 as const,
    winner: null,
    reason: "本局中止",
    players: room.members.map((p) => ({
      seat: p.seat,
      role: (["R01", "R02", "R02", "R03", "R03", "R03", "R03", "R04"] as const)[p.seat],
      hero: null,
      dead: true,
      left: false,
      won: null,
    })),
  };
  const finished = {
    ...room,
    phase: "finished",
    gameId: result.gameId,
    summary: result.reason,
    fenghuoResult: result,
  } as const;
  expect(matchesRoom(finished, 7)).toBe(true);
  const oldResult = structuredClone(finished);
  Reflect.set(oldResult.fenghuoResult, "ruleVersion", "fenghuo-trial-1");
  expect(matchesRoom(oldResult, 7)).toBe(false);
  expect(matchesRoom({ ...finished, gameId: "另一局" }, 7)).toBe(false);
  expect(
    matchesRoom(
      { ...finished, fenghuoResult: { ...result, players: result.players.slice(0, 5) } },
      7,
    ),
  ).toBe(false);
  expect(changeFree(finished, 7, offers, "fh5", true)).toBeNull();
  expect(
    changeFree({ ...finished, members: room.members.slice(0, 5) }, 7, offers, "fh5", true),
  ).toMatchObject({ game: "fh5", accept: true });
  expect(await render(finished)).toContain("烽火三国结算");
});

it("拒收错席、越权身份、隐藏牌、时钟错版与伪造选择", () => {
  const view = engine.project(
    engine.init({ gameId: "原局", ruleVersion: fenghuoVersion, seats: 8 }, ctx()).state,
    0,
  );
  const room = playing(view);
  const { frame } = room;
  expect(matchesRoom(room, 7)).toBe(true);
  const oldRoom = structuredClone(room);
  Reflect.set(oldRoom.frame.view, "ruleVersion", "fenghuo-trial-1");
  expect(matchesRoom(oldRoom, 7)).toBe(false);
  expect(matchesRoom({ ...room, self: 7 }, 7)).toBe(false);
  expect(matchesRoom({ ...room, stateVersion: room.stateVersion + 1 }, 7)).toBe(false);
  expect(matchesRoom({ ...room, frame: { ...frame, epoch: 8 } }, 7)).toBe(false);
  expect(
    matchesRoom({ ...room, frame: { ...frame, clock: { ...frame.clock, deadline: 10 } } }, 7),
  ).toBe(false);
  for (const extra of [{ role: "R03" as const }, { hand: [] }, { candidates: ["H01"] }]) {
    const players = view.players.map((p) => (p.seat === 1 ? { ...p, ...extra } : p));
    expect(matchesRoom({ ...room, frame: { ...frame, view: { ...view, players } } }, 7)).toBe(
      false,
    );
  }
  const option = need(need(view.self).actions[0]);
  const action = { type: option.type, key: option.key, cards: [], targets: [] };
  const intent = {
    game: room.game,
    gameId: room.gameId,
    expectedVersion: room.stateVersion,
    action,
  };
  expect(playFree(room, 7, intent)).toMatchObject({ type: "act", action });
  expect(playFree(room, 8, intent)).toBeNull();
  expect(playFree(room, 7, { ...intent, game: "fh5" })).toBeNull();
  expect(playFree(room, 7, { ...intent, expectedVersion: intent.expectedVersion + 1 })).toBeNull();
  expect(playFree(room, 7, { ...intent, action: { ...action, split: 0 } })).toBeNull();
  expect(playFree(room, 7, { ...intent, action: { ...action, key: "未经授权" } })).toBeNull();
  expect(playFree(playing(view, frame.clock.deadline), 7, intent)).toBeNull();
});

it.each([5, 8] as const)(
  "%i 人从选将至终局，逐窗只按本人动作确认一次",
  async (size) => {
    const context = ctx();
    const gameId = "整局投影";
    let state = engine.init({ gameId, ruleVersion: fenghuoVersion, seats: size }, context).state;
    const stages = new Set<string>();
    let sawDead = false;
    let restoredCounter = false;
    for (let i = 0; i < 1100 && !engine.finish(state); i++) {
      const views = seats.slice(0, size).map((seat) => engine.project(state, seat));
      const v = views.find((frame) => playerActions(frame).length);
      if (!v) {
        const timer = need(engine.timer(state));
        for (const frame of views) {
          expect(frame.stage).toBe("counter");
          expect(frame.deadline).toBe(timer.deadline);
          const options = frame.self?.actions ?? [];
          if (!options.length) continue;
          expect(options.map((o) => o.type)).toEqual(["pass"]);
          const quiet = playing(frame, context.now);
          expect(
            playFree(quiet, 7, {
              game: quiet.game,
              gameId,
              expectedVersion: quiet.stateVersion,
              action: { type: "pass", key: need(options[0]).key, cards: [], targets: [] },
            }),
          ).toBeNull();
        }
        if (!restoredCounter) {
          state = engine.restore(JSON.parse(JSON.stringify(engine.snapshot(state))));
          expect(engine.timer(state)).toEqual(timer);
          expect(seats.slice(0, size).map((seat) => engine.project(state, seat))).toEqual(views);
          restoredCounter = true;
        }
        context.now = timer.deadline - 1;
        expect(engine.timeout(state, timer, context)).toBeNull();
        context.now++;
        state = need(engine.timeout(state, timer, context)).state;
        expect(engine.timeout(state, timer, context)).toBeNull();
        continue;
      }
      const room = playing(v, context.now);
      const self = need(v.self);
      stages.add(v.stage);
      const dead = v.players.find((p) => p.dead && !p.left);
      if (!sawDead && dead) {
        sawDead = true;
        const observing = playing(engine.project(state, null), context.now, dead.seat);
        expect(matchesRoom(observing, 7)).toBe(true);
        const html = await render(observing);
        expect(html).toContain("本局结束后自动结算");
        expect(html).not.toContain("我的手牌");
      }
      const opt = need(
        self.actions.find(
          (a) =>
            a.type === "play" && ["C01", "C02", "C03", "C10", "C15", "C14"].includes(a.face ?? ""),
        ) ??
          self.actions.find((a) => a.type === "pass" || a.type === "end") ??
          self.actions[0],
      );
      const writes: FenghuoAction[] = [];
      const ui = useChoices({ view: v, viewerSeat: self.seat, busy: false, seconds: 1 }, (action) =>
        writes.push(action),
      );
      const stop = opt.type === "pass" || opt.type === "end";
      if (!stop) {
        if (ui.option.value?.key !== opt.key) ui.choose(opt);
        for (const card of opt.ids.slice(0, opt.minCards)) ui.pick(card);
        for (const seat of opt.pairs?.[0] ?? opt.targets.slice(0, opt.minTargets)) ui.target(seat);
      }
      ui.send(stop);
      ui.send(stop);
      expect(writes, `第 ${i} 步 · ${v.stage} · ${opt.label}`).toHaveLength(1);
      const action = need(writes[0]);
      const request = need(
        playFree(room, 7, { game: room.game, gameId, expectedVersion: room.stateVersion, action }),
      );
      expect(request).toEqual({
        type: "act",
        actionId: expect.any(String),
        gameId,
        roomId: room.roomId,
        expectedVersion: room.stateVersion,
        action,
      });
      const next = need(
        engine.reduce(
          state,
          {
            gameId,
            seat: self.seat,
            actionId: request.actionId,
            expectedVersion: request.expectedVersion,
            action,
          },
          context,
        ),
      );
      state = next.state;
      context.now++;
    }
    for (const stage of ["lord", "choose", "play", "respond", "discard", "rescue"])
      expect(stages.has(stage)).toBe(true);
    expect(sawDead).toBe(true);
    expect(restoredCounter).toBe(true);
    const result = need(engine.finish(state));
    const finished = {
      ...base(size),
      gameId,
      phase: "finished",
      summary: result.reason,
      fenghuoResult: result,
    } as const;
    expect(matchesRoom(finished, 7)).toBe(true);
    expect(await render(finished)).toContain("烽火三国结算");
  },
  20000,
);

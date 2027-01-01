import {
  fenghuoEngine as engine,
  type FenghuoState,
  fenghuoVersion,
} from "@odysseia/fenghuo-sanguo";
import { describe, expect, it } from "vitest";
import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import FenghuoTable from "../src/fenghuo/FenghuoTable.vue";
import { fenghuoTableKey } from "../src/free-room.js";
import WatchTable from "../src/WatchTable.vue";
import { isWatchPacket, type WatchPacket, watchTable } from "../src/watch-table.js";

const context = { now: 1000, random: (n: number) => n - 1 };
function advance(state: FenghuoState, leave = false) {
  const timer = engine.timer(state);
  if (!timer) throw Error("缺少选将窗口");
  const step = leave
    ? engine.leave(
        state,
        engine.project(state, null).players.map((p) => p.seat),
        {
          ...context,
          now: timer.deadline - 1,
        },
      )
    : engine.timeout(state, timer, { ...context, now: timer.deadline });
  if (!step) throw Error("未进入下一阶段");
  return step.state;
}

// 从公开投影中移除观战通道不传递的标识。测试不读取任何席位手牌。
function packet(state: FenghuoState) {
  const {
    gameId: _gameId,
    baseVersion: _baseVersion,
    result,
    ...fields
  } = engine.project(state, null);
  const { gameId: _resultId, ...summary } = result ?? { gameId: "" };
  const view = { ...fields, result: result ? summary : null };
  const game = fields.seats === 5 ? "fh5" : "fh8";
  const { deadline } = fields;
  const clock = { now: deadline === null ? context.now : deadline - 1001, deadline };
  return { game, self: null, phase: result ? "finished" : "playing", frame: { game, view, clock } };
}

function render(input: unknown, registered = true) {
  const app = createSSRApp(() =>
    h(WatchTable, { packet: input as WatchPacket, epoch: 4, version: 2 }),
  );
  if (registered) app.provide(fenghuoTableKey, FenghuoTable);
  return renderToString(app);
}

for (const seats of [5, 8] as const) {
  describe(`烽火三国${seats}席只读观战`, () => {
    const lord = engine.init(
      { gameId: "合成测试局", seats, ruleVersion: fenghuoVersion },
      context,
    ).state;
    const choose = advance(lord);
    const battle = advance(choose);
    const ended = advance(battle, true);

    it("公开选将、行牌与结算复用原桌，空标识仅在展示层补齐", async () => {
      for (const state of [lord, choose, battle, ended]) {
        const p = packet(state);
        expect(isWatchPacket(p)).toBe(true);
        const desk = watchTable(p, 4, 2);
        if (desk?.kind !== "fenghuo") throw Error("未进入只读桌");
        const { view } = desk.frame;
        expect(view.gameId).toBe("");
        expect(view.self).toBeNull();
        expect(view.baseVersion).toBeNull();
        if (state === ended) expect(view.result?.gameId).toBe("");
        expect("gameId" in p.frame.view || "baseVersion" in p.frame.view).toBe(false);
        expect(p.frame.view.result !== null && "gameId" in p.frame.view.result).toBe(false);
        const html = await render(p);
        if (state === battle) expect(html.includes('aria-label="剩余2秒"')).toBe(true);
        if (state === ended) expect(html.includes("<time")).toBe(false);
        expect(html.includes("只读观战 · 烽火三国") && html.includes("inert")).toBe(true);
        expect(
          html.includes(
            state === ended
              ? "烽火三国结算"
              : state === battle
                ? "仅显示公开信息"
                : "观战 · 等待选将",
          ),
        ).toBe(true);
        expect(/我的手牌|锁定武将|fh-primary|fh-stop|合成测试局/.test(html)).toBe(false);
      }
    });

    it("未装配或收到非公开帧时不挂载桌面", async () => {
      const p = packet(battle);
      const invalid = {
        ...p,
        frame: { ...p.frame, view: { ...p.frame.view, self: { hand: [] } } },
      };
      for (const html of [await render(p, false), await render(invalid)]) {
        expect(html).toContain("等待观战画面同步");
        expect(/<button|fh-table|watch-scene/.test(html)).toBe(false);
      }
    });

    it("拒绝个人字段、暗将、未公开身份、错桌和错误阶段", () => {
      const p = packet(choose);
      const v = p.frame.view;
      const foreign = (change: object) =>
        v.players.map((player) =>
          player.seat === (v.lord + 1) % seats ? { ...player, ...change } : player,
        );
      for (const patch of [
        { ruleVersion: "fenghuo-trial-1" },
        { gameId: "" },
        { baseVersion: null },
        { actions: [] },
        { self: { seat: 0 } },
        { deadline: null },
        { seats: seats === 5 ? 8 : 5 },
        { players: foreign({ role: "R02" }) },
        { players: foreign({ hero: "H01" }) },
        { players: foreign({ distance: 1 }) },
        { players: foreign({ hand: [] }) },
        { players: foreign({ candidates: [] }) },
        {
          players: foreign({
            equipment: [{ id: "F001", artId: "C01", suit: "heart", rank: 1, privateCards: [] }],
          }),
        },
        { logs: [{ actions: [] }] },
        { table: Array(1) },
      ]) {
        expect(
          isWatchPacket({ ...p, frame: { ...p.frame, view: { ...v, ...patch } } }),
          Object.keys(patch)[0],
        ).toBe(false);
      }
      expect(isWatchPacket({ ...p, phase: "finished" })).toBe(false);
      const end = packet(ended);
      const final = end.frame.view;
      expect(
        isWatchPacket({
          ...end,
          frame: { ...end.frame, view: { ...final, result: { ...final.result, gameId: "" } } },
        }),
      ).toBe(false);
    });
  });
}

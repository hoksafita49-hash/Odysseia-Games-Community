import { doudizhuEngine as engine } from "@odysseia/doudizhu";
import { describe, expect, it } from "vitest";
import { createSSRApp } from "vue";
import { renderToString } from "vue/server-renderer";
import DoudizhuTable from "../src/DoudizhuTable.vue";
import { countUnplayed } from "../src/doudizhu-v2-count.js";
import type { DView } from "../src/table-views.js";
import { d1Frames, d1SpectatorFrames, toDView } from "./state-d1.js";

function frame(frames: readonly DView[], index: number): DView {
  const value = frames[index];
  if (!value) throw new Error(`斗地主缺少第 ${index} 帧`);
  return value;
}

function tally(view: DView): number[] {
  const result = countUnplayed(view);
  if (!result) throw new Error("完整本人投影未生成记牌器数值");
  return result;
}

function total(view: DView) {
  return tally(view).reduce((sum, count) => sum + count, 0);
}

function render(view: DView) {
  return renderToString(createSSRApp(DoudizhuTable, { view }));
}

describe("V2-R1 斗地主真实引擎投影", () => {
  it("正式叫抢与暗加倍按公开版本推进，截止前不提前揭晓", () => {
    const frames = d1Frames();
    expect(frames).toHaveLength(15);
    expect(frames.map((v) => v.version)).toEqual([1, 2, 3, 4, 5, 5, 6, 7, 8, 9, 9, 10, 11, 12, 13]);

    expect(frames.slice(0, 7).map((v) => [v.phase, v.actor])).toEqual([
      ["call", 0],
      ["rob", 1],
      ["rob", 2],
      ["rob", 0],
      ["double", null],
      ["double", null],
      ["play", 0],
    ]);

    for (const view of frames.slice(0, 4)) {
      expect(view.bottom).toBeNull();
      expect(view.landlord).toBeNull();
      expect(view.counts).toEqual([17, 17, 17]);
      expect(view.self?.hand).toHaveLength(17);
      expect(countUnplayed(view)).toBeNull();
    }

    const appointed = frame(frames, 4);
    const locked = frame(frames, 5);
    const revealed = frame(frames, 6);

    expect(appointed.landlord).toBe(0);
    expect(appointed.bottom).toEqual([51, 52, 53]);
    expect(appointed.counts).toEqual([20, 17, 17]);
    expect(appointed.self?.hand).toHaveLength(20);
    expect(appointed.self?.choice).toBeNull();
    expect(appointed.seconds).toBe(8);
    expect(locked.seconds).toBe(7);
    expect(locked.self?.choice).toBe(false);
    expect(locked.version).toBe(appointed.version);
    expect(locked.multipliers).toEqual([
      { farmer: 1, raw: 4, capped: 4 },
      { farmer: 2, raw: 4, capped: 4 },
    ]);
    expect(revealed.seconds).toBe(20);
    expect(revealed.self?.choice).toBeNull();
    expect(revealed.multipliers).toEqual([
      { farmer: 1, raw: 8, capped: 8 },
      { farmer: 2, raw: 4, capped: 4 },
    ]);
  });

  it("本人出底牌、两过清桌及 JSON 恢复后，累计与未出牌数不漂移", () => {
    const frames = d1Frames();
    const before = frame(frames, 6);
    const played = frame(frames, 7);
    const firstPass = frame(frames, 8);
    const cleared = frame(frames, 9);
    const restored = frame(frames, 10);

    // 按固定发牌顺序独立核对，大王、小王、2、A……3。
    const expected = [0, 0, 2, 3, 3, 2, 3, 3, 2, 3, 3, 2, 3, 3, 2];

    expect(before.played).toEqual([]);
    expect(before.self?.hand).toContain(53);
    expect(played.self?.hand).not.toContain(53);
    expect(played.self?.hand).toHaveLength(19);
    expect(played.table).toEqual({ seat: 0, cards: [53] });
    expect(firstPass.table).toEqual(played.table);
    expect(cleared.table).toBeNull();
    expect(cleared.actor).toBe(0);
    expect(cleared.counts).toEqual([19, 17, 17]);

    for (const view of [played, firstPass, cleared, restored]) {
      expect(view.played).toEqual([53]);
      expect(view.bottom).toEqual([51, 52, 53]);
    }

    for (const view of frames.slice(4, 12)) {
      expect(tally(view)).toEqual(expected);
      expect(total(view)).toBe(34);
    }

    expect(restored).toStrictEqual(cleared);
    expect(restored).not.toBe(cleared);
    expect(restored.self?.hand).not.toBe(cleared.self?.hand);
    expect(restored.played).not.toBe(cleared.played);
  });

  it("恢复后正式跟牌只减少对应点数，第二次清桌保留全部公开出牌", () => {
    const frames = d1Frames();
    const mine = frame(frames, 11);
    const reply = frame(frames, 12);
    const passed = frame(frames, 13);
    const cleared = frame(frames, 14);

    expect(mine.table).toEqual({ seat: 0, cards: [0] });
    expect(mine.played).toEqual([53, 0]);
    expect(mine.counts).toEqual([18, 17, 17]);
    expect(reply.table).toEqual({ seat: 1, cards: [4] });
    expect(reply.counts).toEqual([18, 16, 17]);

    const previous = tally(mine);
    const expected = [...previous];
    expect(previous[13]).toBe(3);
    expected[13] = 2;

    for (const view of [reply, passed, cleared]) {
      expect(view.played).toEqual([53, 0, 4]);
      expect(tally(view)).toEqual(expected);
      expect(total(view)).toBe(33);
    }

    expect(passed.table).toEqual(reply.table);
    expect(cleared.table).toBeNull();
    expect(cleared.actor).toBe(1);
    expect(cleared.counts).toEqual([18, 16, 17]);
  });

  it("同一确定性轨迹可独立重建，旁观仅见公开字段", () => {
    const own = d1Frames();
    const publicFrames = d1SpectatorFrames();

    expect(d1Frames()).toStrictEqual(own);
    expect(publicFrames).toHaveLength(own.length);

    for (const [index, view] of publicFrames.entries()) {
      const player = frame(own, index);
      const expected: DView = { ...player, self: null };
      delete expected.viewerSeat;

      expect(view).toStrictEqual(expected);
      expect(view.self).toBeNull();
      expect(view).not.toHaveProperty("viewerSeat");
      expect(countUnplayed(view)).toBeNull();
      expect(view).not.toHaveProperty("history");
      expect(view).not.toHaveProperty("journal");
      expect(view).not.toHaveProperty("board");
      expect(view).not.toHaveProperty("hands");
      expect(view).not.toHaveProperty("choices");

      for (const edge of view.multipliers) {
        expect(Object.keys(edge).sort()).toEqual(["capped", "farmer", "raw"]);
      }

      if (view.table) {
        expect(Object.keys(view.table).sort()).toEqual(["cards", "seat"]);
      }
    }
  });

  it("真实无人叫重发后只接收当前副的公开记录，缺起点不伪造累计", () => {
    const gameId = "visual-d1-redeal";
    const random = () => 0;
    let now = 1000;
    let state = engine.init(
      {
        gameId,
        ruleVersion: "D1-R0.3",
        mode: "free",
        clock: "standard",
      },
      { now, random },
    ).state;

    for (const seat of [0, 1, 2] as const) {
      const { version } = engine.project(state, null);
      now += 1000;
      const step = engine.reduce(
        state,
        {
          gameId,
          actionId: `redeal-${seat}`,
          seat,
          expectedVersion: version,
          action: { type: "call", yes: false },
        },
        { now, random },
      );
      if (!step) throw new Error("无人叫重发轨迹未获接受");
      state = step.state;
    }

    const projected = engine.project(state, 0);
    expect(projected.deal).toBe(2);
    expect(projected.first).toBe(1);
    expect(projected.history.filter((item) => item.type === "deal")).toHaveLength(2);

    const view = toDView(projected, now);
    expect(view.actor).toBe(1);
    expect(view.played).toEqual([]);
    expect(view.bottom).toBeNull();
    expect(view.self?.hand).toHaveLength(17);

    // 模拟公开历史被截断，不向适配器补入任何私有信息。
    const incomplete = {
      ...projected,
      history: projected.history.filter(
        (item) => item.type !== "deal" || item.deal !== projected.deal,
      ),
    };
    expect(toDView(incomplete, now)).not.toHaveProperty("played");
  });

  it("真实投影交给牌桌组件，区分本人锁定、清桌恢复和公开观战", async () => {
    const own = d1Frames();
    const spectators = d1SpectatorFrames();

    const bidding = await render(frame(own, 0));
    expect(bidding).toContain("轮到你叫地主");
    expect(bidding).toContain('aria-label="本人手牌"');

    const locked = await render(frame(own, 5));
    expect(locked).toContain("已锁定，等待统一揭晓");
    expect(locked).not.toContain('class="moves"');

    const lead = await render(frame(own, 6));
    expect(lead).toContain("轮到你出牌");
    expect(lead).toContain('class="moves"');

    const played = await render(frame(own, 7));
    expect(played).toContain('aria-label="1 号出牌 · 大王"');

    const restored = await render(frame(own, 10));
    expect(restored).toContain("轮到你出牌");
    expect(restored).not.toContain('aria-label="1 号出牌 · 大王"');

    const spectator = await render(frame(spectators, 12));
    expect(spectator).toContain("公开观战");
    expect(spectator).toContain('aria-label="2 号出牌 · 4"');
    expect(spectator).not.toContain('aria-label="本人手牌"');
    expect(spectator).not.toContain('class="d-hand"');
    expect(spectator).not.toContain('class="moves"');
  });
});
